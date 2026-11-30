//! Sending a message with files (#57): each staged file is uploaded straight to storage on a URL
//! the server signs, then the message is sent with their ids. The UI's pending row resolves on the
//! same `pulse://outbox` event as a plain send; `attachments://progress` drives its bar.
//!
//! A send that fails keeps what it uploaded, so trying again (the same nonce) uploads only the
//! rest. Nothing here is persisted: a restart forgets it, and the server sweeps the uploads.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use pulse_protocol::ids::{AttachmentId, ChannelId, MessageId};
use pulse_protocol::rest::{
    AttachmentUpload, Message, MultipartInfo, SendMessageRequest, StartAttachmentRequest,
};
use serde::Serialize;

use super::{Staged, Stager};
use crate::api::{Api, ApiError};
use crate::clips::upload::{self, CancellationFlag, UploadError};

/// What the UI asks to send.
#[derive(Clone, Debug)]
pub struct Outgoing {
    pub channel: ChannelId,
    pub content: String,
    pub reply_to: Option<MessageId>,
    pub thread_root: Option<MessageId>,
    pub nonce: String,
    pub staged: Vec<String>,
    pub temp_days: Option<u8>,
    /// Staged ids the sender marked as spoilers (#289).
    pub spoilers: Vec<String>,
    /// Staged ids the sender marked view once (#311).
    pub view_once: Vec<String>,
}

/// How a send's files go up: temporary (a big file), spoilers (#289), view once (#311), by staged id.
struct Marks<'a> {
    temp_days: Option<u8>,
    spoilers: &'a [String],
    view_once: &'a [String],
}

/// `attachments://progress`: bytes stored so far over all of a send's files.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Progress {
    pub nonce: String,
    pub sent: u64,
    pub total: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum SendError {
    #[error("{0}")]
    Api(#[from] ApiError),
    #[error("{0}")]
    Upload(#[from] UploadError),
    #[error("That file is no longer queued. Add it again.")]
    NotStaged,
    /// This send is already going (a second Retry): the one going reports how it ends.
    #[error("already sending")]
    AlreadySending,
}

impl SendError {
    pub fn cancelled(&self) -> bool {
        matches!(self, Self::Upload(UploadError::Cancelled))
    }
}

/// One send in progress or failed: its cancel switch and the files already stored.
#[derive(Default)]
struct Job {
    cancel: CancellationFlag,
    /// staged id → its upload, once the store has the whole file.
    stored: Mutex<HashMap<String, AttachmentId>>,
    /// staged id → a big file's upload still in parts (a retry resumes it).
    started: Mutex<HashMap<String, AttachmentUpload>>,
    /// Every upload the server has opened for this send and not let go of: what a cancel drops.
    /// Recorded the moment a start answers, so a cancel that lands while it's in flight still
    /// finds it (#297).
    opened: Mutex<HashSet<AttachmentId>>,
    /// A run is going: a second one (a double-clicked Retry) leaves it be.
    running: AtomicBool,
}

impl Job {
    /// Note an upload the server just opened. `false` when the send has been cancelled meanwhile:
    /// the caller lets it go. (Recorded before the check, and a cancel switches before it reads
    /// the record, so one of them always sees the other.)
    fn opened(&self, id: AttachmentId) -> bool {
        self.opened
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(id);
        !self.cancel.is_cancelled()
    }

    /// Drop every stored upload (cancelled on the server), so the next try uploads them all again.
    async fn forget_stored(&self, api: &Api, token: &str) {
        let forgotten: Vec<AttachmentId> = self
            .stored
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .drain()
            .map(|(_, id)| id)
            .collect();
        for id in forgotten {
            // Best effort: the sweep removes whatever is left.
            let _ = api.cancel_attachment(token, id).await;
            self.closed(id);
        }
    }

    /// An upload this run let go of itself (cancelled on the server).
    fn closed(&self, id: AttachmentId) {
        self.opened
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&id);
    }
}

/// Lets a job's next run go once this one ends, however it ends.
struct Running(Arc<Job>);

impl Drop for Running {
    fn drop(&mut self) {
        self.0.running.store(false, Ordering::SeqCst);
    }
}

/// The sends of this run, by nonce.
#[derive(Default)]
pub struct Jobs {
    jobs: Mutex<HashMap<String, Arc<Job>>>,
}

/// Files bigger than this are temporary sends, in parts.
const MAX_BYTES: u64 = pulse_protocol::rest::attachment_limits::MAX_BYTES;
/// How many times a refused or dropped message send is tried before the row shows Failed.
const SEND_TRIES: u32 = 3;

impl Jobs {
    fn job(&self, nonce: &str) -> Arc<Job> {
        let mut jobs = self.jobs.lock().unwrap_or_else(|p| p.into_inner());
        let job = jobs.entry(nonce.to_string()).or_default();
        // A retry after a cancel starts with a fresh switch (the stored files stay).
        if job.cancel.is_cancelled() {
            let stored = std::mem::take(&mut *job.stored.lock().unwrap_or_else(|p| p.into_inner()));
            let started =
                std::mem::take(&mut *job.started.lock().unwrap_or_else(|p| p.into_inner()));
            let opened = std::mem::take(&mut *job.opened.lock().unwrap_or_else(|p| p.into_inner()));
            *job = Arc::new(Job {
                cancel: CancellationFlag::new(),
                stored: Mutex::new(stored),
                started: Mutex::new(started),
                opened: Mutex::new(opened),
                running: AtomicBool::new(false),
            });
        }
        job.clone()
    }

    /// Stop a send: its upload in flight ends now, and a message send in flight is taken back
    /// when it lands. Returns every upload it opened, for cancelling on the server.
    pub fn cancel(&self, nonce: &str) -> Vec<AttachmentId> {
        let job = self
            .jobs
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(nonce);
        match job {
            Some(job) => {
                job.cancel.cancel();
                let mut ids: HashSet<AttachmentId> =
                    job.opened.lock().unwrap_or_else(|p| p.into_inner()).clone();
                ids.extend(
                    job.stored
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .values(),
                );
                ids.extend(
                    job.started
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .values()
                        .map(|t| t.id),
                );
                ids.into_iter().collect()
            }
            None => vec![],
        }
    }

    fn done(&self, nonce: &str) {
        self.jobs
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(nonce);
    }

    /// Upload a send's files (in order) under `nonce`, keeping what each try stored so a retry with the same nonce
    /// uploads only the rest (#618: a build's screenshots go up this way before the build is posted). The staged files
    /// stay staged until `finish`. A second call while this one's files are still going up is refused
    /// (`AlreadySending`); the guard is let go once they're up, so it doesn't cover the caller's post that follows.
    #[allow(clippy::too_many_arguments)]
    pub async fn upload_staged(
        &self,
        api: &Api,
        token: &str,
        stager: &Stager,
        channel: ChannelId,
        nonce: &str,
        staged: &[String],
        on_progress: impl Fn(Progress) + Send + Sync + 'static,
    ) -> Result<Vec<AttachmentId>, SendError> {
        let job = self.job(nonce);
        if job.running.swap(true, Ordering::SeqCst) {
            return Err(SendError::AlreadySending);
        }
        let _running = Running(job.clone());
        let none = Marks {
            temp_days: None,
            spoilers: &[],
            view_once: &[],
        };
        Self::upload_files(
            &job,
            api,
            token,
            stager,
            channel,
            nonce,
            staged,
            &none,
            on_progress,
        )
        .await
    }

    /// The post after `upload_staged` was refused (`Rejected`/`Told`: an upload missing or wrong, as `run` treats it):
    /// its stored uploads are dropped on the server and the next try uploads them all again.
    pub async fn forget_stored(&self, api: &Api, token: &str, nonce: &str) {
        let job = self
            .jobs
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(nonce)
            .cloned();
        if let Some(job) = job {
            job.forget_stored(api, token).await;
        }
    }

    /// What `upload_staged` uploaded was used: forget the send and its staged files.
    pub fn finish(&self, nonce: &str, staged: &[String], stager: &Stager) {
        self.done(nonce);
        for id in staged {
            stager.remove(id);
        }
    }

    /// Upload what isn't stored yet; the ids of all of `staged`, in order.
    #[allow(clippy::too_many_arguments)]
    async fn upload_files(
        job: &Arc<Job>,
        api: &Api,
        token: &str,
        stager: &Stager,
        channel: ChannelId,
        nonce: &str,
        staged: &[String],
        marks: &Marks<'_>,
        on_progress: impl Fn(Progress) + Send + Sync + 'static,
    ) -> Result<Vec<AttachmentId>, SendError> {
        let files: Vec<Staged> = staged
            .iter()
            .map(|id| stager.get(id).ok_or(SendError::NotStaged))
            .collect::<Result<_, _>>()?;
        let total: u64 = files.iter().map(|f| f.size).sum();
        let on_progress = Arc::new(on_progress);
        let done_bytes = Arc::new(AtomicU64::new(0));
        let report = {
            let (nonce, on_progress, done_bytes) =
                (nonce.to_string(), on_progress.clone(), done_bytes.clone());
            move |now: u64| {
                on_progress(Progress {
                    nonce: nonce.clone(),
                    sent: done_bytes.load(Ordering::SeqCst) + now,
                    total,
                })
            }
        };
        let http = upload::client();
        let mut ids = Vec::with_capacity(files.len());
        for f in &files {
            let already = job
                .stored
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .get(&f.id)
                .copied();
            let id = match already {
                Some(id) => id,
                None => {
                    // A big file's upload started by an earlier try is resumed, not restarted.
                    let resumed = job
                        .started
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .get(&f.id)
                        .cloned();
                    let temp_days = if f.size > MAX_BYTES {
                        marks.temp_days
                    } else {
                        None
                    };
                    let view_once = marks.view_once.contains(&f.id);
                    // An image's display copy (B1) goes too, for a kept image others see in the message.
                    let display = f
                        .display
                        .as_ref()
                        .filter(|_| temp_days.is_none() && !view_once);
                    let ticket = match resumed {
                        Some(t) => t,
                        None => {
                            api.start_attachment(
                                token,
                                channel,
                                &StartAttachmentRequest {
                                    name: f.name.clone(),
                                    size: f.size,
                                    content_type: f.content_type.clone(),
                                    width: f.width,
                                    height: f.height,
                                    duration_ms: None,
                                    temp_days,
                                    spoiler: marks.spoilers.contains(&f.id),
                                    view_once,
                                    display_size: display.map(|(_, size)| *size),
                                },
                            )
                            .await?
                        }
                    };
                    // A cancel that landed while the start was in flight: let it go now.
                    if !job.opened(ticket.id) {
                        let _ = api.cancel_attachment(token, ticket.id).await;
                        job.closed(ticket.id);
                        return Err(UploadError::Cancelled.into());
                    }
                    let r = report.clone();
                    match (&ticket.multipart, &ticket.url) {
                        (Some(info), _) => {
                            job.started
                                .lock()
                                .unwrap_or_else(|p| p.into_inner())
                                .insert(f.id.clone(), ticket.clone());
                            let parts =
                                upload_parts(api, token, &http, f, ticket.id, info, &job.cancel, r)
                                    .await;
                            // Only an upload the server says is gone (refused: expired, swept,
                            // cancelled) starts over next time; a dropped connection resumes it.
                            if let Err(SendError::Api(
                                ApiError::Rejected(_) | ApiError::Forbidden(_),
                            )) = &parts
                            {
                                job.started
                                    .lock()
                                    .unwrap_or_else(|p| p.into_inner())
                                    .remove(&f.id);
                                // best effort: it may still hold room on the server until swept
                                let _ = api.cancel_attachment(token, ticket.id).await;
                                job.closed(ticket.id);
                            }
                            parts?;
                        }
                        (None, Some(url)) => {
                            upload::put_file(
                                &http,
                                url,
                                &f.path,
                                &ticket.content_type,
                                move |sent, _| r(sent),
                                job.cancel.clone(),
                            )
                            .await?;
                            if let (Some((copy, _)), Some(display_url)) =
                                (display, &ticket.display_url)
                            {
                                // Only a nicety: one that fails is left out (the server forgets it at the send and
                                // the message shows the original), unless the send itself was cancelled.
                                match upload::put_file(
                                    &http,
                                    display_url,
                                    copy,
                                    &ticket.content_type,
                                    |_, _| {},
                                    job.cancel.clone(),
                                )
                                .await
                                {
                                    Ok(()) => {}
                                    Err(UploadError::Cancelled) => {
                                        return Err(UploadError::Cancelled.into());
                                    }
                                    Err(e) => {
                                        tracing::warn!(error = ?e, "an image's display copy didn't upload; it shows the original");
                                    }
                                }
                            }
                        }
                        (None, None) => {
                            return Err(SendError::Api(ApiError::Rejected(
                                "That file can't be uploaded by this version of Pulse.".into(),
                            )));
                        }
                    }
                    // Stored before it leaves `started` (above, for a big file): a cancel reading
                    // both finds it in one of them.
                    job.stored
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .insert(f.id.clone(), ticket.id);
                    job.started
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .remove(&f.id);
                    ticket.id
                }
            };
            done_bytes.fetch_add(f.size, Ordering::SeqCst);
            report(0);
            ids.push(id);
        }
        Ok(ids)
    }

    /// Upload what isn't stored yet, then send the message. On success the staged files are
    /// forgotten (and our converted copies deleted).
    pub async fn run(
        &self,
        api: &Api,
        token: &str,
        stager: &Stager,
        out: &Outgoing,
        on_progress: impl Fn(Progress) + Send + Sync + 'static,
    ) -> Result<Message, SendError> {
        let job = self.job(&out.nonce);
        if job.running.swap(true, Ordering::SeqCst) {
            return Err(SendError::AlreadySending);
        }
        let _running = Running(job.clone());
        let ids = Self::upload_files(
            &job,
            api,
            token,
            stager,
            out.channel,
            &out.nonce,
            &out.staged,
            &Marks {
                temp_days: out.temp_days,
                spoilers: &out.spoilers,
                view_once: &out.view_once,
            },
            on_progress,
        )
        .await?;
        let body = SendMessageRequest {
            content: out.content.clone(),
            reply_to_id: out.reply_to,
            nonce: Some(out.nonce.clone()),
            thread_root_id: out.thread_root,
            gif: None,
            attachments: ids,
        };
        let mut tries = 0;
        let msg = loop {
            tries += 1;
            // Cancelled while the files went up (or between tries): nothing is posted.
            if job.cancel.is_cancelled() {
                return Err(UploadError::Cancelled.into());
            }
            match api.send_message(token, out.channel, &body).await {
                Ok(m) => break m,
                // The nonce makes a repeat safe: a send that landed comes back as it was.
                Err(e) if crate::outbox::retryable(&e) && tries < SEND_TRIES => {
                    tokio::time::sleep(Duration::from_secs(tries as u64)).await;
                }
                Err(e) => {
                    // The server found an upload missing or wrong: upload them all again next time.
                    if matches!(e, ApiError::Rejected(_) | ApiError::Told { .. }) {
                        job.forget_stored(api, token).await;
                    }
                    return Err(e.into());
                }
            }
        };
        // A cancel that landed while the message was on its way: take it back (#297). Best effort;
        // the files go with it.
        if job.cancel.is_cancelled() {
            if let Err(e) = api.delete_message(token, msg.id).await {
                tracing::warn!(error = %e, "couldn't take back a message cancelled as it sent");
            }
            return Err(UploadError::Cancelled.into());
        }
        self.done(&out.nonce);
        for id in &out.staged {
            stager.remove(id);
        }
        Ok(msg)
    }
}

/// Parts of a big file in flight at once.
const PARALLEL_PARTS: usize = 3;
/// How many times one part is tried before the send fails (a retry of the send resumes).
const PART_TRIES: u32 = 3;

/// Upload a big file's parts (only those the store doesn't have yet), then join them. `report`
/// gets this file's stored bytes so far.
///
/// Part URLs are asked for in batches, the next batch while the last few parts of this one are
/// still waiting for a slot, so no slot sits idle at a batch's end (#297). A part that fails gets
/// a fresh URL for its next try (an expired one is refused with a 403).
#[allow(clippy::too_many_arguments)]
async fn upload_parts(
    api: &Api,
    token: &str,
    http: &reqwest::Client,
    file: &Staged,
    id: AttachmentId,
    info: &MultipartInfo,
    cancel: &CancellationFlag,
    report: impl Fn(u64) + Clone + Send + Sync + 'static,
) -> Result<(), SendError> {
    use futures::{SinkExt, StreamExt, TryStreamExt};
    let have = api.attachment_parts(token, id).await?;
    let done_bytes: u64 = have.iter().map(|p| p.size).sum();
    let done: HashSet<u16> = have.iter().map(|p| p.part).collect();
    let todo: Vec<u16> = (1..=info.parts).filter(|p| !done.contains(p)).collect();
    // bytes stored per part (whole parts) plus what each part in flight has sent
    let flying: Arc<Mutex<HashMap<u16, u64>>> = Arc::default();
    let finished = Arc::new(AtomicU64::new(done_bytes));
    report(done_bytes);
    // The asker stays at most PARALLEL_PARTS URLs ahead of the parts going up: it asks for the
    // next batch once only that many of this one are still to start.
    let (mut ready, urls) = futures::channel::mpsc::channel(PARALLEL_PARTS);
    let ask = async move {
        for batch in todo.chunks(pulse_protocol::rest::attachment_limits::PARTS_PER_ASK) {
            for pu in api.attachment_part_urls(token, id, batch).await? {
                if ready.send(pu).await.is_err() {
                    // the uploads stopped (failed or cancelled): they say why
                    return Ok(());
                }
            }
        }
        Ok::<(), SendError>(())
    };
    let put = urls
        .map(|first: pulse_protocol::rest::PartUrl| {
            let (flying, finished, report, cancel) = (
                flying.clone(),
                finished.clone(),
                report.clone(),
                cancel.clone(),
            );
            let path = file.path.clone();
            let (part, size) = (first.part, first.size);
            let offset = (part as u64 - 1) * info.part_size;
            async move {
                let mut url = first.url;
                let mut tries = 0;
                loop {
                    tries += 1;
                    let progress = {
                        let (flying, finished, report) =
                            (flying.clone(), finished.clone(), report.clone());
                        move |sent: u64, _| {
                            let mut f = flying.lock().unwrap_or_else(|p| p.into_inner());
                            f.insert(part, sent);
                            report(finished.load(Ordering::SeqCst) + f.values().sum::<u64>());
                        }
                    };
                    let r = upload::put_slice(
                        http,
                        &url,
                        &path,
                        offset,
                        size,
                        None,
                        progress,
                        cancel.clone(),
                        upload::STALL_AFTER,
                    )
                    .await;
                    {
                        let mut f = flying.lock().unwrap_or_else(|p| p.into_inner());
                        if r.is_ok() {
                            finished.fetch_add(size, Ordering::SeqCst);
                        }
                        f.remove(&part);
                    }
                    match r {
                        Ok(_) => return Ok::<(), SendError>(()),
                        Err(UploadError::Cancelled) => {
                            return Err(UploadError::Cancelled.into());
                        }
                        Err(e) if tries >= PART_TRIES => return Err(e.into()),
                        Err(_) => {
                            tokio::time::sleep(Duration::from_secs(tries as u64)).await;
                            // A fresh URL for the next try: an expired one is refused again. The
                            // store often answers that 403 before taking the body, which reads
                            // here as a dropped connection, so every retry asks. If asking fails
                            // too, the next try uses the old URL (and says why it failed).
                            if let Ok(fresh) = api.attachment_part_urls(token, id, &[part]).await
                                && let Some(pu) = fresh.into_iter().find(|u| u.part == part)
                            {
                                url = pu.url;
                            }
                        }
                    }
                }
            }
        })
        .buffer_unordered(PARALLEL_PARTS)
        .try_collect::<Vec<()>>();
    // the uploads' error first: a failed asker only ends their stream
    let (asked, put) = futures::join!(ask, put);
    put?;
    asked?;
    api.complete_attachment(token, id).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pulse_server::testing;
    use std::sync::Mutex as StdMutex;

    struct Setup {
        app: testing::TestApp,
        api: Api,
        token: String,
        channel: ChannelId,
        stager: Stager,
        dir: tempfile::TempDir,
    }

    async fn setup() -> Setup {
        setup_with(testing::test_config()).await
    }

    async fn setup_with(cfg: pulse_server::config::Config) -> Setup {
        let app = testing::spawn_with(cfg).await;
        let (_, token) = testing::register(&app, "alex").await;
        let s = testing::create_server(&app, &token, "Main").await;
        let channel = testing::general(&app, &token, s.id).await.id;
        let api = Api::new(&format!("http://{}", app.addr));
        let dir = tempfile::tempdir().unwrap();
        let stager = Stager::new(dir.path().join("staging"));
        Setup {
            app,
            api,
            token,
            channel,
            stager,
            dir,
        }
    }

    fn png() -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(40, 20, image::Rgba([9, 9, 9, 255]));
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    fn stage(s: &Setup) -> Vec<String> {
        let shot = s.dir.path().join("shot.png");
        std::fs::write(&shot, png()).unwrap();
        let notes = s.dir.path().join("notes.txt");
        std::fs::write(&notes, b"remember the milk").unwrap();
        vec![
            s.stager.stage_path(&shot).unwrap().id,
            s.stager.stage_path(&notes).unwrap().id,
        ]
    }

    fn outgoing(s: &Setup, staged: Vec<String>, content: &str) -> Outgoing {
        Outgoing {
            channel: s.channel,
            content: content.into(),
            reply_to: None,
            thread_root: None,
            nonce: "n-1".into(),
            staged,
            temp_days: None,
            spoilers: vec![],
            view_once: vec![],
        }
    }

    /// #289: the files marked as spoilers go up marked; the rest don't.
    #[tokio::test]
    async fn files_marked_as_spoilers_are_sent_as_spoilers() {
        let s = setup().await;
        let staged = stage(&s);
        let mut out = outgoing(&s, staged.clone(), "");
        out.spoilers = vec![staged[0].clone()];
        let m = Jobs::default()
            .run(&s.api, &s.token, &s.stager, &out, |_| {})
            .await
            .unwrap();
        let marked: Vec<(&str, bool)> = m
            .attachments
            .iter()
            .map(|a| (a.name.as_str(), a.spoiler))
            .collect();
        assert_eq!(marked, [("shot.webp", true), ("notes.txt", false)]);
    }

    /// #311: the files marked view once go up marked; the rest don't.
    #[tokio::test]
    async fn files_marked_view_once_are_sent_view_once() {
        let s = setup().await;
        let staged = stage(&s);
        let mut out = outgoing(&s, staged.clone(), "");
        out.view_once = vec![staged[0].clone()];
        let m = Jobs::default()
            .run(&s.api, &s.token, &s.stager, &out, |_| {})
            .await
            .unwrap();
        let marked: Vec<(&str, bool)> = m
            .attachments
            .iter()
            .map(|a| (a.name.as_str(), a.view_once))
            .collect();
        assert_eq!(marked, [("shot.webp", true), ("notes.txt", false)]);
    }

    fn big_png() -> Vec<u8> {
        let img = image::RgbaImage::from_fn(1800, 1200, |x, y| {
            image::Rgba([(x % 256) as u8, (y % 256) as u8, 60, 255])
        });
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    async fn display_url_of(s: &Setup, m: &Message) -> Option<String> {
        let urls = s.api.attachment_urls(&s.token, m.id).await.unwrap();
        urls[0].display_url.clone()
    }

    /// B1: a big image's display copy goes up beside it, and the message's links include it.
    #[tokio::test]
    async fn a_big_image_goes_up_with_its_display_copy() {
        let s = setup().await;
        let img = s.stager.stage_bytes("big.png", &big_png()).unwrap();
        let (copy, _) = img.display.clone().unwrap();
        let copy_bytes = std::fs::read(&copy).unwrap();
        let out = outgoing(&s, vec![img.id.clone()], "");
        let m = Jobs::default()
            .run(&s.api, &s.token, &s.stager, &out, |_| {})
            .await
            .unwrap();
        let shown = display_url_of(&s, &m).await.expect("a display link");
        let got = reqwest::get(shown).await.unwrap().bytes().await.unwrap();
        assert_eq!(got.as_ref(), copy_bytes.as_slice());
        let d = image::load_from_memory(&got).unwrap();
        assert_eq!((d.width(), d.height()), (864, 576));
        // the staged copy goes with the staged file once sent
        assert!(!copy.exists());
    }

    /// A view-once image never sends a display copy (no second copy of it is kept).
    #[tokio::test]
    async fn a_view_once_image_sends_no_display_copy() {
        let s = setup().await;
        let img = s.stager.stage_bytes("big.png", &big_png()).unwrap();
        let mut out = outgoing(&s, vec![img.id.clone()], "");
        out.view_once = vec![img.id.clone()];
        let m = Jobs::default()
            .run(&s.api, &s.token, &s.stager, &out, |_| {})
            .await
            .unwrap();
        assert_eq!(display_url_of(&s, &m).await, None);
        let copies = s
            .app
            .s3
            .as_ref()
            .unwrap()
            .keys()
            .into_iter()
            .filter(|k| k.ends_with(".display"))
            .count();
        assert_eq!(copies, 0);
    }

    #[tokio::test]
    async fn uploads_each_file_then_sends_with_ids_in_order() {
        let s = setup().await;
        let staged = stage(&s);
        let out = outgoing(&s, staged.clone(), "");
        let seen = Arc::new(StdMutex::new(Vec::<Progress>::new()));
        let log = seen.clone();
        let jobs = Jobs::default();
        let m = jobs
            .run(&s.api, &s.token, &s.stager, &out, move |p| {
                log.lock().unwrap().push(p)
            })
            .await
            .unwrap();
        let names: Vec<&str> = m.attachments.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, ["shot.webp", "notes.txt"]);
        assert_eq!(m.content, "📎 2 files");
        assert!(m.caption_is_fallback);
        assert_eq!(
            (m.attachments[0].width, m.attachments[0].height),
            (Some(40), Some(20))
        );
        // progress ends at the total
        let last = seen.lock().unwrap().last().cloned().unwrap();
        assert_eq!(last.sent, last.total);
        assert!(last.total > 0);
        // staged files are let go after a send
        assert!(staged.iter().all(|id| s.stager.get(id).is_none()));
    }

    #[tokio::test]
    async fn a_failed_put_reports_failed_and_retry_skips_done_files() {
        let s = setup().await;
        let staged = stage(&s);
        let out = outgoing(&s, staged, "hello");
        let jobs = Jobs::default();
        let fake = s.app.s3.as_ref().unwrap();
        fake.set_down(true);
        let err = jobs.run(&s.api, &s.token, &s.stager, &out, |_| {}).await;
        assert!(err.is_err());
        fake.set_down(false);
        let m = jobs
            .run(&s.api, &s.token, &s.stager, &out, |_| {})
            .await
            .unwrap();
        assert_eq!(m.content, "hello");
        assert_eq!(m.attachments.len(), 2);
        // one upload per file in all: the failed one was started again, nothing twice
        let puts = fake
            .requests()
            .iter()
            .filter(|(method, _)| method == reqwest::Method::PUT)
            .count();
        assert_eq!(puts, 2, "{:?}", fake.requests());
    }

    /// A file just over the normal limit: four parts.
    fn stage_big(s: &Setup) -> String {
        let p = s.dir.path().join("world.zip");
        let f = std::fs::File::create(&p).unwrap();
        f.set_len(MAX_BYTES + 1).unwrap();
        s.stager.stage_path(&p).unwrap().id
    }

    fn part_puts(s: &Setup) -> usize {
        s.app
            .s3
            .as_ref()
            .unwrap()
            .requests()
            .iter()
            .filter(|(method, _)| method == reqwest::Method::PUT)
            .count()
    }

    #[tokio::test]
    async fn a_big_file_goes_up_in_parts_and_expires() {
        let s = setup().await;
        let mut out = outgoing(&s, vec![stage_big(&s)], "the world");
        out.temp_days = Some(1);
        let seen = Arc::new(StdMutex::new(Vec::<Progress>::new()));
        let log = seen.clone();
        let m = Jobs::default()
            .run(&s.api, &s.token, &s.stager, &out, move |p| {
                log.lock().unwrap().push(p)
            })
            .await
            .unwrap();
        assert_eq!(m.attachments[0].size, MAX_BYTES + 1);
        assert!(m.attachments[0].expires_at.is_some());
        assert_eq!(part_puts(&s), 4);
        let last = seen.lock().unwrap().last().cloned().unwrap();
        assert_eq!((last.sent, last.total), (MAX_BYTES + 1, MAX_BYTES + 1));
    }

    /// An earlier try started `staged`'s upload and stored part 1, then the connection dropped.
    async fn start_with_part_one(s: &Setup, staged: &str) -> AttachmentUpload {
        let file = s.stager.get(staged).unwrap();
        // an earlier try started the upload and stored part 1, then the connection dropped
        let ticket = s
            .api
            .start_attachment(
                &s.token,
                s.channel,
                &StartAttachmentRequest {
                    name: file.name.clone(),
                    size: file.size,
                    content_type: file.content_type.clone(),
                    width: None,
                    height: None,
                    duration_ms: None,
                    temp_days: Some(7),
                    spoiler: false,
                    view_once: false,
                    display_size: None,
                },
            )
            .await
            .unwrap();
        let urls = s
            .api
            .attachment_part_urls(&s.token, ticket.id, &[1])
            .await
            .unwrap();
        let part_size = ticket.multipart.as_ref().unwrap().part_size;
        upload::put_slice(
            &upload::client(),
            &urls[0].url,
            &file.path,
            0,
            part_size,
            None,
            |_, _| {},
            CancellationFlag::new(),
            upload::STALL_AFTER,
        )
        .await
        .unwrap();
        ticket
    }

    #[tokio::test]
    async fn a_retry_resumes_a_big_upload_without_sending_stored_parts_again() {
        let s = setup().await;
        let staged = stage_big(&s);
        let mut out = outgoing(&s, vec![staged.clone()], "");
        out.temp_days = Some(7);
        let ticket = start_with_part_one(&s, &staged).await;
        let jobs = Jobs::default();
        jobs.job("n-1")
            .started
            .lock()
            .unwrap()
            .insert(staged, ticket);
        let m = jobs
            .run(&s.api, &s.token, &s.stager, &out, |_| {})
            .await
            .unwrap();
        assert_eq!(m.attachments.len(), 1);
        // part 1 once (the earlier try), then parts 2 to 4
        assert_eq!(part_puts(&s), 4);
    }

    /// Uploads the server still holds for alex, unsent.
    async fn unsent(s: &Setup) -> i64 {
        testing::count(
            &s.app,
            "SELECT COUNT(*) FROM attachments WHERE message_id IS NULL",
        )
        .await
    }

    async fn messages_with_files(s: &Setup) -> i64 {
        testing::count(
            &s.app,
            "SELECT COUNT(*) FROM attachments WHERE message_id IS NOT NULL",
        )
        .await
    }

    /// What `cancel_attachment_send` does: stop the job, then drop what it opened on the server.
    fn canceller(
        jobs: &Arc<Jobs>,
    ) -> (
        Arc<StdMutex<Vec<AttachmentId>>>,
        impl Fn(&str) + Send + Sync + 'static,
    ) {
        let dropped = Arc::new(StdMutex::new(Vec::new()));
        let (jobs, log) = (jobs.clone(), dropped.clone());
        let cancel = move |nonce: &str| {
            let ids = jobs.cancel(nonce);
            log.lock().unwrap().extend(ids);
        };
        (dropped, cancel)
    }

    async fn drop_on_server(s: &Setup, ids: &StdMutex<Vec<AttachmentId>>) {
        let ids: Vec<AttachmentId> = ids.lock().unwrap().clone();
        for id in ids {
            let _ = s.api.cancel_attachment(&s.token, id).await;
        }
    }

    #[tokio::test]
    async fn a_second_retry_while_one_is_going_uploads_nothing_twice() {
        let s = setup().await;
        let out = outgoing(&s, stage(&s), "hello");
        let jobs = Jobs::default();
        let (a, b) = futures::join!(
            jobs.run(&s.api, &s.token, &s.stager, &out, |_| {}),
            jobs.run(&s.api, &s.token, &s.stager, &out, |_| {}),
        );
        assert_eq!(a.unwrap().attachments.len(), 2);
        assert!(matches!(b, Err(SendError::AlreadySending)), "{b:?}");
        assert_eq!(
            part_puts(&s),
            2,
            "{:?}",
            s.app.s3.as_ref().unwrap().requests()
        );
        // once it has ended, the nonce can go again
        assert!(matches!(
            jobs.run(&s.api, &s.token, &s.stager, &out, |_| {}).await,
            Err(SendError::NotStaged)
        ));
    }

    #[tokio::test]
    async fn cancelling_mid_send_drops_every_upload_including_one_just_started() {
        let s = setup().await;
        let notes = s.dir.path().join("notes.txt");
        std::fs::write(&notes, b"remember the milk").unwrap();
        let small = s.stager.stage_path(&notes).unwrap();
        let mut out = outgoing(&s, vec![small.id.clone(), stage_big(&s)], "");
        out.temp_days = Some(1);
        let jobs = Arc::new(Jobs::default());
        let (dropped, cancel) = canceller(&jobs);
        // the cancel lands once the first file is up: the big file's start is next
        let fired = AtomicBool::new(false);
        let r = jobs
            .run(&s.api, &s.token, &s.stager, &out, move |p| {
                if p.sent >= small.size && !fired.swap(true, Ordering::SeqCst) {
                    cancel("n-1");
                }
            })
            .await;
        assert!(r.as_ref().is_err_and(|e| e.cancelled()), "{r:?}");
        drop_on_server(&s, &dropped).await;
        assert_eq!(unsent(&s).await, 0, "an upload was left holding room");
        assert_eq!(s.app.s3.as_ref().unwrap().open_uploads(), 0);
        assert_eq!(messages_with_files(&s).await, 0);
    }

    #[tokio::test]
    async fn a_cancel_after_the_files_are_up_posts_nothing() {
        let s = setup().await;
        let out = outgoing(&s, stage(&s), "hello");
        let jobs = Arc::new(Jobs::default());
        let (dropped, cancel) = canceller(&jobs);
        let fired = AtomicBool::new(false);
        let r = jobs
            .run(&s.api, &s.token, &s.stager, &out, move |p| {
                if p.sent == p.total && !fired.swap(true, Ordering::SeqCst) {
                    cancel("n-1");
                }
            })
            .await;
        assert!(r.as_ref().is_err_and(|e| e.cancelled()), "{r:?}");
        drop_on_server(&s, &dropped).await;
        assert_eq!(messages_with_files(&s).await, 0);
        assert_eq!(unsent(&s).await, 0);
        let posted = testing::count(
            &s.app,
            "SELECT COUNT(*) FROM messages WHERE kind = 'normal' AND deleted_at IS NULL",
        )
        .await;
        assert_eq!(posted, 0);
    }

    /// More parts than one ask signs (#367): small parts make the same big file 26 of them, so the
    /// next batch's URLs are asked for while this one's last parts go up, and none is missed.
    #[tokio::test]
    async fn a_big_file_spanning_two_batches_of_part_urls_goes_up_whole() {
        let mut cfg = testing::test_config();
        cfg.part_size = 2 * 1024 * 1024;
        let s = setup_with(cfg).await;
        let mut out = outgoing(&s, vec![stage_big(&s)], "");
        out.temp_days = Some(1);
        let m = Jobs::default()
            .run(&s.api, &s.token, &s.stager, &out, |_| {})
            .await
            .unwrap();
        let parts = (MAX_BYTES + 1).div_ceil(2 * 1024 * 1024) as usize;
        assert!(parts > pulse_protocol::rest::attachment_limits::PARTS_PER_ASK);
        assert_eq!(m.attachments[0].size, MAX_BYTES + 1);
        assert_eq!(part_puts(&s), parts);
    }

    /// A cancel that lands while the message itself is on its way takes the message back once the
    /// send returns (#367): nothing stays posted.
    #[tokio::test]
    async fn a_cancel_while_the_message_is_sending_takes_it_back() {
        let s = setup().await;
        let out = outgoing(&s, stage(&s), "hello");
        let jobs = Arc::new(Jobs::default());
        let (dropped, cancel) = canceller(&jobs);
        // The server holds every send while this is held: the message waits on its way.
        let held = s.app.hub.in_order().await;
        let up = Arc::new(tokio::sync::Notify::new());
        let on_up = up.clone();
        let canceller = async move {
            up.notified().await;
            // past the check before the send, now waiting on the server
            tokio::time::sleep(Duration::from_millis(300)).await;
            cancel("n-1");
            drop(held);
        };
        let (r, ()) = futures::join!(
            jobs.run(&s.api, &s.token, &s.stager, &out, move |p| {
                if p.sent == p.total {
                    on_up.notify_one();
                }
            }),
            canceller,
        );
        assert!(r.as_ref().is_err_and(|e| e.cancelled()), "{r:?}");
        drop_on_server(&s, &dropped).await;
        let sent = testing::count(
            &s.app,
            "SELECT COUNT(*) FROM messages WHERE kind = 'normal'",
        )
        .await;
        assert_eq!(sent, 1, "the message did go out");
        let posted = testing::count(
            &s.app,
            "SELECT COUNT(*) FROM messages WHERE kind = 'normal' AND deleted_at IS NULL",
        )
        .await;
        assert_eq!(posted, 0, "and was taken back");
    }

    #[tokio::test]
    async fn a_part_whose_url_expired_gets_a_fresh_one() {
        let s = setup().await;
        let mut out = outgoing(&s, vec![stage_big(&s)], "");
        out.temp_days = Some(1);
        let fake = s.app.s3.as_ref().unwrap();
        // every URL signed in the next two seconds is refused; the third try of a part is later
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        fake.refuse_parts_signed_before(Some(now + 2));
        let m = Jobs::default()
            .run(&s.api, &s.token, &s.stager, &out, |_| {})
            .await
            .unwrap();
        assert_eq!(m.attachments[0].size, MAX_BYTES + 1);
        assert!(fake.refused() > 0);
        assert_eq!(part_puts(&s), 4);
    }

    #[tokio::test]
    async fn a_dropped_connection_while_resuming_keeps_the_stored_parts() {
        let s = setup().await;
        let staged = stage_big(&s);
        let mut out = outgoing(&s, vec![staged.clone()], "");
        out.temp_days = Some(7);
        let ticket = start_with_part_one(&s, &staged).await;
        let jobs = Jobs::default();
        jobs.job("n-1")
            .started
            .lock()
            .unwrap()
            .insert(staged.clone(), ticket);
        // the store can't be reached while resuming: the try fails, the upload is kept
        let fake = s.app.s3.as_ref().unwrap();
        fake.set_down(true);
        assert!(
            jobs.run(&s.api, &s.token, &s.stager, &out, |_| {})
                .await
                .is_err()
        );
        assert!(
            jobs.job("n-1")
                .started
                .lock()
                .unwrap()
                .contains_key(&staged)
        );
        fake.set_down(false);
        jobs.run(&s.api, &s.token, &s.stager, &out, |_| {})
            .await
            .unwrap();
        // part 1 once (the earlier try), then parts 2 to 4
        assert_eq!(part_puts(&s), 4);
        assert_eq!(unsent(&s).await, 0);
    }

    #[tokio::test]
    async fn a_file_no_longer_staged_is_refused_before_anything_uploads() {
        let s = setup().await;
        let mut staged = stage(&s);
        staged.push("gone".into());
        let out = outgoing(&s, staged, "");
        let err = Jobs::default()
            .run(&s.api, &s.token, &s.stager, &out, |_| {})
            .await;
        assert!(matches!(err, Err(SendError::NotStaged)));
        assert!(s.app.s3.as_ref().unwrap().keys().is_empty());
    }
}
