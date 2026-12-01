//! Tauri commands: the UI's only way to reach the server. Tokens stay in here.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use pulse_protocol::gateway::ClientFrame;
use pulse_protocol::ids::{
    CategoryId, ChannelId, GameId, LineId, MessageId, QotyEventId, ServerId, UserId,
};
use pulse_protocol::rest::{
    BadgeCatalogue, Category, Channel, ClipFacets, ClipStorage, ClipUrl, ClipView,
    CreateServerInviteRequest, CustomEmoji, DeletedChannel, DeletedServer, EditClipRequest,
    EditQuoteRequest, Game, Gif, InboxPage, InvitePreview, Leaderboard, LeaderboardPeriod,
    LinkSpeakerRequest, MediaInfo, Member, Message, MuteTarget, NameArchivePage, NotifyLevel, Pin,
    PinDuration, PinnedMessage, PostQuoteRequest, Profile, QotyEvent, RecoveryCodesResponse,
    SaveLayoutRequest, SearchRequest, SearchResults, Server, ServerBan, ServerInvite, ServerLayout,
    SetMuteRequest, SetNotifyLevelRequest, Sound, StageShare, StartQotyRequest,
    TwoFactorEnabledResponse, TwoFactorStatus, UpdateProfileRequest, UpdateSoundRequest, User,
    WatchParty, WatchPartyAction, WatchSource,
};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{mpsc, watch};

use crate::api::{
    Api, ApiError, CropRect, LoginOutcome, MfaOutcome, ProfileMediaKind, SearchScope,
    check_server_url,
};
use crate::gateway::{Boot, ConnState, GatewayHandle, GatewayUpdate};
use crate::qr::QrMatrix;
use crate::session::Store;
use crate::stream::audio::StreamAudio;
use crate::voice::devices::{AudioConfig, DeviceInfo};
use crate::voice::{AudioMode, VoiceError, VoiceManager, controls::Controls};

type ClipJobs = crate::clips::jobs::Jobs<crate::clips::encode::FfmpegRunner>;
const SIGN_IN_FOR_CLIPS: &str = "Sign in to share clips.";
const NOT_CONNECTED: &str = "Pulse is still connecting. Try again in a moment.";
/// How long a clip command waits for the session's jobs to load (the first Ready).
const CLIP_JOBS_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// Signed in: where, with which token, and as whom (`None` until login or the first Ready says).
#[derive(Clone)]
struct Session {
    api: Api,
    token: String,
    me: Option<UserId>,
    /// False once this session has ended: a media fetch it started must not land afterwards.
    alive: Arc<AtomicBool>,
}

/// Numbers each start of something that a later start replaces; only the newest is current.
#[derive(Default)]
struct Generation(AtomicU64);

impl Generation {
    fn next(&self) -> u64 {
        self.0.fetch_add(1, Ordering::SeqCst) + 1
    }

    fn is_current(&self, n: u64) -> bool {
        self.0.load(Ordering::SeqCst) == n
    }
}

/// Runs on every sign-out: clears what the webview cached (see `media::clear_webview_cache`).
pub type SignedOut = Box<dyn Fn() + Send + Sync>;

/// A password login that still needs its second step: where, and the ticket to send with the
/// code. Never logged or shown. A wrong code leaves it in place (the server counts the tries);
/// success, an expired ticket, going back (`cancel_login`), `register` and `logout` clear it; a
/// new login replaces it.
#[derive(Default)]
struct PendingMfa(Mutex<Option<(Api, String)>>);

impl PendingMfa {
    fn set(&self, api: Api, ticket: String) {
        *self.0.lock().unwrap() = Some((api, ticket));
    }

    fn get(&self) -> Option<(Api, String)> {
        self.0.lock().unwrap().clone()
    }

    fn clear(&self) {
        self.0.lock().unwrap().take();
    }

    /// Clear it only if it is still `ticket`'s (a newer login may have replaced it while this
    /// one's second step was in flight); returns whether it was.
    fn take_if(&self, ticket: &str) -> bool {
        let mut p = self.0.lock().unwrap();
        let mine = p.as_ref().is_some_and(|(_, t)| t == ticket);
        if mine {
            p.take();
        }
        mine
    }
}

pub struct Core {
    pub outbox: std::sync::Arc<crate::outbox::Outbox>,
    inner: Mutex<Option<Session>>,
    /// Retries queued messages every 15 s while signed in (a failed send isn't left waiting for
    /// the next send or reconnect).
    retry: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    gateway: Mutex<Option<GatewayHandle>>,
    /// Last gateway state (bug reports include it).
    conn: Mutex<ConnState>,
    store: Store,
    /// The first gateway session's verdict on the stored login (restore_session waits on it).
    boot: watch::Sender<Boot>,
    /// The UI is listening for `pulse://…` events: the gateway may start before it is, so
    /// `forward` holds everything until then (the first Ready must not be emitted into the void).
    ui_attached: watch::Sender<bool>,
    /// setup and restore_session may both try to start the stored session: one at a time.
    starting: Mutex<()>,
    /// The running gateway's `forward`; bumped whenever that gateway is replaced or stopped.
    epoch: Generation,
    /// restore_session calls (one per page load).
    restores: Generation,
    /// The latest session's server and account in this run (kept across `suspend`, reset by a
    /// sign-out): signing in as anyone else clears the webview's cache first.
    last: Mutex<Option<(String, Option<UserId>)>>,
    /// Where each account's `pulse-media` cache lives (`media::scope_dir`).
    media_root: std::path::PathBuf,
    /// The clip editor's open sources, and where their temp files go (`<app local data>/clips`).
    pub(crate) clip_sources: crate::clips::editor::Sources,
    clips_root: std::path::PathBuf,
    /// The signed-in account's clip jobs, once its Ready named it (`start_clip_jobs`).
    clip_jobs: watch::Sender<Option<ClipJobs>>,
    /// Takes a path off the asset scope for good (`forbid_file`); see `release_source`.
    forbid_asset: Box<dyn Fn(&std::path::Path) + Send + Sync>,
    /// Linux: the editor's videos over loopback HTTP (`video_url`); ended with their source.
    pub(crate) videos: crate::video::Videos,
    signed_out: SignedOut,
    mfa: PendingMfa,
    /// Files queued in composers (#57), and where converted images wait to be uploaded.
    pub(crate) attachments: crate::attachments::Stager,
    /// Messages with files being sent, by nonce.
    pub(crate) attachment_sends: crate::attachments::send::Jobs,
    /// Clips, images and files being saved to disk (#205), by key, with their cancel switches.
    pub(crate) downloads: crate::clips::download::Downloads,
    /// Files the user picked or dropped this session (#574): the only paths the file commands take.
    pub chosen: crate::chosen::Chosen,
}

impl Core {
    pub fn new(
        store: Store,
        outbox: crate::outbox::Outbox,
        media_root: std::path::PathBuf,
        signed_out: SignedOut,
    ) -> Self {
        Self {
            outbox: std::sync::Arc::new(outbox),
            inner: Mutex::new(None),
            retry: Mutex::new(None),
            gateway: Mutex::new(None),
            conn: Mutex::new(ConnState::Connecting),
            store,
            boot: watch::channel(Boot::starting()).0,
            ui_attached: watch::channel(false).0,
            starting: Mutex::new(()),
            epoch: Generation::default(),
            restores: Generation::default(),
            last: Mutex::new(None),
            media_root,
            clip_sources: Default::default(),
            clips_root: std::path::PathBuf::new(),
            clip_jobs: watch::channel(None).0,
            forbid_asset: Box::new(|_| {}),
            videos: crate::video::Videos::new(Box::new(|_| false)),
            signed_out,
            mfa: PendingMfa::default(),
            attachment_sends: Default::default(),
            downloads: Default::default(),
            chosen: Default::default(),
            attachments: crate::attachments::Stager::new(
                std::env::temp_dir().join(format!("pulse-attachments-{}", std::process::id())),
            ),
        }
    }

    /// Where queued files' converted copies are written (emptied now: they are from a past run).
    pub fn with_attachments(mut self, dir: std::path::PathBuf) -> Self {
        self.attachments = crate::attachments::Stager::new(dir);
        self
    }

    /// Where the clip editor keeps its temp files (`<root>/<account scope>/sources/<id>/`).
    pub fn with_clips(
        mut self,
        root: std::path::PathBuf,
        forbid_asset: Box<dyn Fn(&std::path::Path) + Send + Sync>,
    ) -> Self {
        self.clips_root = root;
        self.forbid_asset = forbid_asset;
        self
    }

    /// Serves local videos to the webview (`video_url`); `allowed` there is the asset scope.
    pub fn with_videos(mut self, videos: crate::video::Videos) -> Self {
        self.videos = videos;
        self
    }

    /// A source is done (closed, or the account signed out): its temp files are deleted and the
    /// webview can no longer load them. Only the per-id preview and filmstrip are forbidden, never the
    /// user's own file: forbidding is permanent, and opening the same video again must work.
    fn release_source(&self, e: crate::clips::editor::Entry) {
        for p in [&e.preview, &e.filmstrip].into_iter().flatten() {
            (self.forbid_asset)(p);
        }
        crate::clips::editor::remove_dir_later(e.dir);
    }

    /// The editor is done with source `id`: its video addresses end too (after it is removed, so
    /// a `video_url` racing this either made its token first, and it ends here, or makes none).
    fn close_clip_source(&self, id: &str) {
        if let Some(e) = self.clip_sources.remove(id) {
            self.release_source(e);
        }
        self.videos.revoke(id);
    }

    /// Linux: the address the editor of source `source` plays `path` from, if `path` is that
    /// source's file or preview. Paths are compared and kept canonical, so `./a.mkv` and `a.mkv`
    /// share one token and the close ends it. `None` once the source has closed: the token is made
    /// under the sources' lock (`Sources::while_open`), so a close is wholly before or after it.
    pub async fn video_url(&self, source: &str, path: &std::path::Path) -> Option<String> {
        let want = tokio::fs::canonicalize(path).await.ok()?;
        let e = self.clip_sources.get(source)?;
        let mut ours = false;
        for p in [Some(&e.path), e.preview.as_ref()].into_iter().flatten() {
            ours |= tokio::fs::canonicalize(p).await.is_ok_and(|p| p == want);
        }
        if !ours || !self.videos.start().await {
            return None;
        }
        self.clip_sources
            .while_open(source, || self.videos.grant(source, &want))
            .flatten()
    }

    /// This account's clips folder (the same scoping as the media cache); `None` when signed out.
    pub(crate) fn clips_scope(&self) -> Option<std::path::PathBuf> {
        let s = self.inner.lock().unwrap().clone()?;
        let me = s.me?;
        Some(crate::media::scope_dir(&self.clips_root, s.api.base(), &me))
    }

    /// A login or registration begins: whatever second step was pending is superseded (even if
    /// this attempt goes no further), then the address is checked.
    fn start_login(&self, server_url: &str) -> Result<Api, ApiError> {
        self.mfa.clear();
        // the checked, normalised address is the one used for requests and the gateway
        Ok(Api::new(&check_server_url(server_url)?))
    }

    /// The login screen went back from the code step to the password.
    fn cancel_login(&self) {
        self.mfa.clear();
    }

    pub(crate) fn current(&self) -> Result<(Api, String), ApiError> {
        self.inner
            .lock()
            .unwrap()
            .clone()
            .map(|s| (s.api, s.token))
            .ok_or(ApiError::Unauthorized)
    }

    /// What `pulse-media` fetches with, and the cache it may use: `None` when signed out.
    pub(crate) fn media_session(&self) -> Option<crate::media::Session> {
        let s = self.inner.lock().unwrap().clone()?;
        let cache =
            s.me.as_ref()
                .map(|me| crate::media::scope_dir(&self.media_root, s.api.base(), me));
        Some(crate::media::Session {
            api: s.api,
            token: s.token,
            cache,
            alive: s.alive,
        })
    }

    /// Ready named the account behind `token`; ignored if that session has ended since.
    fn learn_me(&self, token: &str, me: UserId) {
        if let Some(s) = self.inner.lock().unwrap().as_mut()
            && s.token == token
        {
            s.me = Some(me);
            // Folders no open source owns (a sign-out in the middle of a job, a crash) go.
            if !self.clips_root.as_os_str().is_empty() {
                let scope = crate::media::scope_dir(&self.clips_root, s.api.base(), &me);
                let open = self.clip_sources.ids();
                tauri::async_runtime::spawn_blocking(move || {
                    crate::clips::editor::clear_stale_sources(&scope, &open);
                });
            }
            *self.last.lock().unwrap() = Some((s.api.base().to_string(), Some(me)));
        }
    }

    /// The session `token` is ready: load its account's clip jobs from disk (once per session; a
    /// reconnect's Ready keeps them). Jobs that were running when Pulse stopped come back failed.
    async fn start_clip_jobs(&self, app: &AppHandle, token: &str) {
        use crate::clips::{encode::FfmpegRunner, ffmpeg::FfmpegPaths, jobs};
        if self.clips_root.as_os_str().is_empty()
            || self
                .clip_jobs
                .borrow()
                .as_ref()
                .is_some_and(|j| j.token() == token)
        {
            return;
        }
        let Some(s) = self
            .inner
            .lock()
            .unwrap()
            .clone()
            .filter(|s| s.token == token)
        else {
            return;
        };
        let Some(dir) = self.clip_jobs_dir(&s) else {
            return;
        };
        // Without ffmpeg (a broken install) a job can still upload and post; preparing fails.
        let paths = ffmpeg_paths(app).unwrap_or(FfmpegPaths {
            ffmpeg: Default::default(),
            ffprobe: Default::default(),
        });
        let (emitter, allow, forbid) = (app.clone(), app.clone(), app.clone());
        let hooks = jobs::Hooks {
            emit: Box::new(move |job| {
                let _ = emitter.emit("clip://job", job);
            }),
            allow_file: Box::new(move |p| {
                let _ = allow.asset_protocol_scope().allow_file(p);
            }),
            forbid_file: Box::new(move |p| {
                let _ = forbid.asset_protocol_scope().forbid_file(p);
            }),
        };
        let loaded = jobs::Jobs::load(dir, FfmpegRunner(paths), s.api, s.token, hooks).await;
        // what's left from last time arrives like any other job update
        for job in self.install_clip_jobs(token, loaded).unwrap_or_default() {
            let _ = app.emit("clip://job", job);
        }
    }

    /// Install `loaded` as session `token`'s clip jobs and return what they hold, unless that
    /// session ended (or another Ready installed them) while the disk was read: then they're
    /// stopped. Checked and swapped under `inner`, the lock `forget` takes before it clears the
    /// jobs, so a sign-out either finds them installed (and discards them) or they never are.
    fn install_clip_jobs(
        &self,
        token: &str,
        loaded: ClipJobs,
    ) -> Option<Vec<crate::clips::jobs::ClipJob>> {
        let inner = self.inner.lock().unwrap();
        let current = inner.as_ref().is_some_and(|s| s.token == token);
        let taken = self
            .clip_jobs
            .borrow()
            .as_ref()
            .is_some_and(|j| j.token() == token);
        if !current || taken {
            drop(inner);
            loaded.stop();
            return None;
        }
        let found = loaded.list();
        let old = self.clip_jobs.send_replace(Some(loaded));
        drop(inner);
        if let Some(old) = old {
            old.stop();
        }
        Some(found)
    }

    /// Quitting (or an update's installer about to take over): stop the clip jobs and park every
    /// editor source (closed to work, kept for [`Self::resume_clips`]), then wait until their
    /// ffmpeg runs have been dropped (and so killed). The runtime's tasks are never dropped at
    /// exit, and neither OS kills a child with its parent. Files stay for next time (a paused job
    /// comes back failed; stale source folders are cleared at the next sign-in).
    pub async fn stop_clips(&self) {
        let jobs = self.clip_jobs.send_replace(None);
        let work = self.clip_sources.park();
        let jobs_done = async {
            if let Some(j) = jobs {
                j.shutdown().await;
            }
        };
        // a preview or filmstrip holds its source's lock until its ffmpeg run is dropped
        let editor_done = async {
            for w in &work {
                drop(w.lock().await);
            }
        };
        tokio::join!(jobs_done, editor_done);
    }

    /// An update's install failed after winding down (#460), which ran [`Self::stop_clips`]: the
    /// editor's parked sources open again (#545), and the signed-in session's clip jobs load
    /// again, as its Ready did (a job that was running comes back failed, as after a restart).
    /// No jobs when they're still there or nobody is signed in.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(crate) async fn resume_clips(&self, app: &AppHandle) {
        // the editor asks again for a preview or filmstrip that winding down cut short
        if self.clip_sources.unpark() {
            let _ = app.emit("clip://sources-back", ());
        }
        let Ok((_, token)) = self.current() else {
            return;
        };
        self.start_clip_jobs(app, &token).await;
    }

    /// `<clips scope>/jobs` of this session's account, once known.
    fn clip_jobs_dir(&self, s: &Session) -> Option<std::path::PathBuf> {
        if self.clips_root.as_os_str().is_empty() {
            return None;
        }
        let me = s.me?;
        Some(crate::media::scope_dir(&self.clips_root, s.api.base(), &me).join("jobs"))
    }

    /// Signing out: stop the clip jobs, then (the returned future) delete their tickets, while
    /// `s`'s token still works, and their folder, whether they were loaded or not.
    fn discard_clip_jobs(
        &self,
        s: &Session,
    ) -> Option<impl std::future::Future<Output = ()> + Send + use<>> {
        if let Some(jobs) = self.clip_jobs.send_replace(None) {
            jobs.stop();
        }
        let dir = self.clip_jobs_dir(s)?;
        Some(crate::clips::jobs::discard_all(
            dir,
            s.api.clone(),
            s.token.clone(),
        ))
    }

    /// A clip is being prepared, uploaded or posted (#460: no installing an update by itself then).
    pub(crate) fn clips_busy(&self) -> bool {
        use crate::clips::jobs::Stage;
        self.clip_jobs.borrow().as_ref().is_some_and(|j| {
            j.list().iter().any(|c| {
                matches!(
                    c.stage,
                    Stage::Preparing | Stage::Uploading | Stage::Posting
                )
            })
        })
    }

    /// This session's clip jobs, waiting for them to load (on the first Ready). The error is the
    /// reason to show: signed out, or not connected yet.
    async fn clip_jobs(&self) -> Result<ClipJobs, String> {
        self.clip_jobs_within(CLIP_JOBS_WAIT).await
    }

    async fn clip_jobs_within(&self, wait: std::time::Duration) -> Result<ClipJobs, String> {
        let (_, token) = self.current().map_err(|_| SIGN_IN_FOR_CLIPS.to_owned())?;
        let mut rx = self.clip_jobs.subscribe();
        let ready = rx.wait_for(|j| j.as_ref().is_some_and(|j| j.token() == token));
        match tokio::time::timeout(wait, ready).await {
            Ok(Ok(j)) => j.clone().ok_or_else(|| NOT_CONNECTED.to_owned()),
            _ => Err(NOT_CONNECTED.to_owned()),
        }
    }

    /// Cancel a clip job. Signed out is fine (sign-out deleted it); not connected yet is an error
    /// to show, since nothing was cancelled.
    async fn cancel_clip_job(&self, id: &str, wait: std::time::Duration) -> Result<(), String> {
        match self.clip_jobs_within(wait).await {
            Ok(jobs) => jobs.cancel(id).await,
            Err(e) if e == SIGN_IN_FOR_CLIPS => Ok(()),
            Err(e) => Err(e),
        }
    }

    /// Remember the session and (re)start the live connection.
    fn activate(
        &self,
        app: &AppHandle,
        api: Api,
        token: String,
        me: Option<UserId>,
        persist: bool,
    ) {
        self.boot.send_replace(Boot::starting());
        crate::logging::session_start(); // report log tails start here
        if persist {
            self.store.save(api.base(), &token);
        }
        self.begin(api.clone(), token.clone(), me);
        let (tx, rx) = mpsc::unbounded_channel();
        tauri::async_runtime::spawn(crate::reports::crash::send_pending(
            app.clone(),
            api.clone(),
            token.clone(),
        ));
        // a failed update found at launch (#460), reported like a crash
        tauri::async_runtime::spawn(crate::updater::report_failed_install(
            app.clone(),
            api.clone(),
            token.clone(),
        ));
        let declare: crate::gateway::AfterReady = {
            let app = app.clone();
            std::sync::Arc::new(move || {
                // try_state: the gateway may start before voice is set up
                let mut frames = app
                    .try_state::<VoiceManager>()
                    .map(|v| after_ready_frames(v.controls()))
                    .unwrap_or_default();
                // what Spotify plays (#275): the server forgets it with the connection
                frames.extend(
                    app.try_state::<crate::activity::MediaActivity>()
                        .and_then(|m| m.after_ready()),
                );
                // the game running (#380): the server forgets it with the connection too
                frames.extend(
                    app.try_state::<crate::games::GameActivity>()
                        .and_then(|g| g.after_ready()),
                );
                // idle (#53): the server forgets it with the connection too
                frames.extend(
                    app.try_state::<crate::idle::Idle>()
                        .and_then(|i| i.after_ready()),
                );
                frames
            })
        };
        let handle = GatewayHandle::spawn_full(
            api.base().to_string(),
            token.clone(),
            tx,
            crate::gateway::Tuning::default(),
            declare,
        );
        // Replacing an old handle drops (and stops) it.
        *self.gateway.lock().unwrap() = Some(handle);
        let epoch = self.epoch.next();
        tauri::async_runtime::spawn(forward(app.clone(), rx, token, epoch));
        let app2 = app.clone();
        let timer = tauri::async_runtime::spawn(async move {
            let mut tick = tokio::time::interval(std::time::Duration::from_secs(15));
            loop {
                tick.tick().await;
                let core = app2.state::<Core>();
                if core.outbox.pending_len() == 0 {
                    continue;
                }
                if let Ok((api, token)) = core.current() {
                    core.outbox.flush(&api, &token, true).await;
                }
            }
        });
        if let Some(old) = self.retry.lock().unwrap().replace(timer) {
            old.abort();
        }
    }

    /// The session part of `activate`. Unless this is provably the same account on the same
    /// server as the run's previous session, the webview's cache is cleared first: it outlives
    /// restarts and a failed restore, and its images say `immutable`.
    fn begin(&self, api: Api, token: String, me: Option<UserId>) {
        let next = (api.base().to_string(), me);
        let same = matches!(
            self.last.lock().unwrap().replace(next.clone()),
            Some(prev) if prev == next && me.is_some()
        );
        if !same {
            (self.signed_out)();
        }
        let mut inner = self.inner.lock().unwrap();
        // the same token (a webview reload) is the same session: its fetches end with it
        let alive = match inner.take() {
            Some(old) if old.token == token => old.alive,
            old => {
                if let Some(old) = old {
                    old.alive.store(false, Ordering::SeqCst);
                }
                Arc::new(AtomicBool::new(true))
            }
        };
        *inner = Some(Session {
            api,
            token,
            me,
            alive,
        });
    }

    /// Startup couldn't restore the stored session. `refused`: its token is dead, so it is
    /// signed out (the caller clears the store); otherwise it stays for the next launch.
    fn give_up_restoring(&self, refused: bool) {
        self.suspend();
        if refused {
            self.forget();
        }
    }

    /// Start the stored session's live connection, once (setup and restore_session both ask; the
    /// first wins). `restart`: the webview reloaded, so a running session starts a fresh gateway
    /// (the new page needs its own Ready). The stored server, or `None` when nobody is signed in.
    pub(crate) fn start_stored(&self, app: &AppHandle, restart: bool) -> Option<String> {
        let _one = self.starting.lock().unwrap();
        let running = self.inner.lock().unwrap().clone();
        if let Some(s) = running {
            let server = s.api.base().to_string();
            if restart {
                self.activate(app, s.api, s.token, s.me, false);
            }
            return Some(server);
        }
        let (api, token) = self.load_stored()?;
        let server = api.base().to_string();
        self.activate(app, api, token, None, false);
        Some(server)
    }

    /// [`Self::start_stored`] at launch, with the stored login `setup` already read (one keychain read for this and
    /// the launch update check).
    pub(crate) fn start_preloaded(&self, app: &AppHandle, stored: Option<(String, String)>) {
        let _one = self.starting.lock().unwrap();
        if self.inner.lock().unwrap().is_some() {
            return;
        }
        if let Some((api, token)) = self.checked_stored(stored) {
            self.activate(app, api, token, None, false);
        }
    }

    /// The stored login, read once (keychain reads block).
    pub(crate) fn read_stored(&self) -> Option<(String, String)> {
        self.store.load()
    }

    /// The stored session to restore, if there is one. Its server address goes through the same
    /// check as a login's and is used as checked (normalised). An address the check refuses (a
    /// hand-edited store, or one saved by an older version) can't be restored: the stored session
    /// is cleared, as for a dead token, and startup shows the login screen.
    fn load_stored(&self) -> Option<(Api, String)> {
        self.checked_stored(self.store.load())
    }

    /// [`Self::load_stored`] for a stored login already read.
    fn checked_stored(&self, stored: Option<(String, String)>) -> Option<(Api, String)> {
        let (stored, token) = stored?;
        let server = match check_server_url(&stored) {
            Ok(s) => s,
            Err(e) => {
                tracing::warn!(error = %e, "stored session's server address refused; signed out");
                self.store.clear(&stored);
                return None;
            }
        };
        if server != stored {
            // Re-key it under the address used from now on, so sign-out clears the right entry.
            self.store.clear(&stored);
            self.store.save(&server, &token);
        }
        Some((Api::new(&server), token))
    }

    /// The stored session's server didn't answer at startup: stop trying, but keep it stored
    /// (the next launch tries again, as before).
    fn suspend(&self) {
        self.gateway.lock().unwrap().take();
        self.epoch.next();
        if let Some(t) = self.retry.lock().unwrap().take() {
            t.abort();
        }
        if let Some(s) = self.inner.lock().unwrap().take() {
            s.alive.store(false, Ordering::SeqCst);
        }
        // after `inner`, as in `forget`: `install_clip_jobs` checks the session under that lock,
        // so jobs installed before this are stopped here, and any later install is refused
        if let Some(jobs) = self.clip_jobs.send_replace(None) {
            jobs.stop();
        }
    }

    /// Turns true once the UI listens for `pulse://…` events (anything emitted earlier is lost).
    pub(crate) fn ui_listening(&self) -> watch::Receiver<bool> {
        self.ui_attached.subscribe()
    }

    /// Forget the session locally (logout, or the server said our token is dead).
    fn deactivate(&self, app: &AppHandle) {
        self.gateway.lock().unwrap().take();
        self.epoch.next();
        if let Some(t) = self.retry.lock().unwrap().take() {
            t.abort();
        }
        // Signed out: nothing from this session may keep running or be sent under the next account.
        self.outbox.clear();
        // the build pop-out (#620) shows nothing of a signed-out account
        crate::build_window::signed_out(app);
        app.state::<VoiceManager>().forget_tokens();
        app.state::<crate::voice::mictest::MicTest>().stop();
        let app = app.clone();
        tauri::async_runtime::spawn(async move { app.state::<VoiceManager>().leave().await });
        self.forget_stored();
    }

    /// `forget`, and the stored session with it (the next launch starts at the login screen).
    /// A paused session (`suspend`) has no live session to name its server, but is still
    /// stored: whatever is stored goes.
    fn forget_stored(&self) {
        let server = match self.forget() {
            Some(api) => Some(api.base().to_string()),
            None => self.store.load().map(|(server, _)| server),
        };
        if let Some(server) = server {
            self.store.clear(&server);
        }
    }

    /// Drop the session and what it cached on this machine: its media cache scope, and the
    /// webview's copies. The next login (even the same account) fetches afresh. The session's
    /// server, if there was one.
    fn forget(&self) -> Option<Api> {
        let session = self.inner.lock().unwrap().take();
        if let Some(s) = &session {
            s.alive.store(false, Ordering::SeqCst);
        }
        let last = self.last.lock().unwrap().take();
        match session.as_ref().and_then(|s| self.discard_clip_jobs(s)) {
            Some(discard) => {
                tauri::async_runtime::spawn(discard);
            }
            None => {
                if let Some(jobs) = self.clip_jobs.send_replace(None) {
                    jobs.stop();
                }
                // a paused session (its token isn't usable here): the folder at least goes, the
                // server sweeps the tickets
                if let Some((base, Some(me))) = last
                    && !self.clips_root.as_os_str().is_empty()
                {
                    let dir = crate::media::scope_dir(&self.clips_root, &base, &me).join("jobs");
                    tauri::async_runtime::spawn_blocking(move || {
                        let _ = std::fs::remove_dir_all(dir);
                    });
                }
            }
        }
        for (e, _) in self.clip_sources.drain() {
            self.release_source(e);
        }
        self.videos.revoke_all();
        (self.signed_out)();
        let s = session?;
        if let Some(me) = &s.me {
            let scope = crate::media::scope_dir(&self.media_root, s.api.base(), me);
            tauri::async_runtime::spawn_blocking(move || {
                if let Err(e) = std::fs::remove_dir_all(&scope)
                    && e.kind() != std::io::ErrorKind::NotFound
                {
                    tracing::warn!(error = %e, "media: cache not removed");
                }
            });
        }
        Some(s.api)
    }

    /// A 401 outside login means the session died server-side: drop it and tell the UI.
    pub(crate) fn check<T>(&self, app: &AppHandle, r: Result<T, ApiError>) -> Result<T, ApiError> {
        if let Err(ApiError::Unauthorized) = &r {
            self.deactivate(app);
            let _ = app.emit("pulse://conn", ConnState::LoggedOut);
        }
        r
    }

    pub(crate) fn conn(&self) -> ConnState {
        *self.conn.lock().unwrap()
    }

    pub(crate) fn send_frame(&self, f: ClientFrame) {
        if let Some(g) = self.gateway.lock().unwrap().as_ref() {
            g.send(f);
        }
    }

    /// Check the live connection now (window focused, network back).
    pub(crate) fn probe_gateway(&self) {
        if let Some(g) = self.gateway.lock().unwrap().as_ref() {
            g.probe();
        }
    }
}

/// Gateway updates → Tauri events for the UI. `epoch`: this gateway's `Core::epoch`.
async fn forward(
    app: AppHandle,
    mut rx: mpsc::UnboundedReceiver<GatewayUpdate>,
    token: String,
    epoch: u64,
) {
    // Everything waits for the UI, not just the emits: the connection state bug reports quote,
    // and a LoggedOut's sign-out (`deactivate`), happen once it listens (within the webview's boot).
    let mut attached = app.state::<Core>().ui_listening();
    let _ = attached.wait_for(|a| *a).await;
    while let Some(u) = rx.recv().await {
        // Replaced (a reload restarts the gateway) or stopped: what the old one had queued is
        // stale, and must not reach the new page or decide the new boot.
        if !app.state::<Core>().epoch.is_current(epoch) {
            return;
        }
        match &u {
            GatewayUpdate::Ready(r) => {
                app.state::<Core>().learn_me(&token, r.me.id);
                // each login's first Ready looks for an app update (#82)
                crate::updater::after_ready(&app, &token);
                // the jobs load on their own: Ready (and what follows) never waits for the disk
                let (a, t) = (app.clone(), token.clone());
                tauri::async_runtime::spawn(async move {
                    a.state::<Core>().start_clip_jobs(&a, &t).await;
                });
                let _ = app.emit("pulse://ready", &**r);
                // the build pop-out's build may have gone while we were away (#620)
                crate::build_window::recheck_after_ready(&app);
            }
            GatewayUpdate::Event(e) => {
                crate::build_window::note_event(&app, e);
                let _ = app.emit("pulse://event", e);
            }
            GatewayUpdate::Connection(state) => {
                let state = *state;
                *app.state::<Core>().conn.lock().unwrap() = state;
                tracing::info!(?state, "gateway");
                if state == ConnState::LoggedOut {
                    app.state::<Core>().deactivate(&app);
                }
                if state == ConnState::Connected {
                    // Back online: send anything queued while we were away.
                    let core = app.state::<Core>();
                    if let Ok((api, token)) = core.current() {
                        let outbox = core.outbox.clone();
                        tauri::async_runtime::spawn(async move {
                            outbox.flush(&api, &token, true).await
                        });
                    }
                }
                let _ = app.emit("pulse://conn", state);
            }
        }
        // after the emit: restore_session returns only once the UI has the Ready
        app.state::<Core>()
            .boot
            .send_modify(|b| b.observe(&u, std::time::Instant::now()));
    }
}

/// What `login` and `login_mfa` tell the UI.
// One per sign-in, serialized straight to the UI: not worth a box for the size of a `User`.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, serde::Serialize, PartialEq)]
#[serde(tag = "status", content = "user", rename_all = "snake_case")]
pub enum LoginResult {
    Ready(User),
    /// Password accepted; ask for the 6-digit code (or a recovery code), then `login_mfa`.
    MfaRequired,
    /// The ticket is gone (`login_mfa` only): back to the password.
    Expired,
}

#[tauri::command]
pub async fn login(
    app: AppHandle,
    core: State<'_, Core>,
    server_url: String,
    username: String,
    password: String,
) -> Result<LoginResult, ApiError> {
    let api = core.start_login(&server_url)?;
    match api.login(&username, &password).await? {
        LoginOutcome::Session(s) => {
            core.activate(&app, api, s.token, Some(s.user.id), true);
            Ok(LoginResult::Ready(s.user))
        }
        LoginOutcome::MfaRequired { ticket } => {
            core.mfa.set(api, ticket);
            Ok(LoginResult::MfaRequired)
        }
    }
}

/// The second login step, for the ticket `login` stored. No ticket (or a dead one) is `Expired`.
#[tauri::command]
pub async fn login_mfa(
    app: AppHandle,
    core: State<'_, Core>,
    code: String,
) -> Result<LoginResult, ApiError> {
    let Some((api, ticket)) = core.mfa.get() else {
        return Ok(LoginResult::Expired);
    };
    match api.login_mfa(&ticket, &code).await? {
        MfaOutcome::Session(s) if core.mfa.take_if(&ticket) => {
            core.activate(&app, api, s.token, Some(s.user.id), true);
            Ok(LoginResult::Ready(s.user))
        }
        MfaOutcome::Session(s) => {
            // The user went back or started another login meanwhile: that one wins, and this
            // session is ended rather than left signed in somewhere unseen.
            let _ = api.logout(&s.token).await;
            Ok(LoginResult::Expired)
        }
        MfaOutcome::Expired => {
            core.mfa.take_if(&ticket);
            Ok(LoginResult::Expired)
        }
    }
}

/// The login screen's Back from the code step: drop the pending ticket now.
#[tauri::command]
pub fn cancel_login(core: State<'_, Core>) {
    core.cancel_login();
}

#[tauri::command]
pub async fn register(
    app: AppHandle,
    core: State<'_, Core>,
    server_url: String,
    invite_code: String,
    username: String,
    password: String,
    website: Option<String>,
) -> Result<User, ApiError> {
    let api = core.start_login(&server_url)?;
    let s = api
        .register(&invite_code, &username, &password, website.as_deref())
        .await?;
    core.activate(&app, api, s.token, Some(s.user.id), true);
    Ok(s.user)
}

/// Longest startup waits for the first gateway session to decide (connect 10 s + Ready 10 s).
const BOOT_WAIT: std::time::Duration = std::time::Duration::from_secs(25);

/// What `restore_session` found.
// One per sign-in, serialized straight to the UI: not worth a box for the size of a `User`.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, serde::Serialize, PartialEq)]
#[serde(tag = "status", content = "user", rename_all = "snake_case")]
pub enum Restored {
    /// Signed in and connected.
    Ready(User),
    /// Nothing stored, or the session is dead: show the login screen.
    LoggedOut,
    /// Signed in, but the server turned the connection away (too many devices / attempts). The
    /// gateway keeps retrying; the app opens when Ready arrives.
    Refused,
}

/// Resume the stored session.
#[tauri::command]
pub async fn restore_session(
    app: AppHandle,
    core: State<'_, Core>,
    voice: State<'_, VoiceManager>,
) -> Result<Restored, ApiError> {
    crate::startup::mark("restore_begin");
    let this = core.restores.next();
    // Runs once per page load: a reload (renderer crash) can't leave the old page's meters
    // counted or its status panel's 1 s link polling running.
    voice.reset_page_views();
    // The UI listens before it calls this. Already attached = the webview reloaded.
    let reload = core.ui_attached.send_replace(true);
    // Keychain read, under a lock setup may hold through its own: not on an async worker.
    let h = app.clone();
    let server =
        tauri::async_runtime::spawn_blocking(move || h.state::<Core>().start_stored(&h, reload))
            .await
            .map_err(|_| ApiError::Network(crate::api::CONNECT_FAILED.into()))?;
    let Some(server) = server else {
        return Ok(Restored::LoggedOut);
    };
    let mut boot = core.boot.subscribe();
    let decided = tokio::time::timeout(BOOT_WAIT, boot.wait_for(|b| !b.is_waiting()))
        .await
        .ok()
        .and_then(|r| r.ok().map(|b| b.clone()));
    crate::startup::mark("restore_end");
    match decided {
        Some(Boot::Ready(user)) => Ok(Restored::Ready(*user)),
        Some(Boot::LoggedOut) => Ok(Restored::LoggedOut), // forward() already cleared the stored session
        // Turned away (too many devices / attempts) but signed in: leave the session and its
        // gateway running. The UI sees the refusal in `pulse://conn`, shows it, and opens the
        // app when Ready arrives.
        Some(Boot::Refused(_)) => Ok(Restored::Refused),
        Some(Boot::UpdateRequired) => {
            // the update screen sits inside the signed-in shell: it needs the user (rare path)
            let (api, token) = core.current()?;
            api.me(&token)
                .await
                .map(Restored::Ready)
                .map_err(|e| e.while_restoring(&server))
        }
        // The page reloaded while this waited (a slow startup): the new page's restore owns the
        // session now, and giving up here would stop the gateway it just started.
        _ if !core.restores.is_current(this) => {
            Err(ApiError::Network(crate::api::CONNECT_FAILED.into()))
        }
        _ => {
            let why = match core.current() {
                Ok((api, token)) => unrestored_reason(&api, &token).await,
                Err(_) => ApiError::Network(crate::api::CONNECT_FAILED.into()),
            };
            core.give_up_restoring(matches!(why, ApiError::Unauthorized));
            match why {
                ApiError::Unauthorized => {
                    core.store.clear(&server);
                    Ok(Restored::LoggedOut)
                }
                e => Err(e.while_restoring(&server)),
            }
        }
    }
}

/// Longest startup asks `/me` why a stored session never reached Ready.
const PROBE_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

/// Startup's stored session never reached Ready: ask `/me` once why (off the happy path), so a
/// reachable server that's struggling says so instead of "didn't answer". Unauthorized = the
/// token is dead; Server = it's having trouble; anything else stays "couldn't connect".
async fn unrestored_reason(api: &Api, token: &str) -> ApiError {
    match tokio::time::timeout(PROBE_WAIT, api.me(token)).await {
        Ok(Err(e @ (ApiError::Unauthorized | ApiError::Server(_)))) => e,
        _ => ApiError::Network(crate::api::CONNECT_FAILED.into()),
    }
}

#[tauri::command]
pub async fn logout(app: AppHandle, core: State<'_, Core>) -> Result<(), ApiError> {
    core.mfa.clear();
    let session = core.inner.lock().unwrap().clone();
    if let Some(discard) = session.as_ref().and_then(|s| core.discard_clip_jobs(s)) {
        // while the token still works, so their tickets go too (a few seconds at most)
        discard.await;
    }
    if let Ok((api, token)) = core.current() {
        let _ = api.logout(&token).await;
    }
    core.deactivate(&app);
    Ok(())
}

/// Settings → Advanced: sign out every other device; this one stays signed in.
#[tauri::command]
pub async fn logout_others(app: AppHandle, core: State<'_, Core>) -> Result<u32, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.logout_others(&token).await)
}

/// Settings → Advanced: change the password (`code` when two-factor is on); every other device
/// is signed out. The passwords are passed straight on: never stored or logged.
#[tauri::command]
pub async fn change_password(
    app: AppHandle,
    core: State<'_, Core>,
    current_password: String,
    new_password: String,
    code: Option<String>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    let code = code.as_deref().map(str::trim).filter(|c| !c.is_empty());
    core.check(
        &app,
        api.change_password(&token, &current_password, &new_password, code)
            .await,
    )
}

/// Settings → Advanced: is two-factor on, and can this server do it at all.
#[tauri::command]
pub async fn two_factor_status(
    app: AppHandle,
    core: State<'_, Core>,
) -> Result<TwoFactorStatus, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.two_factor_status(&token).await)
}

/// What the setup screen shows: the secret for typing in, and the QR code as a module matrix
/// (the `otpauth://` URI stays here). Not `Debug`: it holds the secret.
#[derive(serde::Serialize)]
pub struct TwoFactorSetup {
    pub secret: String,
    pub qr: QrMatrix,
}

/// "ABCDEFGHIJ" -> "ABCD EFGH IJ": easier to read off a screen and type into an authenticator.
fn group_secret(secret: &str) -> String {
    secret
        .as_bytes()
        .chunks(4)
        .map(|c| String::from_utf8_lossy(c).into_owned())
        .collect::<Vec<_>>()
        .join(" ")
}

#[tauri::command]
pub async fn two_factor_setup(
    app: AppHandle,
    core: State<'_, Core>,
    password: String,
) -> Result<TwoFactorSetup, ApiError> {
    let (api, token) = core.current()?;
    let r = core.check(&app, api.two_factor_setup(&token, &password).await)?;
    let qr = crate::qr::qr_matrix(&r.otpauth_uri).ok_or_else(|| {
        ApiError::Rejected("Couldn't draw the QR code; type the key in instead.".into())
    })?;
    Ok(TwoFactorSetup {
        secret: group_secret(&r.secret),
        qr,
    })
}

/// Turns two-factor on; the response holds the recovery codes, shown once.
#[tauri::command]
pub async fn two_factor_enable(
    app: AppHandle,
    core: State<'_, Core>,
    code: String,
) -> Result<TwoFactorEnabledResponse, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.two_factor_enable(&token, &code).await)
}

#[tauri::command]
pub async fn two_factor_disable(
    app: AppHandle,
    core: State<'_, Core>,
    code: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.two_factor_disable(&token, &code).await)
}

#[tauri::command]
pub async fn two_factor_regenerate(
    app: AppHandle,
    core: State<'_, Core>,
    code: String,
) -> Result<RecoveryCodesResponse, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.two_factor_regenerate(&token, &code).await)
}

/// The UI calls this when the network comes back (`online`); window focus probes from Rust.
#[tauri::command]
pub fn gateway_probe(core: State<'_, Core>) {
    core.probe_gateway();
}

#[tauri::command]
pub async fn list_servers(app: AppHandle, core: State<'_, Core>) -> Result<Vec<Server>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.servers(&token).await)
}

#[tauri::command]
pub async fn create_server(
    app: AppHandle,
    core: State<'_, Core>,
    name: String,
) -> Result<Server, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.create_server(&token, &name).await)
}

#[tauri::command]
pub async fn create_channel(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    kind: pulse_protocol::rest::ChannelKind,
    name: String,
    category_id: Option<CategoryId>,
) -> Result<Channel, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.create_channel_in(&token, server_id, kind, &name, category_id)
            .await,
    )
}

/// A new category at the bottom of the server's channel list (#54).
#[tauri::command]
pub async fn create_category(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    name: String,
) -> Result<Category, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.create_category(&token, server_id, &name).await)
}

#[tauri::command]
pub async fn rename_category(
    app: AppHandle,
    core: State<'_, Core>,
    category_id: CategoryId,
    name: String,
) -> Result<Category, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.rename_category(&token, category_id, &name).await)
}

#[tauri::command]
pub async fn delete_category(
    app: AppHandle,
    core: State<'_, Core>,
    category_id: CategoryId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.delete_category(&token, category_id).await)
}

/// Saves a whole new order of the server's channel list (#55); a stale one is refused in the
/// server's words.
#[tauri::command]
pub async fn save_layout(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    layout: SaveLayoutRequest,
) -> Result<ServerLayout, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.save_layout(&token, server_id, &layout).await)
}

#[tauri::command]
pub async fn leave_server(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.leave_server(&token, server_id).await)
}

#[tauri::command]
pub async fn transfer_server(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    user_id: UserId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.transfer_server(&token, server_id, user_id).await)
}

/// Your status in one server (#154), or `None` for Same as everywhere. Your whole list back.
#[tauri::command]
pub async fn set_server_status(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    status: Option<pulse_protocol::rest::Status>,
) -> Result<Vec<pulse_protocol::rest::ServerStatus>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_server_status(&token, server_id, status).await)
}

/// A server's banner (#475): a banner-upload hash, or `None` to remove it. Its owner only.
#[tauri::command]
pub async fn set_server_banner(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    hash: Option<String>,
) -> Result<Server, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_server_banner(&token, server_id, hash).await)
}

/// A server's icon (#55): an avatar-upload hash, or `None` to remove it. Its owner only.
#[tauri::command]
pub async fn set_server_icon(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    hash: Option<String>,
) -> Result<Server, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_server_icon(&token, server_id, hash).await)
}

/// Rename a server (#55). Its owner only.
#[tauri::command]
pub async fn rename_server(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    name: String,
) -> Result<Server, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.rename_server(&token, server_id, name).await)
}

#[tauri::command]
pub async fn remove_server_member(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    user_id: UserId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.remove_server_member(&token, server_id, user_id).await,
    )
}

/// The signed-in server's address (#80): invite links are made from it, and links to it are recognised in chat.
#[tauri::command]
pub fn server_origin(core: State<'_, Core>) -> Option<String> {
    let (api, _) = core.current().ok()?;
    Some(api.base().to_owned())
}

#[tauri::command]
pub async fn create_server_invite(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    request: CreateServerInviteRequest,
) -> Result<ServerInvite, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.create_server_invite(&token, server_id, &request).await,
    )
}

#[tauri::command]
pub async fn list_server_invites(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<Vec<ServerInvite>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.server_invites(&token, server_id).await)
}

#[tauri::command]
pub async fn invite_preview(
    app: AppHandle,
    core: State<'_, Core>,
    code: String,
) -> Result<InvitePreview, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.invite_preview(&token, &code).await)
}

/// Change a live invite link you made, keeping its code (#80).
#[tauri::command]
pub async fn update_invite(
    app: AppHandle,
    core: State<'_, Core>,
    code: String,
    request: pulse_protocol::rest::UpdateServerInviteRequest,
) -> Result<ServerInvite, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.update_invite(&token, &code, &request).await)
}

#[tauri::command]
pub async fn revoke_invite(
    app: AppHandle,
    core: State<'_, Core>,
    code: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.revoke_invite(&token, &code).await)
}

#[tauri::command]
pub async fn accept_invite(
    app: AppHandle,
    core: State<'_, Core>,
    code: String,
) -> Result<Server, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.accept_invite(&token, &code).await)
}

#[tauri::command]
pub async fn list_server_bans(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<Vec<ServerBan>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.server_bans(&token, server_id).await)
}

#[tauri::command]
pub async fn set_server_ban(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    user_id: UserId,
    on: bool,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_server_ban(&token, server_id, user_id, on).await,
    )
}

#[tauri::command]
pub async fn list_channels(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<Vec<Channel>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.channels(&token, server_id).await)
}

#[tauri::command]
pub async fn list_members(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<Vec<Member>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.members(&token, server_id).await)
}

#[tauri::command]
pub async fn list_messages(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    before: Option<MessageId>,
) -> Result<Vec<Message>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.messages(&token, channel_id, before).await)
}

#[tauri::command]
pub async fn send_message(
    core: State<'_, Core>,
    channel_id: ChannelId,
    content: String,
    reply_to_id: Option<MessageId>,
    nonce: String,
    gif: Option<Gif>,
) -> Result<(), ApiError> {
    // Queue first, then try: offline sends survive until the connection is back (or fail visibly).
    // `gif`: a GIF from the picker (#58), whose `content` is its GIPHY link.
    core.outbox
        .enqueue_gif(nonce, channel_id, content, reply_to_id, None, gif);
    if let Ok((api, token)) = core.current() {
        core.outbox.flush(&api, &token, false).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn edit_message(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    content: String,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.edit_message(&token, message_id, &content).await)
}

#[tauri::command]
pub async fn delete_message(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.delete_message(&token, message_id).await)
}

/// Pin a message (#178) for an hour, a day, a week or for good.
#[tauri::command]
pub async fn pin_message(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    duration: PinDuration,
) -> Result<Pin, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.pin_message(&token, message_id, duration).await)
}

#[tauri::command]
pub async fn unpin_message(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.unpin_message(&token, message_id).await)
}

/// Share a Spotify link to a voice channel's stage (#234).
#[tauri::command]
pub async fn share_to_stage(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    url: String,
) -> Result<StageShare, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.share_to_stage(&token, channel_id, &url).await)
}

/// Start a watch party in a voice channel (#384; Twitch too, #459), or change its video.
#[tauri::command]
pub async fn start_watch_party(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    source: Option<WatchSource>,
    video_id: String,
    title: Option<String>,
) -> Result<WatchParty, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.start_watch_party(
            &token,
            channel_id,
            source.unwrap_or_default(),
            &video_id,
            title,
        )
        .await,
    )
}

/// One change to a voice channel's watch party (#384).
#[tauri::command]
pub async fn watch_party_action(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    action: WatchPartyAction,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.watch_party_action(&token, channel_id, &action).await,
    )
}

/// End a voice channel's watch party for everyone (#384).
#[tauri::command]
pub async fn end_watch_party(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.end_watch_party(&token, channel_id).await)
}

/// Stop a stage share for everyone (#234).
#[tauri::command]
pub async fn stop_stage_share(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    share_id: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.stop_stage_share(&token, channel_id, &share_id).await,
    )
}

/// A chat's pins, newest pin first.
#[tauri::command]
pub async fn list_pins(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
) -> Result<Vec<PinnedMessage>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.list_pins(&token, channel_id).await)
}

/// Removes your message's preview for `url`, or all of them (`None`), for everyone.
#[tauri::command]
pub async fn hide_embed(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    url: Option<String>,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.hide_embed(&token, message_id, url.as_deref()).await,
    )
}

/// Shows your message's removed previews again, for everyone (#94).
#[tauri::command]
pub async fn show_embeds(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.show_embeds(&token, message_id).await)
}

/// Where link-preview players load from: the embed page's origin, only when signed in to the
/// server the app CSP allows framing (`None` otherwise: play opens the link instead).
#[tauri::command]
pub fn embed_origin(core: State<'_, Core>) -> Option<String> {
    let (api, _) = core.current().ok()?;
    crate::embed_window::embed_origin_for(api.base()).map(str::to_owned)
}

/// "Read media activity", "Show my activity" (#275) and "Share music from other players" (#322, `sources`; absent
/// from an older page: both on), from the page's saved settings at boot and on every change. Reading off: no watcher
/// at all.
#[tauri::command]
pub fn set_media_activity(
    m: State<'_, crate::activity::MediaActivity>,
    read: bool,
    show: bool,
    sources: Option<crate::activity::Sources>,
) {
    m.set(read, show, sources.unwrap_or_default());
}

/// Whether Pulse reads media now, and what it last read (Settings shows it).
#[tauri::command]
pub fn media_activity(m: State<'_, crate::activity::MediaActivity>) -> crate::activity::MediaState {
    m.state()
}

/// Settings → Game activity (#380): the switches and the hand-added games, from the page's saved settings at boot and
/// on every change. Master off: no poller at all.
#[tauri::command]
pub fn set_game_activity(
    g: State<'_, crate::games::GameActivity>,
    settings: crate::games::GameSettings,
) {
    g.set(settings);
}

/// Settings → Chat → Clip drop (#382): its switch and folders, from the page's saved settings at boot and on every
/// change. Its own feature: it runs with Game activity off and never starts game detection.
#[tauri::command]
pub fn set_clip_drop(
    app: AppHandle,
    clips: State<'_, crate::games::clipdrop::ClipDrop>,
    settings: crate::games::clipdrop::ClipDropSettings,
) {
    clips.set(settings.on, settings.watched(app.path().video_dir().ok()));
}

fn clip_drop_default_paths(app: &AppHandle) -> Vec<std::path::PathBuf> {
    crate::games::clipdrop::default_folders(app.path().video_dir().ok())
}

/// The folders clip drop watches when none were chosen (#382): Game Bar's `Videos\Captures` and NVIDIA's `Videos`
/// (its per-game subfolders). None outside Windows: nothing is watched there.
#[tauri::command]
pub fn clip_drop_defaults(app: AppHandle) -> Vec<String> {
    if !cfg!(windows) {
        return Vec::new();
    }
    clip_drop_default_paths(&app)
        .into_iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect()
}

/// A folder picked for clip drop to watch (#382); `None` when cancelled.
#[tauri::command]
pub async fn pick_clip_folder(app: AppHandle) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file();
    if let Some(win) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&win);
    }
    dialog.pick_folder(move |f| {
        let _ = tx.send(f);
    });
    let picked = rx.await.ok().flatten()?.into_path().ok()?;
    Some(picked.to_string_lossy().into_owned())
}

/// Whether Pulse looks for games now, and the one it sees (Settings shows it).
#[tauri::command]
pub fn game_activity(g: State<'_, crate::games::GameActivity>) -> crate::games::GameState {
    g.state()
}

/// A game's exe picked for "Add a game" (#380): its path (kept on this computer) and a name to start from (the
/// file's, without `.exe`). `None` when cancelled.
#[derive(serde::Serialize)]
pub struct PickedGame {
    pub exe: String,
    pub name: String,
}

#[tauri::command]
pub async fn pick_game_exe(app: AppHandle) -> Option<PickedGame> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().add_filter("Game", &["exe"]);
    if let Some(win) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&win);
    }
    dialog.pick_file(move |f| {
        let _ = tx.send(f);
    });
    let picked = rx.await.ok().flatten()?.into_path().ok()?;
    let name = picked
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    Some(PickedGame {
        exe: picked.to_string_lossy().into_owned(),
        name,
    })
}

/// Tell others you're typing (the UI throttles to 1 per 3 s).
#[tauri::command]
pub fn send_typing(core: State<'_, Core>, channel_id: pulse_protocol::ids::ChannelId) {
    core.send_frame(ClientFrame::Typing { channel_id });
}

// ---------- voice ----------

fn flags(c: Controls) -> pulse_protocol::gateway::VoiceFlags {
    pulse_protocol::gateway::VoiceFlags {
        muted: c.muted,
        deafened: c.deafened,
    }
}

/// Sent after every gateway Ready: the server forgets declared flags on restart, and a toggle
/// made while offline never reached it.
fn after_ready_frames(c: Controls) -> Vec<ClientFrame> {
    vec![ClientFrame::VoiceState { flags: flags(c) }]
}

#[tauri::command]
pub async fn join_voice(
    app: AppHandle,
    core: State<'_, Core>,
    voice: State<'_, VoiceManager>,
    stream_audio: State<'_, StreamAudio>,
    channel_id: ChannelId,
    config: AudioConfig,
    // the channel's bitrate in kbps (#75); absent = Default (and from a UI that predates it)
    bitrate: Option<u32>,
) -> Result<(), VoiceError> {
    let (api, token) = core.current()?;
    tracing::info!(%channel_id, input = ?config.input, output = ?config.output, gain = config.input_gain_pct, ?bitrate, "join_voice");
    voice.set_channel_bitrate(channel_id, bitrate).await;
    // a mic test still running would hold the devices the call is about to open (the page drops its Stop button)
    // (closing its devices waits for their threads)
    tokio::task::block_in_place(|| app.state::<crate::voice::mictest::MicTest>().stop());
    // a switch leaves the last channel's stream room (and ends our stream audio there)
    stream_audio.leave().await;
    let r = voice
        .join(&api, &token, channel_id, config, AudioMode::Real)
        .await;
    if let Err(VoiceError::Api(ApiError::Unauthorized)) = &r {
        let _ = core.check::<()>(&app, Err(ApiError::Unauthorized));
    }
    r?;
    // Tell everyone our current mute/deafen state (it persists across channels).
    core.send_frame(ClientFrame::VoiceState {
        flags: flags(voice.controls()),
    });
    Ok(())
}

/// A voice channel's bitrate changed (#75): a call there changes its mic's bitrate now. Whether
/// a call there has it.
#[tauri::command]
pub async fn set_voice_bitrate(
    voice: State<'_, VoiceManager>,
    channel_id: ChannelId,
    bitrate: Option<u32>,
) -> Result<bool, VoiceError> {
    Ok(voice.set_channel_bitrate(channel_id, bitrate).await)
}

#[tauri::command]
pub async fn leave_voice(
    app: AppHandle,
    voice: State<'_, VoiceManager>,
    stream_audio: State<'_, StreamAudio>,
    sounds: State<'_, crate::soundboard::Cache>,
) -> Result<(), VoiceError> {
    stream_audio.leave().await;
    voice.leave().await;
    // out of the call: its decoded soundboard sounds (up to ~27 MB) and, on Linux, the memory its audio chain freed
    sounds.clear();
    crate::memory::trim_after_call(move || !app.state::<VoiceManager>().busy_with_devices());
    Ok(())
}

/// Hovering a voice channel (a click usually follows within 150-400 ms).
#[tauri::command]
pub async fn prefetch_voice(
    core: State<'_, Core>,
    voice: State<'_, VoiceManager>,
    channel_id: ChannelId,
) -> Result<(), VoiceError> {
    if let Ok((api, token)) = core.current() {
        voice.prefetch(&api, &token, channel_id);
    }
    Ok(())
}

#[tauri::command]
pub async fn toggle_mute(
    core: State<'_, Core>,
    voice: State<'_, VoiceManager>,
) -> Result<Controls, VoiceError> {
    let c = voice.toggle_mute().await;
    core.send_frame(ClientFrame::VoiceState { flags: flags(c) });
    Ok(c)
}

#[tauri::command]
pub async fn toggle_deafen(
    core: State<'_, Core>,
    voice: State<'_, VoiceManager>,
) -> Result<Controls, VoiceError> {
    let c = voice.toggle_deafen().await;
    core.send_frame(ClientFrame::VoiceState { flags: flags(c) });
    Ok(c)
}

/// Server mute / deafen someone in a server's voice channels, or undo it (#140).
#[tauri::command]
pub async fn server_voice(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    user_id: UserId,
    mute: Option<bool>,
    deafen: Option<bool>,
) -> Result<pulse_protocol::rest::ServerVoiceMod, ApiError> {
    let (api, token) = core.current()?;
    let req = pulse_protocol::rest::SetServerVoiceRequest { mute, deafen };
    core.check(
        &app,
        api.set_server_voice(&token, server_id, user_id, &req).await,
    )
}

/// Disconnect someone from a server's voice channel now (#140).
#[tauri::command]
pub async fn disconnect_voice(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    user_id: UserId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.disconnect_voice(&token, server_id, user_id).await)
}

/// The server's mute / deafen of you in your call's server (#140), as the UI's gateway state says.
/// Not sent back to the server: it is the server's state (your declared flags stay your own).
#[tauri::command]
pub async fn set_server_voice(
    voice: State<'_, VoiceManager>,
    muted: bool,
    deafened: bool,
) -> Result<Controls, VoiceError> {
    Ok(voice.set_server(muted, deafened).await)
}

/// The volume mixer's Calls section (percent): the master, Voices and Streams. The Soundboard
/// notch isn't here: it rides along with each `soundboard_play`.
#[tauri::command]
pub async fn set_call_mix(
    voice: State<'_, VoiceManager>,
    ghost_out: State<'_, crate::stream::ghost_out::GhostOutput>,
    calls_percent: u16,
    voices_percent: u16,
    streams_percent: u16,
) -> Result<(), VoiceError> {
    voice
        .set_call_mix(calls_percent, voices_percent, streams_percent)
        .await;
    // a ghost watching outside a call hears streams through speakers of its own
    if let Some(m) = ghost_out.open_mixer() {
        voice.apply_call_mix(&m);
    }
    Ok(())
}

#[tauri::command]
pub async fn set_peer_volume(
    voice: State<'_, VoiceManager>,
    user_id: String,
    percent: u16,
) -> Result<(), VoiceError> {
    voice.set_peer_volume(user_id, percent).await;
    Ok(())
}

#[tauri::command]
pub async fn set_audio_config(
    voice: State<'_, VoiceManager>,
    config: AudioConfig,
) -> Result<(), VoiceError> {
    voice.set_audio_config(config).await
}

#[derive(serde::Serialize)]
pub struct AudioDevices {
    inputs: Vec<DeviceInfo>,
    outputs: Vec<DeviceInfo>,
}

/// How long Settings waits for the system to list its audio devices (#353): enumeration can block for seconds (a
/// Bluetooth headset waking, many virtual endpoints).
const LIST_DEVICES_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// Device enumeration can block, so it runs on a blocking thread (never a runtime worker or the UI thread), and the
/// page waits at most [`LIST_DEVICES_TIMEOUT`] for it (a list still stuck then finishes on its own and is dropped).
#[tauri::command]
pub async fn list_audio_devices() -> Result<AudioDevices, String> {
    let list = tokio::task::spawn_blocking(|| AudioDevices {
        inputs: crate::voice::devices::list_inputs(),
        outputs: crate::voice::devices::list_outputs(),
    });
    match tokio::time::timeout(LIST_DEVICES_TIMEOUT, list).await {
        Ok(Ok(d)) => Ok(d),
        Ok(Err(e)) => Err(format!("couldn't list audio devices: {e}")),
        Err(_) => {
            tracing::warn!("voice: listing audio devices timed out");
            Err("the system took too long to list audio devices".into())
        }
    }
}

/// async: MicTest spawns tokio tasks, which need a runtime (sync commands run on the UI thread).
#[tauri::command]
pub async fn start_mic_test(
    app: AppHandle,
    voice: State<'_, VoiceManager>,
    mic: State<'_, crate::voice::mictest::MicTest>,
    config: AudioConfig,
) -> Result<(), VoiceError> {
    // a second set of streams on the call's devices fights the call for them (the page disables the button too)
    if voice.busy_with_devices() {
        return Err(VoiceError::InCall);
    }
    let handle = app.clone();
    // opening devices can block for seconds (a Bluetooth headset): let the runtime move other
    // work off this worker meanwhile
    tokio::task::block_in_place(|| {
        mic.start(
            &config,
            std::sync::Arc::new(move |e| {
                let _ = handle.emit("voice://event", &e);
            }),
        )
    })
}

#[tauri::command]
pub async fn stop_mic_test(
    mic: State<'_, crate::voice::mictest::MicTest>,
) -> Result<(), VoiceError> {
    mic.stop();
    Ok(())
}

/// Where a mic sample went (#583): both WAVs, their folder, and how many seconds were recorded.
#[derive(serde::Serialize)]
pub struct MicSampleSaved {
    pub raw: String,
    pub sent: String,
    pub folder: String,
    pub seconds: f32,
}

/// "Record a mic sample" (#583): ~15 s of the mic, raw (before APM) and sent (after the gate), as two 48 kHz mono
/// 16-bit WAVs in the log folder, replacing the last pair. Needs the mic running: in a call or in the mic test (both
/// feed the same recorder). Returns once the recording is full (or the mic stopped part way).
#[tauri::command]
pub async fn record_mic_sample(
    core: State<'_, Core>,
    log_dir: State<'_, crate::reports::LogDir>,
) -> Result<MicSampleSaved, String> {
    use crate::voice::devices::INTERNAL_RATE;
    use crate::voice::micsample::{self, RECORDER, SAMPLES, SECONDS};
    use std::time::{Duration, Instant};
    if !RECORDER.start(SAMPLES) {
        return Err("A mic sample is already being recorded.".into());
    }
    let started = Instant::now();
    let deadline = Duration::from_secs(SECONDS as u64 + 5);
    let (mut last, mut last_change) = (0, started);
    loop {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if RECORDER.full() {
            break;
        }
        let n = RECORDER.recorded();
        if n != last {
            (last, last_change) = (n, Instant::now());
        }
        // nothing for a while: the mic isn't running (or stopped part way: keep what came)
        if last_change.elapsed() > Duration::from_millis(1500) || started.elapsed() > deadline {
            break;
        }
    }
    let takes = RECORDER.finish().unwrap_or(micsample::Takes {
        raw: Vec::new(),
        sent: Vec::new(),
    });
    let seconds = takes.raw.len() as f32 / INTERNAL_RATE as f32;
    if seconds < 1.0 {
        return Err("No audio from your mic. Join a call or start \"Let's check\" first.".into());
    }
    let dir = log_dir.0.clone();
    let (raw_peak, sent_peak) = (
        micsample::peak_dbfs(&takes.raw),
        micsample::peak_dbfs(&takes.sent),
    );
    let (raw, sent) = tauri::async_runtime::spawn_blocking(move || micsample::save(&dir, &takes))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| {
            tracing::warn!("voice: couldn't save the mic sample: {e}");
            format!("Couldn't save the mic sample: {e}")
        })?;
    RECORDER.saved_at(crate::reports::unix_now());
    tracing::info!(
        seconds = format!("{seconds:.1}"),
        raw_peak_dbfs = format!("{raw_peak:.1}"),
        sent_peak_dbfs = format!("{sent_peak:.1}"),
        folder = %crate::logging::redact_home(&log_dir.0),
        "voice: mic sample saved"
    );
    // "Show in folder" may reveal them
    core.downloads.saved(raw.clone());
    core.downloads.saved(sent.clone());
    Ok(MicSampleSaved {
        raw: raw.display().to_string(),
        sent: sent.display().to_string(),
        folder: log_dir.0.display().to_string(),
        seconds,
    })
}

/// A voice meter appeared in (`on`) or left the UI: in a call, levels are sent only while one shows.
#[tauri::command]
pub fn watch_voice_meters(voice: State<'_, VoiceManager>, on: bool) {
    voice.watch_meters(on);
}

/// A reactive ring appeared (`on`) or the last one went: levels are sent only while one is shown (#651).
#[tauri::command]
pub fn watch_voice_rings(voice: State<'_, VoiceManager>, on: bool) {
    voice.watch_rings(on);
}

/// The status panel opened (`on`) or closed: ping, jitter and loss are sent only while it is open.
#[tauri::command]
pub fn watch_voice_link(voice: State<'_, VoiceManager>, on: bool) {
    voice.watch_link(on);
}

/// Asks the page to open the quick switcher (#319), after the window is brought up.
pub const QUICK_SWITCH_EVENT: &str = "pulse://quick-switch";

/// What the page is told with [`QUICK_SWITCH_EVENT`]: whether Pulse was already in front, so pressing
/// the bind again closes the switcher, as a launcher's does.
#[derive(Clone, Copy, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickSwitch {
    pub was_focused: bool,
}

/// Asks the page to do a bound action it owns (#72): leave the call, or Go Live.
pub const KEYBIND_ACTION_EVENT: &str = "pulse://keybind-action";

/// What the page is told with [`KEYBIND_ACTION_EVENT`]: the action, by its keybinds key.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KeybindAction {
    LeaveCall,
    GoLive,
}

impl KeybindAction {
    fn of(c: crate::ipc::Command) -> Self {
        if c == crate::ipc::Command::GoLive {
            Self::GoLive
        } else {
            Self::LeaveCall
        }
    }
}

/// Bring the window up (unminimised, shown, focused) and ask the page to open the switcher.
fn quick_switch(app: &AppHandle) {
    let was_focused = app.get_webview_window("main").is_some_and(|w| {
        w.is_focused().unwrap_or(false)
            && w.is_visible().unwrap_or(false)
            && !w.is_minimized().unwrap_or(true)
    });
    crate::bring_to_front(app);
    let _ = app.emit(QUICK_SWITCH_EVENT, QuickSwitch { was_focused });
}

/// Hotkey path (IPC on Linux, keyboard/mouse hooks on Windows): toggle + broadcast, same as the
/// buttons; the quick switcher's bind brings the window up instead.
pub fn hotkey(app: &AppHandle, c: crate::ipc::Command) {
    use crate::ipc::Command;
    match c {
        Command::QuickSwitch => return quick_switch(app),
        // the page does these, as its own buttons do (#72); Go Live's picker needs the window
        Command::LeaveCall | Command::GoLive => {
            if c == Command::GoLive {
                crate::bring_to_front(app);
            }
            let action = KeybindAction::of(c);
            let _ = app.emit(KEYBIND_ACTION_EVENT, action);
            return;
        }
        Command::ToggleMute | Command::ToggleDeafen => {}
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let voice = app.state::<VoiceManager>();
        let controls = match c {
            crate::ipc::Command::ToggleMute => voice.toggle_mute().await,
            crate::ipc::Command::ToggleDeafen => voice.toggle_deafen().await,
            _ => return,
        };
        app.state::<Core>().send_frame(ClientFrame::VoiceState {
            flags: flags(controls),
        });
    });
}

static SOUND_LOG_BUDGET: std::sync::Mutex<Option<crate::logging::LineBudget>> =
    std::sync::Mutex::new(None);

/// UI sound, played natively (see sounds.rs for why not in the webview). `ringing` is one cycle of
/// `ringtone` (#174; missing = Classic), whatever the set.
#[tauri::command]
pub async fn play_sound(
    name: String,
    set: Option<String>,
    volume: Option<f32>,
    output: Option<String>,
    ringtone: Option<String>,
) {
    let set = set.as_deref().unwrap_or(crate::sounds::DEFAULT_SET);
    // with `window focus`, shows whether a message sound was asked for (a name from a fixed list);
    // budgeted, so a page loop can't flood the log
    crate::logging::log_budgeted(
        &SOUND_LOG_BUDGET,
        20,
        2.0,
        || tracing::info!(name = %crate::logging::one_line(&name, 32), "sound"),
        |n| tracing::warn!("sound: {n} lines dropped (too many)"),
    );
    if name == "ringing" {
        let id = ringtone
            .as_deref()
            .unwrap_or(crate::sounds::DEFAULT_RINGTONE);
        crate::sounds::play_ringtone_once(id, crate::sounds::gain(volume), output);
    } else {
        crate::sounds::play(set, &name, crate::sounds::gain(volume), output);
    }
}

/// The incoming-call ringtone, on loop until [`stop_ringtone`] (#50). The UI decides when (DND,
/// muted conversations); a second start replaces the first. `ringtone` is the one picked in
/// Settings (#174; missing or unknown = Classic).
#[tauri::command]
pub async fn start_ringtone(volume: Option<f32>, output: Option<String>, ringtone: Option<String>) {
    tracing::info!("ringtone: start");
    let id = ringtone
        .as_deref()
        .unwrap_or(crate::sounds::DEFAULT_RINGTONE);
    crate::sounds::ring::start(id, crate::sounds::gain(volume), output);
}

#[tauri::command]
pub async fn stop_ringtone() {
    if crate::sounds::ring::stop() {
        tracing::info!("ringtone: stop");
    }
}

/// Start a call in a DM or group (ringing the others), or join the one going on (#50).
#[tauri::command]
pub async fn start_call(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
) -> Result<pulse_protocol::rest::StartCallResponse, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.start_call(&token, channel_id).await)
}

/// Stop a call ringing you, on all your devices; the caller isn't told (#50).
#[tauri::command]
pub async fn decline_call(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.decline_call(&token, channel_id).await)
}

#[tauri::command]
pub async fn create_dm(
    app: AppHandle,
    core: State<'_, Core>,
    user_ids: Vec<UserId>,
) -> Result<Channel, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.create_dm(&token, user_ids).await)
}

#[tauri::command]
pub async fn add_members(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    user_ids: Vec<UserId>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.add_members(&token, channel_id, user_ids).await)
}

#[tauri::command]
pub async fn remove_member(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    user_id: UserId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.remove_member(&token, channel_id, user_id).await)
}

#[tauri::command]
pub async fn rename_channel(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    name: Option<String>,
) -> Result<Channel, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.rename_channel(&token, channel_id, name).await)
}

/// A voice channel's bitrate in kbps (#75), or `None` for Default; everyone hears ChannelUpdated.
#[tauri::command]
pub async fn set_channel_bitrate(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    bitrate: Option<u32>,
) -> Result<Channel, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_channel_bitrate(&token, channel_id, bitrate).await,
    )
}

/// A group's icon (#56): an avatar-upload hash, or `None` to clear it.
#[tauri::command]
pub async fn set_group_icon(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    hash: Option<String>,
) -> Result<Channel, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_group_icon(&token, channel_id, hash).await)
}

#[tauri::command]
pub async fn delete_channel(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.delete_channel(&token, channel_id).await)
}

#[tauri::command]
pub async fn set_channel_archived(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    archived: bool,
) -> Result<Channel, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_channel_archived(&token, channel_id, archived).await,
    )
}

#[tauri::command]
pub async fn list_deleted_channels(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<Vec<DeletedChannel>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.list_deleted_channels(&token, server_id).await)
}

#[tauri::command]
pub async fn restore_channel(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
) -> Result<Channel, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.restore_channel(&token, channel_id).await)
}

#[tauri::command]
pub async fn delete_server(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    name: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.delete_server(&token, server_id, &name).await)
}

#[tauri::command]
pub async fn list_deleted_servers(
    app: AppHandle,
    core: State<'_, Core>,
) -> Result<Vec<DeletedServer>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.list_deleted_servers(&token).await)
}

#[tauri::command]
pub async fn restore_server(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<Server, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.restore_server(&token, server_id).await)
}

#[tauri::command]
pub async fn purge_channel(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.purge_channel(&token, channel_id).await)
}

/// A page of your inbox (#306), newest first.
#[tauri::command]
pub async fn inbox(
    app: AppHandle,
    core: State<'_, Core>,
    before: Option<MessageId>,
    mentions: bool,
    filter: Option<pulse_protocol::rest::InboxFilter>,
) -> Result<InboxPage, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.inbox(&token, before, mentions, filter.as_ref()).await,
    )
}

/// Your own order of a server's channel list (#304), or back to the server's (`None`).
#[tauri::command]
pub async fn set_channel_order(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    request: Option<pulse_protocol::rest::ChannelOrderRequest>,
) -> Result<Option<pulse_protocol::rest::ChannelOrder>, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_channel_order(&token, server_id, request.as_ref())
            .await,
    )
}

/// Replace your saved inbox filters (#307).
#[tauri::command]
pub async fn save_inbox_filters(
    app: AppHandle,
    core: State<'_, Core>,
    filters: Vec<pulse_protocol::rest::InboxFilter>,
) -> Result<Vec<pulse_protocol::rest::InboxFilter>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.save_inbox_filters(&token, filters).await)
}

/// How many inbox items are unread (#306).
#[tauri::command]
pub async fn inbox_unread(app: AppHandle, core: State<'_, Core>) -> Result<u32, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.inbox_unread(&token).await)
}

/// Reply threads you're part of with replies you haven't seen (#326).
#[tauri::command]
pub async fn inbox_threads(
    app: AppHandle,
    core: State<'_, Core>,
) -> Result<pulse_protocol::rest::InboxThreads, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.inbox_threads(&token).await)
}

/// An inbox item was opened (#306).
#[tauri::command]
pub async fn inbox_read(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.inbox_read(&token, message_id).await)
}

/// The inbox's Mark all read (#306), up to the newest item shown.
#[tauri::command]
pub async fn inbox_read_all(
    app: AppHandle,
    core: State<'_, Core>,
    upto: Option<MessageId>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.inbox_read_all(&token, upto).await)
}

#[tauri::command]
pub async fn mark_read(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    message_id: MessageId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.mark_read(&token, channel_id, message_id).await)
}

/// The channel menu's "Mark as read" (#111): the channel and its quote and clip threads.
#[tauri::command]
pub async fn mark_channel_read(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.mark_channel_read(&token, channel_id).await)
}

#[tauri::command]
pub async fn set_mute(
    app: AppHandle,
    core: State<'_, Core>,
    target_kind: MuteTarget,
    target_id: String,
    until: Option<String>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    let req = SetMuteRequest {
        target_kind,
        target_id,
        until,
    };
    core.check(&app, api.set_mute(&token, &req).await)
}

/// Your notification level for a server or a server channel (#195); `level: None` = back to the default.
#[tauri::command]
pub async fn set_notify_level(
    app: AppHandle,
    core: State<'_, Core>,
    target_kind: MuteTarget,
    target_id: String,
    level: Option<NotifyLevel>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    let req = SetNotifyLevelRequest {
        target_kind,
        target_id,
        level,
    };
    core.check(&app, api.set_notify_level(&token, &req).await)
}

#[tauri::command]
pub async fn clear_mute(
    app: AppHandle,
    core: State<'_, Core>,
    target_kind: MuteTarget,
    target_id: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.clear_mute(&token, target_kind, &target_id).await)
}

#[tauri::command]
pub async fn close_conversation(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.close_conversation(&token, channel_id).await)
}

// ---------- emoji + reactions ----------

/// The UI passes the file as a raw `Uint8Array` (a JSON number array of 2 MB is slow).
#[tauri::command]
pub async fn upload_emoji_media(
    app: AppHandle,
    core: State<'_, Core>,
    request: tauri::ipc::Request<'_>,
) -> Result<MediaInfo, ApiError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(ApiError::Rejected("expected the file's bytes".into()));
    };
    let (api, token) = core.current()?;
    core.check(&app, api.upload_emoji_media(&token, bytes.clone()).await)
}

// ---------- Profiles ----------

#[tauri::command]
pub async fn get_profile(
    app: AppHandle,
    core: State<'_, Core>,
    user_id: UserId,
) -> Result<Profile, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.profile(&token, user_id).await)
}

#[tauri::command]
pub async fn update_profile(
    app: AppHandle,
    core: State<'_, Core>,
    request: UpdateProfileRequest,
) -> Result<Profile, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.update_profile(&token, &request).await)
}

// ---------- Badges ----------

#[tauri::command]
pub async fn get_badge_catalogue(
    app: AppHandle,
    core: State<'_, Core>,
) -> Result<BadgeCatalogue, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.badge_catalogue(&token).await)
}

#[tauri::command]
pub async fn set_badge_showcase(
    app: AppHandle,
    core: State<'_, Core>,
    keys: Vec<String>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    let req = pulse_protocol::rest::SetShowcaseRequest { keys };
    core.check(&app, api.set_showcase(&token, &req).await)
}

#[tauri::command]
pub async fn mark_badges_seen(
    app: AppHandle,
    core: State<'_, Core>,
    badges: Vec<pulse_protocol::rest::SeenBadge>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    let req = pulse_protocol::rest::MarkBadgesSeenRequest { badges };
    core.check(&app, api.badges_seen(&token, &req).await)
}

#[tauri::command]
pub async fn report_muted_talk(app: AppHandle, core: State<'_, Core>) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.muted_talk(&token).await)
}

#[tauri::command]
pub async fn report_egg(
    app: AppHandle,
    core: State<'_, Core>,
    egg: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    let req = pulse_protocol::rest::EggRequest { egg };
    core.check(&app, api.badge_egg(&token, &req).await)
}

#[tauri::command]
pub async fn set_nickname(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    user_id: UserId,
    nickname: Option<String>,
) -> Result<Member, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_nickname(&token, server_id, user_id, nickname).await,
    )
}

#[tauri::command]
pub async fn set_private_nickname(
    app: AppHandle,
    core: State<'_, Core>,
    user_id: UserId,
    nickname: Option<String>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_private_nickname(&token, user_id, nickname).await,
    )
}

/// Your status (#45); `dnd_until` only with Dnd or Invisible (#153).
#[tauri::command]
pub async fn set_status(
    app: AppHandle,
    core: State<'_, Core>,
    status: pulse_protocol::rest::Status,
    dnd_until: Option<String>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_status(&token, status, dnd_until).await)
}

/// Your custom status (#152); `until` is when it clears (`None`: never).
#[tauri::command]
pub async fn set_custom_status(
    app: AppHandle,
    core: State<'_, Core>,
    text: String,
    emoji: Option<String>,
    until: Option<String>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_custom_status(&token, text, emoji, until).await,
    )
}

/// Clear your custom status (#152).
#[tauri::command]
pub async fn clear_custom_status(app: AppHandle, core: State<'_, Core>) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.clear_custom_status(&token).await)
}

/// Appear offline (`hidden`) to someone, or stop (#45).
#[tauri::command]
pub async fn set_appear_offline(
    app: AppHandle,
    core: State<'_, Core>,
    user_id: UserId,
    hidden: bool,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_appear_offline(&token, user_id, hidden).await)
}

/// Get a notification when someone goes live (`on`), or stop (#60).
#[tauri::command]
pub async fn set_live_notify(
    app: AppHandle,
    core: State<'_, Core>,
    user_id: UserId,
    on: bool,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_live_notify(&token, user_id, on).await)
}

/// Per-person Do Not Disturb (#310): on for someone (`request`), or off (`None`); your whole list back.
#[tauri::command]
pub async fn set_person_dnd(
    app: AppHandle,
    core: State<'_, Core>,
    user_id: UserId,
    request: Option<pulse_protocol::rest::PersonDndRequest>,
) -> Result<Vec<pulse_protocol::rest::PersonDnd>, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_person_dnd(&token, user_id, request.as_ref()).await,
    )
}

/// Hide what you're playing from someone (#436), or show it again; your whole list back.
#[tauri::command]
pub async fn set_activity_hidden(
    app: AppHandle,
    core: State<'_, Core>,
    user_id: UserId,
    on: bool,
) -> Result<Vec<UserId>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_activity_hidden(&token, user_id, on).await)
}

/// Block someone (#474) with how they show, or unblock them (`mode: None`). Your whole list back.
#[tauri::command]
pub async fn set_block(
    app: AppHandle,
    core: State<'_, Core>,
    user_id: UserId,
    mode: Option<pulse_protocol::rest::BlockMode>,
) -> Result<Vec<pulse_protocol::rest::Block>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_block(&token, user_id, mode).await)
}

/// Invite a DM or group to the game you're playing (#436).
#[tauri::command]
pub async fn send_game_invite(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.send_game_invite(&token, channel_id).await)
}

/// Where to join an invite's game (#436): only a member of its chat gets it; the page opens it with
/// [`join_steam_game`], with the same checks as any Join.
#[tauri::command]
pub async fn game_invite_join(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<pulse_protocol::rest::SteamJoin, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.game_invite_join(&token, message_id).await)
}

/// Your Steam link (#379).
#[tauri::command]
pub async fn steam_status(
    app: AppHandle,
    core: State<'_, Core>,
) -> Result<pulse_protocol::rest::SteamStatus, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.steam_status(&token).await)
}

/// "Link Steam account": Steam's sign-in page opens in the default browser; the server tells this session when it's
/// done (`SteamLinkChanged`).
#[tauri::command]
pub async fn link_steam(app: AppHandle, core: State<'_, Core>) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    let start = core.check(&app, api.steam_link_start(&token).await)?;
    let url = url::Url::parse(&start.url)
        .map_err(|_| ApiError::Rejected("the server's Steam link isn't a web address".into()))?;
    crate::links::open(&url);
    Ok(())
}

#[tauri::command]
pub async fn unlink_steam(
    app: AppHandle,
    core: State<'_, Core>,
) -> Result<pulse_protocol::rest::SteamStatus, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.steam_unlink(&token).await)
}

#[tauri::command]
pub async fn set_steam_share(
    app: AppHandle,
    core: State<'_, Core>,
    on: bool,
) -> Result<pulse_protocol::rest::SteamStatus, ApiError> {
    let (api, token) = core.current()?;
    let body = pulse_protocol::rest::SteamSettingsRequest {
        share_achievements: Some(on),
        ..Default::default()
    };
    core.check(&app, api.set_steam_settings(&token, &body).await)
}

/// "Join game" (#381): Steam opens on a friend's lobby or server. The URL is built here, only from parts that pass
/// [`pulse_protocol::rest::SteamJoin::url`]'s checks.
#[tauri::command]
pub fn join_steam_game(join: pulse_protocol::rest::SteamJoin) -> Result<(), String> {
    crate::links::open_steam_join(&join)
}

/// "Share Join" (#381).
#[tauri::command]
pub async fn set_steam_join(
    app: AppHandle,
    core: State<'_, Core>,
    on: bool,
) -> Result<pulse_protocol::rest::SteamStatus, ApiError> {
    let (api, token) = core.current()?;
    let body = pulse_protocol::rest::SteamSettingsRequest {
        share_join: Some(on),
        ..Default::default()
    };
    core.check(&app, api.set_steam_settings(&token, &body).await)
}

/// "Share Steam hours" (#383).
#[tauri::command]
pub async fn set_steam_hours(
    app: AppHandle,
    core: State<'_, Core>,
    on: bool,
) -> Result<pulse_protocol::rest::SteamStatus, ApiError> {
    let (api, token) = core.current()?;
    let body = pulse_protocol::rest::SteamSettingsRequest {
        share_hours: Some(on),
        ..Default::default()
    };
    core.check(&app, api.set_steam_settings(&token, &body).await)
}

/// One of your Deadlock switches (#390): `"matches"`, `"rank"` or `"squad"`.
#[tauri::command]
pub async fn set_deadlock_switch(
    app: AppHandle,
    core: State<'_, Core>,
    key: String,
    on: bool,
) -> Result<pulse_protocol::rest::SteamStatus, ApiError> {
    let (api, token) = core.current()?;
    let mut body = pulse_protocol::rest::SteamSettingsRequest::default();
    match key.as_str() {
        "matches" => body.deadlock_matches = Some(on),
        "rank" => body.deadlock_rank = Some(on),
        "squad" => body.deadlock_squad = Some(on),
        _ => return Err(ApiError::Rejected("unknown Deadlock setting".into())),
    }
    core.check(&app, api.set_steam_settings(&token, &body).await)
}

#[tauri::command]
pub async fn deadlock_channel(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<pulse_protocol::rest::DeadlockChannel, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.deadlock_channel(&token, server_id).await)
}

#[tauri::command]
pub async fn set_deadlock_channel(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    request: pulse_protocol::rest::SetDeadlockChannelRequest,
) -> Result<pulse_protocol::rest::DeadlockChannel, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_deadlock_channel(&token, server_id, &request).await,
    )
}

#[tauri::command]
pub async fn deadlock_ranks(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<pulse_protocol::rest::DeadlockRanks, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.deadlock_ranks(&token, server_id).await)
}

#[tauri::command]
pub async fn deadlock_profile(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    user_id: UserId,
) -> Result<pulse_protocol::rest::DeadlockProfile, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.deadlock_profile(&token, server_id, user_id).await)
}

/// A server's Steam hours board (#383).
#[tauri::command]
pub async fn steam_hours(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<pulse_protocol::rest::SteamHours, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.steam_hours(&token, server_id).await)
}

#[tauri::command]
pub async fn achievements_channel(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<pulse_protocol::rest::AchievementsChannel, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.achievements_channel(&token, server_id).await)
}

#[tauri::command]
pub async fn set_achievements_channel(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    channel_id: Option<ChannelId>,
) -> Result<pulse_protocol::rest::AchievementsChannel, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_achievements_channel(&token, server_id, channel_id)
            .await,
    )
}

/// Your sports follows and switch (#385).
#[tauri::command]
pub async fn sports_status(
    app: AppHandle,
    core: State<'_, Core>,
) -> Result<pulse_protocol::rest::SportsStatus, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.sports_status(&token).await)
}

#[tauri::command]
pub async fn set_sports_pings(
    app: AppHandle,
    core: State<'_, Core>,
    on: bool,
) -> Result<pulse_protocol::rest::SportsStatus, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_sports_pings(&token, on).await)
}

#[tauri::command]
pub async fn follow_team(
    app: AppHandle,
    core: State<'_, Core>,
    league: pulse_protocol::rest::SportsLeague,
    team_id: u32,
) -> Result<pulse_protocol::rest::SportsStatus, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.follow_team(&token, league, team_id).await)
}

#[tauri::command]
pub async fn unfollow_team(
    app: AppHandle,
    core: State<'_, Core>,
    league: pulse_protocol::rest::SportsLeague,
    team_id: u32,
) -> Result<pulse_protocol::rest::SportsStatus, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.unfollow_team(&token, league, team_id).await)
}

#[tauri::command]
pub async fn sports_teams(
    app: AppHandle,
    core: State<'_, Core>,
    league: pulse_protocol::rest::SportsLeague,
) -> Result<pulse_protocol::rest::SportsTeams, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.sports_teams(&token, league).await)
}

#[tauri::command]
pub async fn sports_channel(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<pulse_protocol::rest::SportsChannel, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.sports_channel(&token, server_id).await)
}

/// A server's F1 status (#386).
#[tauri::command]
pub async fn f1_status(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<pulse_protocol::rest::F1Status, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.f1_status(&token, server_id).await)
}

/// Pick a server's F1 channel (its owner only), or none.
#[tauri::command]
pub async fn set_f1_channel(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    channel_id: Option<ChannelId>,
    picks_close: Option<pulse_protocol::rest::F1PicksClose>,
) -> Result<pulse_protocol::rest::F1Status, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_f1_channel(&token, server_id, channel_id, picks_close)
            .await,
    )
}

/// Your podium prediction on an F1 weekend card (none takes it back).
#[tauri::command]
pub async fn f1_predict(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    picks: Option<Vec<String>>,
) -> Result<Vec<pulse_protocol::rest::F1Prediction>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.f1_predict(&token, message_id, picks).await)
}

#[tauri::command]
pub async fn set_sports_channel(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    channel_id: Option<ChannelId>,
    leagues: Option<Vec<pulse_protocol::rest::SportsLeague>>,
) -> Result<pulse_protocol::rest::SportsChannel, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_sports_channel(&token, server_id, channel_id, leagues)
            .await,
    )
}

#[tauri::command]
pub async fn name_archive(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    user_id: UserId,
    cursor: Option<String>,
) -> Result<NameArchivePage, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.name_archive(&token, server_id, user_id, cursor).await,
    )
}

/// The `x-pulse-crop` header is `x,y,w,h` (ASCII digits only); absent means no crop.
fn parse_crop(header: Option<&str>) -> Result<Option<CropRect>, ApiError> {
    let Some(h) = header else { return Ok(None) };
    let bad = || ApiError::Rejected("bad crop".into());
    let n = h
        .split(',')
        .map(|p| {
            let p = p.trim();
            // `u32::from_str` takes a leading '+'; the header is digits and nothing else.
            if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
                return Err(bad());
            }
            p.parse::<u32>().map_err(|_| bad())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let [x, y, w, h] = n[..] else {
        return Err(bad());
    };
    Ok(Some(CropRect { x, y, w, h }))
}

/// The raw file is the body, as for `upload_emoji_media`; the crop rides in `x-pulse-crop`.
async fn upload_profile_media(
    app: AppHandle,
    core: State<'_, Core>,
    request: tauri::ipc::Request<'_>,
    kind: ProfileMediaKind,
) -> Result<MediaInfo, ApiError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(ApiError::Rejected("expected the file's bytes".into()));
    };
    let crop = parse_crop(
        request
            .headers()
            .get("x-pulse-crop")
            .map(|v| {
                v.to_str()
                    .map_err(|_| ApiError::Rejected("bad crop".into()))
            })
            .transpose()?,
    )?;
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.upload_profile_media(&token, kind, bytes.clone(), crop)
            .await,
    )
}

#[tauri::command]
pub async fn upload_avatar_media(
    app: AppHandle,
    core: State<'_, Core>,
    request: tauri::ipc::Request<'_>,
) -> Result<MediaInfo, ApiError> {
    upload_profile_media(app, core, request, ProfileMediaKind::Avatar).await
}

#[tauri::command]
pub async fn upload_banner_media(
    app: AppHandle,
    core: State<'_, Core>,
    request: tauri::ipc::Request<'_>,
) -> Result<MediaInfo, ApiError> {
    upload_profile_media(app, core, request, ProfileMediaKind::Banner).await
}

#[tauri::command]
pub async fn create_emoji(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    name: String,
    media_hash: String,
) -> Result<CustomEmoji, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.create_emoji(&token, server_id, &name, &media_hash)
            .await,
    )
}

#[tauri::command]
pub async fn rename_emoji(
    app: AppHandle,
    core: State<'_, Core>,
    id: String,
    name: String,
) -> Result<CustomEmoji, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.rename_emoji(&token, &id, &name).await)
}

#[tauri::command]
pub async fn delete_emoji(
    app: AppHandle,
    core: State<'_, Core>,
    id: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.delete_emoji(&token, &id).await)
}

/// `emoji`: a Unicode emoji or `custom:<id>`.
#[tauri::command]
pub async fn add_reaction(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    emoji: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.add_reaction(&token, message_id, &emoji).await)
}

#[tauri::command]
pub async fn remove_reaction(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    emoji: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.remove_reaction(&token, message_id, &emoji).await)
}

#[tauri::command]
pub async fn list_reactors(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    emoji: String,
) -> Result<Vec<UserId>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.reactors(&token, message_id, &emoji).await)
}

// ---------- Quotes ----------

/// The raw file is the request body, as for `upload_emoji_media`.
#[tauri::command]
pub async fn upload_quote_media(
    app: AppHandle,
    core: State<'_, Core>,
    request: tauri::ipc::Request<'_>,
) -> Result<MediaInfo, ApiError> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(ApiError::Rejected("expected the file's bytes".into()));
    };
    let (api, token) = core.current()?;
    core.check(&app, api.upload_quote_media(&token, bytes.clone()).await)
}

/// The bytes of the image among files dropped on a quote line (Tauri gives the page only their
/// paths), for `upload_quote_media`: the first image by name, at most the size limit. None of them
/// an image says so in the server's words. Only dropped files are read (#574).
#[tauri::command]
pub async fn read_quote_image(
    core: State<'_, Core>,
    paths: Vec<String>,
) -> Result<tauri::ipc::Response, ApiError> {
    let paths: Vec<std::path::PathBuf> = paths
        .into_iter()
        .map(std::path::PathBuf::from)
        .filter(|p| core.chosen.has(p))
        .collect();
    let bytes = tokio::task::spawn_blocking(move || {
        let path = crate::media::first_image(&paths)
            .ok_or_else(|| ApiError::Rejected(crate::media::NOT_AN_IMAGE.into()))?;
        crate::media::read_quote_image(path)
    })
    .await
    .map_err(|_| ApiError::Rejected(crate::media::UNREADABLE_IMAGE.into()))??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// A reply in a quote's thread: queued in the outbox like `send_message` (retry, failed state),
/// carrying the quote it answers (and an inline reply-to inside that thread, if any). Confirmation
/// arrives as a `pulse://outbox` event whose message has `thread_root_id` set.
#[tauri::command]
pub async fn send_reply(
    core: State<'_, Core>,
    channel_id: ChannelId,
    root_id: MessageId,
    content: String,
    reply_to_id: Option<MessageId>,
    nonce: String,
    gif: Option<Gif>,
) -> Result<(), ApiError> {
    core.outbox
        .enqueue_gif(nonce, channel_id, content, reply_to_id, Some(root_id), gif);
    if let Ok((api, token)) = core.current() {
        core.outbox.flush(&api, &token, false).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn list_messages_around(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    message_id: MessageId,
) -> Result<Option<Vec<Message>>, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.messages_around(&token, channel_id, message_id).await,
    )
}

#[tauri::command]
pub async fn list_messages_after(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    message_id: MessageId,
) -> Result<Vec<Message>, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.messages_after(&token, channel_id, message_id).await,
    )
}

#[tauri::command]
pub async fn post_quote(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    body: PostQuoteRequest,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.post_quote(&token, channel_id, &body).await)
}

#[tauri::command]
pub async fn edit_quote(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    body: EditQuoteRequest,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.edit_quote(&token, message_id, &body).await)
}

// ---------- Clips ----------

#[tauri::command]
pub async fn add_game(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    name: String,
) -> Result<Game, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.add_game(&token, server_id, &name).await)
}

#[tauri::command]
pub async fn edit_clip(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    body: EditClipRequest,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.edit_clip(&token, message_id, &body).await)
}

#[tauri::command]
pub async fn clip_url(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<ClipUrl, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.clip_url(&token, message_id).await)
}

/// `download://progress` (#205): how far the download with `key` is.
#[derive(serde::Serialize, Clone)]
struct DownloadProgress<'a> {
    key: &'a str,
    received: u64,
    total: Option<u64>,
}

/// Save `req` to `dest` as the download `run`, telling the UI how far it is (`download://progress`,
/// at most ten a second). `Ok(false)` when it was cancelled: the partial file is gone and nothing
/// is wrong.
pub(crate) async fn save_reporting(
    app: &AppHandle,
    run: &crate::clips::download::Running,
    req: reqwest::RequestBuilder,
    dest: &std::path::Path,
) -> Result<bool, crate::clips::download::DownloadError> {
    use crate::clips::download::{self, DownloadError};
    let emitter = app.clone();
    let key = run.key().to_owned();
    let on_progress = move |p: download::Progress| {
        let _ = emitter.emit(
            "download://progress",
            DownloadProgress {
                key: &key,
                received: p.received,
                total: p.total,
            },
        );
    };
    match download::save_watched(req, dest, on_progress, run.flag()).await {
        Ok(()) => {
            // every save from the network (clip, image, plan, attachment) is marked as downloaded
            crate::saved_files::mark_downloaded(dest).await;
            Ok(true)
        }
        Err(DownloadError::Cancelled) => Ok(false),
        Err(e) => Err(e),
    }
}

/// What a save command answers (#333): the path it saved to, now one "Show in folder" may reveal;
/// `None` when it was cancelled.
pub(crate) fn saved_to(core: &Core, dest: std::path::PathBuf, saved: bool) -> Option<String> {
    if !saved {
        return None;
    }
    let shown = dest.to_string_lossy().into_owned();
    core.downloads.saved(dest);
    Some(shown)
}

/// "Show in folder" (#333): the system file manager opens the file's folder with it selected
/// (Explorer on Windows, the FileManager1 D-Bus service or the desktop portal on Linux). Only a
/// path a download saved this session is shown.
#[tauri::command]
pub async fn reveal_path(core: State<'_, Core>, path: String) -> Result<(), String> {
    let path = std::path::PathBuf::from(path);
    if !core.downloads.was_saved(&path) {
        return Err("Pulse can only show files it saved.".into());
    }
    tauri::async_runtime::spawn_blocking(move || tauri_plugin_opener::reveal_item_in_dir(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| {
            tracing::warn!("show in folder: {e}");
            "Couldn't open that folder. The file may have moved.".to_owned()
        })
}

/// Stop a download started by `save_clip`, `save_image` or `save_attachment` (#205): the read
/// stops and the partial file is deleted; that command then returns `null`.
#[tauri::command]
pub fn cancel_download(core: State<'_, Core>, key: String) {
    core.downloads.cancel(&key);
}

/// Download a clip (#204): the system Save dialog, suggesting the caption as the file name, then the
/// original file streamed to the chosen path, its progress as `download://progress` events keyed
/// `clip:<message id>` (#205). The saved path (#333); `None` when the dialog or the download is
/// cancelled, or one of this clip is already running.
#[tauri::command]
pub async fn save_clip(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    caption: String,
) -> Result<Option<String>, String> {
    use crate::clips::download;
    let Some(run) = core.downloads.begin(format!("clip:{message_id}")) else {
        return Ok(None);
    };
    let (api, token) = core.current().map_err(|e| e.to_string())?;
    let link = async || {
        core.check(&app, api.clip_url(&token, message_id).await)
            .map_err(|e| e.to_string())
    };
    // asked first: its file's extension, and a clip that is gone says so before any dialog
    let first = link().await?;
    let ext = download::extension_of(&first.url);
    let name = format!("{}.{ext}", download::suggested_stem(&caption));
    let Some(dest) = ask_save_path(&app, name, "Video", &ext).await else {
        return Ok(None);
    };
    let http = crate::clips::upload::client();
    let saved = match save_reporting(&app, &run, http.get(&first.url), &dest).await {
        // the link lasts an hour; a dialog left open longer gets a fresh one
        Err(download::DownloadError::Rejected(403)) => {
            let fresh = link().await?;
            save_reporting(&app, &run, http.get(&fresh.url), &dest).await
        }
        other => other,
    }
    .map_err(|e| e.to_string())?;
    Ok(saved_to(&core, dest, saved))
}

/// Save image (#206): a quoted image's stored file (the original, not its still frame) to the
/// path the system Save dialog picks, named after its caption; progress keyed `image:<hash>`
/// (#205). The saved path (#333); `None` when the dialog or the download is cancelled. Stored
/// images are WebP.
#[tauri::command]
pub async fn save_image(
    app: AppHandle,
    core: State<'_, Core>,
    hash: String,
    caption: String,
) -> Result<Option<String>, String> {
    use crate::clips::download;
    let Some(run) = core.downloads.begin(format!("image:{hash}")) else {
        return Ok(None);
    };
    let (api, token) = core.current().map_err(|e| e.to_string())?;
    // a bad hash says so before any dialog
    let req = api
        .media_request(&token, &hash)
        .map_err(|e| e.to_string())?;
    let name = format!("{}.webp", download::stem_or(&caption, download::IMAGE_NAME));
    let Some(dest) = ask_save_path(&app, name, "Image", "webp").await else {
        return Ok(None);
    };
    let saved = match save_reporting(&app, &run, req, &dest).await {
        // the server refused our token: the session is dead, same as any other 401
        Err(download::DownloadError::Rejected(401)) => core
            .check::<bool>(&app, Err(ApiError::Unauthorized))
            .map_err(|e| e.to_string()),
        other => other.map_err(|e| e.to_string()),
    }?;
    Ok(saved_to(&core, dest, saved))
}

/// Add to calendar (#387): a plan's calendar file (`.ics`, made by the server) to the path the system Save dialog
/// picks, named after its title; progress keyed `plan:<message id>` (#205). The saved path (#333); `None` when the
/// dialog or the download is cancelled.
#[tauri::command]
pub async fn save_plan_ics(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    title: String,
) -> Result<Option<String>, String> {
    use crate::clips::download;
    let Some(run) = core.downloads.begin(format!("plan:{message_id}")) else {
        return Ok(None);
    };
    let (api, token) = core.current().map_err(|e| e.to_string())?;
    let req = api
        .plan_ics_request(&token, message_id)
        .map_err(|e| e.to_string())?;
    let name = format!("{}.ics", download::stem_or(&title, "plan"));
    let Some(dest) = ask_save_path(&app, name, "Calendar", "ics").await else {
        return Ok(None);
    };
    let saved = match save_reporting(&app, &run, req, &dest).await {
        Err(download::DownloadError::Rejected(401)) => core
            .check::<bool>(&app, Err(ApiError::Unauthorized))
            .map_err(|e| e.to_string()),
        other => other.map_err(|e| e.to_string()),
    }?;
    Ok(saved_to(&core, dest, saved))
}

/// The system Save dialog over the main window, suggesting `name` and filtered to `ext`; `None`
/// when it is cancelled.
async fn ask_save_path(
    app: &AppHandle,
    name: String,
    filter: &str,
    ext: &str,
) -> Option<std::path::PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_file_name(name)
        .add_filter(filter, &[ext]);
    if let Some(win) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&win);
    }
    dialog.save_file(move |f| {
        let _ = tx.send(f);
    });
    rx.await.ok().flatten().and_then(|f| f.into_path().ok())
}

/// The clip player's full screen: the window is frameless, so the page's element fullscreen alone
/// only fills the window. The UI calls this on every `fullscreenchange`. Returns whether the window
/// was fullscreen before, so the UI can put it back as it found it.
#[tauri::command]
pub fn set_fullscreen(app: AppHandle, on: bool) -> Result<bool, String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "no main window".to_owned())?;
    let was = win.is_fullscreen().map_err(|e| e.to_string())?;
    win.set_fullscreen(on).map_err(|e| e.to_string())?;
    Ok(was)
}

#[tauri::command]
pub async fn list_clips(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    before: Option<MessageId>,
    game: Option<GameId>,
    author: Option<UserId>,
) -> Result<Vec<Message>, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.list_clips(&token, channel_id, before, game, author)
            .await,
    )
}

#[tauri::command]
pub async fn clip_facets(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    game: Option<GameId>,
    author: Option<UserId>,
) -> Result<ClipFacets, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.clip_facets(&token, channel_id, game, author).await,
    )
}

#[tauri::command]
pub async fn set_clip_view(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    view: ClipView,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_clip_view(&token, channel_id, view).await)
}

#[tauri::command]
pub async fn clip_storage(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<ClipStorage, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.clip_storage(&token, server_id).await)
}

/// Whether this install can send clips (ffmpeg found), and the reason shown when it can't.
#[tauri::command]
pub async fn clip_support(app: AppHandle) -> crate::clips::ffmpeg::ClipSupport {
    use crate::clips::ffmpeg;
    let resource_dir = app.path().resource_dir().ok();
    let found = ffmpeg::locate(
        resource_dir.as_deref(),
        ffmpeg::dev_override().as_deref(),
        ffmpeg::Os::current(),
    );
    ffmpeg::clip_support(found.as_ref(), ffmpeg::Os::current())
}

/// ffmpeg and ffprobe, or why clips can't be edited here.
fn ffmpeg_paths(app: &AppHandle) -> Result<crate::clips::ffmpeg::FfmpegPaths, String> {
    use crate::clips::ffmpeg;
    let resource_dir = app.path().resource_dir().ok();
    let os = ffmpeg::Os::current();
    let found = ffmpeg::locate(
        resource_dir.as_deref(),
        ffmpeg::dev_override().as_deref(),
        os,
    );
    found.ok_or_else(|| {
        ffmpeg::clip_support(None, os)
            .reason
            .unwrap_or_else(|| ffmpeg::MISSING.to_owned())
    })
}

/// Let the webview load this one file through the asset protocol.
fn allow_asset(app: &AppHandle, path: &std::path::Path) -> Result<(), String> {
    app.asset_protocol_scope()
        .allow_file(path)
        .map_err(|e| e.to_string())
}

/// Look at a video file and open it as an editor source (allowing the file on the asset scope).
/// Only a file the user picked, dropped or was offered by Clip drop (#574).
#[tauri::command]
pub async fn open_clip(
    app: AppHandle,
    core: State<'_, Core>,
    path: String,
) -> Result<crate::clips::editor::ClipSource, String> {
    use crate::clips::{editor, preview};
    let path = std::path::PathBuf::from(path);
    core.chosen.check(&path)?;
    editor::validate_source_path(&path)?;
    let tools = ffmpeg_paths(&app)?;
    let scope = core
        .clips_scope()
        .ok_or_else(|| SIGN_IN_FOR_CLIPS.to_owned())?;
    let probe = editor::probe_file(&tools.ffprobe, &path).await?;
    let plan = preview::plan(&probe, &editor::extension(&path));
    let id = editor::new_id();
    let source = editor::describe(&id, &path, &probe, plan);
    allow_asset(&app, &path)?;
    core.clip_sources.insert(
        id.clone(),
        editor::Entry {
            dir: scope.join("sources").join(&id),
            path,
            probe,
            plan,
            preview: None,
            filmstrip: None,
        },
    );
    Ok(source)
}

/// The system file dialog, filtered to videos. `None` when cancelled.
#[tauri::command]
pub async fn pick_clip_file(app: AppHandle) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .file()
        .add_filter("Videos", &["mp4", "mov", "mkv", "webm", "m4v"]);
    if let Some(win) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&win);
    }
    dialog.pick_file(move |f| {
        let _ = tx.send(f);
    });
    let picked = rx.await.ok().flatten()?.into_path().ok()?;
    let picked = picked.to_string_lossy().into_owned();
    app.state::<Core>().chosen.allow([&picked]);
    Some(picked)
}

/// The file the editor plays: the source itself (Direct), or a remuxed or re-encoded copy made now
/// (`clip://preview` events `{ source, percent }` while it runs). Its path is on the asset scope.
#[tauri::command]
pub async fn prepare_preview(
    app: AppHandle,
    core: State<'_, Core>,
    source: String,
) -> Result<String, String> {
    use crate::clips::{editor, preview::PreviewPlan};
    // One job per source: a second request waits, then finds the first one's file.
    let work = core
        .clip_sources
        .lock_for(&source)
        .ok_or_else(|| editor::NO_PREVIEW.to_owned())?;
    let _one_at_a_time = work.lock().await;
    if !core.clip_sources.is_current(&source, &work) {
        return Err(editor::NO_PREVIEW.to_owned());
    }
    let entry = core
        .clip_sources
        .get(&source)
        .ok_or_else(|| editor::NO_PREVIEW.to_owned())?;
    if entry.plan == PreviewPlan::Direct {
        return Ok(entry.path.to_string_lossy().into_owned());
    }
    if let Some(done) = entry.preview.as_ref().filter(|p| p.is_file()) {
        return Ok(done.to_string_lossy().into_owned());
    }
    let tools = ffmpeg_paths(&app)?;
    let id = source.clone();
    let out = editor::make_preview(&tools, &entry, work.closed(), |percent| {
        let _ = app.emit(
            "clip://preview",
            serde_json::json!({ "source": id, "percent": percent }),
        );
    })
    .await;
    // closed or signed out while (or just as) ffmpeg ran: nothing owns these files now, and
    // ffmpeg has let go of them (a parked source still owns its folder)
    match core.clip_sources.after_run(&source) {
        editor::AfterRun::Open => {}
        editor::AfterRun::Parked => return Err(editor::NO_PREVIEW.to_owned()),
        editor::AfterRun::Closed => {
            editor::remove_dir_later(entry.dir);
            return Err(editor::NO_PREVIEW.to_owned());
        }
    }
    let out = out?;
    allow_asset(&app, &out)?;
    core.clip_sources
        .update(&source, |e| e.preview = Some(out.clone()));
    Ok(out.to_string_lossy().into_owned())
}

/// The scrubber's sprite: 24 keyframe tiles in one JPEG, on the asset scope.
#[tauri::command]
pub async fn clip_filmstrip(
    app: AppHandle,
    core: State<'_, Core>,
    source: String,
) -> Result<crate::clips::editor::Filmstrip, String> {
    use crate::clips::{editor, preview::FILMSTRIP_TILES};
    let work = core
        .clip_sources
        .lock_for(&source)
        .ok_or_else(|| editor::NO_FILMSTRIP.to_owned())?;
    let _one_at_a_time = work.lock().await;
    if !core.clip_sources.is_current(&source, &work) {
        return Err(editor::NO_FILMSTRIP.to_owned());
    }
    let entry = core
        .clip_sources
        .get(&source)
        .ok_or_else(|| editor::NO_FILMSTRIP.to_owned())?;
    let path = match entry.filmstrip.clone().filter(|p| p.is_file()) {
        Some(done) => done,
        None => {
            let tools = ffmpeg_paths(&app)?;
            let out = editor::make_filmstrip(&tools.ffmpeg, &entry, work.closed()).await;
            // closed while (or just as) ffmpeg ran: nothing owns these files now (a parked
            // source still owns its folder)
            match core.clip_sources.after_run(&source) {
                editor::AfterRun::Open => {}
                editor::AfterRun::Parked => return Err(editor::NO_FILMSTRIP.to_owned()),
                editor::AfterRun::Closed => {
                    editor::remove_dir_later(entry.dir);
                    return Err(editor::NO_FILMSTRIP.to_owned());
                }
            }
            let out = out?;
            allow_asset(&app, &out)?;
            core.clip_sources
                .update(&source, |e| e.filmstrip = Some(out.clone()));
            out
        }
    };
    Ok(editor::Filmstrip {
        path: path.to_string_lossy().into_owned(),
        tiles: FILMSTRIP_TILES,
    })
}

/// Linux: an `http://127.0.0.1` address the webview's `<video>` can play `path` from, if it is
/// open editor source `source`'s file or preview and the webview may load it (it is on the asset
/// scope). WebKitGTK won't play video over `asset://`; see `video`. `None` elsewhere (the UI uses
/// the asset protocol), for any other path, or once the source has closed.
#[tauri::command]
pub async fn video_url(
    core: State<'_, Core>,
    source: String,
    path: String,
) -> Result<Option<String>, String> {
    #[cfg(target_os = "linux")]
    let url = core.video_url(&source, std::path::Path::new(&path)).await;
    #[cfg(not(target_os = "linux"))]
    let url = {
        let _ = (&core, &source, &path);
        None
    };
    Ok(url)
}

/// The editor is done with this source: its preview and filmstrip files are deleted.
#[tauri::command]
pub fn close_clip_source(core: State<'_, Core>, source: String) {
    core.close_clip_source(&source);
}

/// What the editor's Trim & send asks for (`spans` are in source milliseconds).
#[derive(serde::Deserialize)]
pub struct SendClip {
    source: String,
    channel_id: ChannelId,
    spans: Vec<crate::clips::encode::Span>,
    preset: crate::clips::encode::Preset,
    caption: String,
    game_id: Option<GameId>,
}

/// Start sending a clip of an open editor source (its path is copied, so closing the editor is fine).
/// Progress arrives as `clip://job` events (the whole job).
#[tauri::command]
pub async fn send_clip(
    core: State<'_, Core>,
    request: SendClip,
) -> Result<crate::clips::jobs::ClipJob, String> {
    let source = core
        .clip_sources
        .get(&request.source)
        .ok_or_else(|| crate::clips::editor::UNREADABLE.to_owned())?;
    let jobs = core.clip_jobs().await?;
    jobs.send(crate::clips::jobs::NewJob {
        source_path: source.path,
        probe: source.probe,
        channel_id: request.channel_id,
        spans: request.spans,
        preset: request.preset,
        caption: request.caption,
        game_id: request.game_id,
    })
}

#[tauri::command]
pub async fn retry_clip(
    core: State<'_, Core>,
    id: String,
) -> Result<crate::clips::jobs::ClipJob, String> {
    core.clip_jobs().await?.retry(&id)
}

#[tauri::command]
pub async fn cancel_clip(core: State<'_, Core>, id: String) -> Result<(), String> {
    core.cancel_clip_job(&id, CLIP_JOBS_WAIT).await
}

/// The clips being sent (after a restart, the ones left over, failed). Waits for them to load.
#[tauri::command]
pub async fn clip_jobs(core: State<'_, Core>) -> Result<Vec<crate::clips::jobs::ClipJob>, String> {
    Ok(core.clip_jobs().await.map(|j| j.list()).unwrap_or_default())
}

#[tauri::command]
pub async fn list_replies(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    before: Option<MessageId>,
) -> Result<Vec<Message>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.replies(&token, message_id, before).await)
}

#[tauri::command]
pub async fn mark_replies_seen(
    app: AppHandle,
    core: State<'_, Core>,
    root_id: MessageId,
    message_id: MessageId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.mark_replies_seen(&token, root_id, message_id).await,
    )
}

#[tauri::command]
pub async fn give_award(
    app: AppHandle,
    core: State<'_, Core>,
    line_id: LineId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.give_award(&token, line_id).await)
}

#[tauri::command]
pub async fn take_award(
    app: AppHandle,
    core: State<'_, Core>,
    line_id: LineId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.take_award(&token, line_id).await)
}

#[tauri::command]
pub async fn link_speaker(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    body: LinkSpeakerRequest,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.link_speaker(&token, server_id, &body).await)
}

#[tauri::command]
pub async fn unlink_speaker(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    name_key: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.unlink_speaker(&token, server_id, &name_key).await)
}

#[tauri::command]
pub async fn leaderboard(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    period: Option<LeaderboardPeriod>,
    today: Option<String>,
) -> Result<Leaderboard, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.leaderboard(&token, server_id, period, today.as_deref())
            .await,
    )
}

#[tauri::command]
pub async fn search_quotes(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    q: String,
) -> Result<Vec<Message>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.search_quotes(&token, server_id, &q).await)
}

/// Where [`search_messages`] looks: with `everywhere` (#331), everything you can read less the
/// server and/or conversation named; without it, the server named, else the conversation.
fn search_scope(
    everywhere: Option<bool>,
    server_id: Option<ServerId>,
    channel_id: Option<ChannelId>,
) -> Result<SearchScope, ApiError> {
    if everywhere == Some(true) {
        return Ok(SearchScope::Everywhere {
            except_server: server_id,
            except_channel: channel_id,
        });
    }
    match (server_id, channel_id) {
        (Some(s), _) => Ok(SearchScope::Server(s)),
        (None, Some(c)) => Ok(SearchScope::Conversation(c)),
        (None, None) => Err(ApiError::Rejected(
            "search a server or a conversation".into(),
        )),
    }
}

/// Message search: a server's (`server_id`) or one DM or group's (`channel_id`); or, with
/// `everywhere`, every channel you can read except those (#331).
#[tauri::command]
pub async fn search_messages(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: Option<ServerId>,
    channel_id: Option<ChannelId>,
    everywhere: Option<bool>,
    query: SearchRequest,
) -> Result<SearchResults, ApiError> {
    let scope = search_scope(everywhere, server_id, channel_id)?;
    let (api, token) = core.current()?;
    core.check(&app, api.search(&token, scope, &query).await)
}

#[tauri::command]
pub async fn start_qoty(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    body: StartQotyRequest,
) -> Result<QotyEvent, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.start_qoty(&token, server_id, &body).await)
}

#[tauri::command]
pub async fn vote_qoty(
    app: AppHandle,
    core: State<'_, Core>,
    event_id: QotyEventId,
    message_id: MessageId,
) -> Result<QotyEvent, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.vote_qoty(&token, event_id, message_id).await)
}

#[tauri::command]
pub async fn unvote_qoty(
    app: AppHandle,
    core: State<'_, Core>,
    event_id: QotyEventId,
) -> Result<QotyEvent, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.unvote_qoty(&token, event_id).await)
}

#[tauri::command]
pub async fn add_qoty_option(
    app: AppHandle,
    core: State<'_, Core>,
    event_id: QotyEventId,
    message_id: MessageId,
) -> Result<QotyEvent, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.add_qoty_option(&token, event_id, message_id).await,
    )
}

#[tauri::command]
pub async fn end_qoty(
    app: AppHandle,
    core: State<'_, Core>,
    event_id: QotyEventId,
) -> Result<QotyEvent, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.end_qoty(&token, event_id).await)
}

#[tauri::command]
pub async fn reopen_qoty(
    app: AppHandle,
    core: State<'_, Core>,
    event_id: QotyEventId,
    minutes: Option<u32>,
) -> Result<QotyEvent, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.reopen_qoty(&token, event_id, minutes).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// #331: `everywhere` turns the ids into what to leave out; without it they pick the scope.
    #[test]
    fn search_scope_from_the_page() {
        let s = ServerId::new();
        let c = ChannelId::new();
        assert_eq!(
            search_scope(None, Some(s), Some(c)).unwrap(),
            SearchScope::Server(s)
        );
        assert_eq!(
            search_scope(Some(false), None, Some(c)).unwrap(),
            SearchScope::Conversation(c)
        );
        assert!(search_scope(None, None, None).is_err());
        assert_eq!(
            search_scope(Some(true), None, None).unwrap(),
            SearchScope::Everywhere {
                except_server: None,
                except_channel: None
            }
        );
        assert_eq!(
            search_scope(Some(true), Some(s), Some(c)).unwrap(),
            SearchScope::Everywhere {
                except_server: Some(s),
                except_channel: Some(c)
            }
        );
    }

    /// #72: the page's own actions, by the keys lib/keybinds.ts uses.
    #[test]
    fn keybind_actions_are_what_the_ui_listens_for() {
        use crate::ipc::Command;
        assert_eq!(KEYBIND_ACTION_EVENT, "pulse://keybind-action");
        assert_eq!(
            serde_json::to_string(&KeybindAction::of(Command::LeaveCall)).unwrap(),
            r#""leave_call""#
        );
        assert_eq!(
            serde_json::to_string(&KeybindAction::of(Command::GoLive)).unwrap(),
            r#""go_live""#
        );
    }

    /// #319: what the page listens for (Shell's switcher), and in its casing.
    #[test]
    fn quick_switch_is_what_the_ui_listens_for() {
        assert_eq!(QUICK_SWITCH_EVENT, "pulse://quick-switch");
        assert_eq!(
            serde_json::to_string(&QuickSwitch { was_focused: true }).unwrap(),
            r#"{"wasFocused":true}"#
        );
    }

    #[test]
    fn only_the_newest_generation_is_current() {
        let g = Generation::default();
        let first = g.next();
        assert!(g.is_current(first));
        let second = g.next();
        assert!(!g.is_current(first), "superseded");
        assert!(g.is_current(second));
    }

    #[test]
    fn crop_header_parses() {
        assert_eq!(
            parse_crop(Some("1,2,3,4")).unwrap(),
            Some(CropRect {
                x: 1,
                y: 2,
                w: 3,
                h: 4
            })
        );
        assert_eq!(parse_crop(None).unwrap(), None);
        assert!(
            matches!(parse_crop(Some("1,2,x,4")), Err(ApiError::Rejected(m)) if m == "bad crop")
        );
        assert!(parse_crop(Some("1,2,3")).is_err());
        assert!(parse_crop(Some("1,2,3,4,5")).is_err());
        for bad in ["+1,2,3,4", "1,-2,3,4", "1,2,3,", "1,2,3,٤", "1,2,0x3,4"] {
            assert!(parse_crop(Some(bad)).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_pending_login_is_replaced_by_the_next_and_cleared_on_demand() {
        let p = PendingMfa::default();
        assert!(
            p.get().is_none(),
            "login_mfa with nothing pending is expired"
        );
        p.set(Api::new("https://a.example.com"), "t1".into());
        p.set(Api::new("https://b.example.com"), "t2".into());
        let (api, ticket) = p.get().unwrap();
        assert_eq!(
            (api.base(), ticket.as_str()),
            ("https://b.example.com", "t2")
        );
        assert!(
            p.get().is_some(),
            "reading it does not spend it: a wrong code retries"
        );
        p.clear();
        assert!(p.get().is_none());
    }

    #[test]
    fn a_pending_login_is_only_taken_by_its_own_ticket() {
        let p = PendingMfa::default();
        assert!(!p.take_if("t1"), "nothing pending");
        p.set(Api::new("https://a.example.com"), "t1".into());
        p.set(Api::new("https://a.example.com"), "t2".into());
        // A second step that finishes after a newer login started must not clear the newer one.
        assert!(!p.take_if("t1"));
        assert_eq!(p.get().unwrap().1, "t2");
        assert!(p.take_if("t2"));
        assert!(p.get().is_none());
    }

    #[test]
    fn going_back_from_the_code_step_drops_the_ticket() {
        let root = tempfile::tempdir().unwrap();
        let (core, _) = signed_in(root.path(), "https://pulse.example.com", None);
        core.mfa
            .set(Api::new("https://pulse.example.com"), "t1".into());
        core.cancel_login();
        assert!(core.mfa.get().is_none());
    }

    #[test]
    fn a_new_login_drops_the_old_ticket_even_with_a_bad_server_url() {
        let root = tempfile::tempdir().unwrap();
        let (core, _) = signed_in(root.path(), "https://pulse.example.com", None);
        core.mfa
            .set(Api::new("https://pulse.example.com"), "t1".into());
        assert!(core.start_login("not a url").is_err());
        assert!(core.mfa.get().is_none());
        core.mfa
            .set(Api::new("https://pulse.example.com"), "t1".into());
        let api = core.start_login("https://other.example.com").unwrap();
        assert_eq!(api.base(), "https://other.example.com");
        assert!(core.mfa.get().is_none());
    }

    #[test]
    fn login_results_tell_the_ui_apart() {
        let j = |r: LoginResult| serde_json::to_string(&r).unwrap();
        assert_eq!(j(LoginResult::MfaRequired), r#"{"status":"mfa_required"}"#);
        assert_eq!(j(LoginResult::Expired), r#"{"status":"expired"}"#);
    }

    #[test]
    fn the_secret_is_shown_in_groups_of_four() {
        assert_eq!(group_secret("ABCDEFGHIJKL"), "ABCD EFGH IJKL");
        assert_eq!(group_secret("ABCDEFGHIJ"), "ABCD EFGH IJ");
        assert_eq!(group_secret(""), "");
    }

    #[test]
    fn restore_results_tell_the_ui_apart() {
        let j = |r: Restored| serde_json::to_string(&r).unwrap();
        assert_eq!(j(Restored::LoggedOut), r#"{"status":"logged_out"}"#);
        assert_eq!(j(Restored::Refused), r#"{"status":"refused"}"#);
        let u = User {
            id: UserId::new(),
            username: "alex".into(),
            display_name: "alex".into(),
            avatar_hash: None,
            avatar_still: None,
            style: Default::default(),
            typing_text: None,
            ring_style: None,
            ring_color: None,
        };
        assert!(j(Restored::Ready(u)).starts_with(r#"{"status":"ready","user":{"#));
    }
    use pulse_server::testing;

    /// R6: after every Ready the client declares its current mute/deafen, whatever they are.
    #[test]
    fn after_ready_declares_the_current_flags() {
        let mut c = Controls::default();
        c.toggle_deafen(); // deafen implies mute
        let frames = after_ready_frames(c);
        assert_eq!(frames.len(), 1);
        let json = serde_json::to_value(&frames[0]).unwrap();
        let want = serde_json::to_value(ClientFrame::VoiceState {
            flags: pulse_protocol::gateway::VoiceFlags {
                muted: true,
                deafened: true,
            },
        })
        .unwrap();
        assert_eq!(json, want);
    }

    /// Cancel while signed in but before the jobs loaded says so; signed out it is a no-op.
    #[tokio::test]
    async fn cancelling_a_clip_before_connecting_says_so() {
        let root = tempfile::tempdir().unwrap();
        let (core, _) = signed_in(
            root.path(),
            "https://pulse.example.com",
            Some(UserId::new()),
        );
        let wait = std::time::Duration::from_millis(50);
        assert_eq!(
            core.cancel_clip_job("0123456789abcdef", wait).await,
            Err(NOT_CONNECTED.to_owned())
        );
        core.forget();
        assert_eq!(core.cancel_clip_job("0123456789abcdef", wait).await, Ok(()));
    }

    /// Signing out deletes the account's clip jobs and their tickets even when they were never
    /// loaded (no Ready yet, or a paused session).
    #[tokio::test]
    async fn sign_out_deletes_clip_jobs_that_were_never_loaded() {
        use pulse_protocol::rest::{ChannelKind, ClipUploadRequest};
        let app = testing::spawn().await;
        let (me, token) = testing::register(&app, "alex").await;
        let server = testing::create_server(&app, &token, "Main").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let channel = api
            .create_channel(&token, server.id, ChannelKind::Clips, "clips")
            .await
            .unwrap();
        let ticket = api
            .clip_upload(
                &token,
                channel.id,
                &ClipUploadRequest {
                    size: 10,
                    duration_ms: 1000,
                },
            )
            .await
            .unwrap();

        let root = tempfile::tempdir().unwrap();
        let core = Core::new(
            Store::new(root.path().join("session"), Some("unit-test")),
            crate::outbox::Outbox::new(std::sync::Arc::new(|_: &str, _, _: Option<&Message>| {})),
            root.path().join("media"),
            Box::new(|| {}),
        )
        .with_clips(root.path().join("clips"), Box::new(|_| {}));
        core.begin(api.clone(), token.clone(), Some(me));
        let jobs =
            crate::media::scope_dir(&root.path().join("clips"), api.base(), &me).join("jobs");
        let job = jobs.join("0123456789abcdef");
        std::fs::create_dir_all(&job).unwrap();
        let saved = serde_json::json!({
            "source_path": "/v/a.mp4",
            "probe": { "duration_ms": 5000, "width": 1280, "height": 720, "fps": 60.0,
                       "video_codec": "h264", "audio": [], "format_name": "mp4",
                       "title": null, "size": 1 },
            "spans": [{ "start_ms": 0, "end_ms": 1000 }],
            "preset": "light", "caption": "", "game_id": null, "nonce": "n",
            "channel_id": channel.id, "stage": "failed", "upload_id": ticket.id,
            "uploaded": false, "thumb_hash": null, "encoder": null,
        });
        std::fs::write(job.join("job.json"), saved.to_string()).unwrap();
        std::fs::write(job.join("out.mp4"), b"x").unwrap();

        core.forget();
        for _ in 0..500 {
            if !jobs.exists() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(!jobs.exists(), "the jobs folder goes");
        assert!(
            api.cancel_clip_upload(&token, ticket.id).await.is_err(),
            "its ticket was deleted"
        );

        // a session paused at startup (its server didn't answer), then signed out
        std::fs::create_dir_all(&job).unwrap();
        std::fs::write(job.join("job.json"), saved.to_string()).unwrap();
        core.begin(api.clone(), token.clone(), Some(me));
        core.suspend();
        core.forget();
        for _ in 0..500 {
            if !jobs.exists() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(!jobs.exists(), "the jobs folder goes after a pause too");
    }

    fn no_hooks() -> crate::clips::jobs::Hooks {
        crate::clips::jobs::Hooks {
            emit: Box::new(|_| {}),
            allow_file: Box::new(|_| {}),
            forbid_file: Box::new(|_| {}),
        }
    }

    async fn load_jobs(dir: &std::path::Path, token: &str) -> ClipJobs {
        use crate::clips::{encode::FfmpegRunner, ffmpeg::FfmpegPaths};
        let paths = FfmpegPaths {
            ffmpeg: Default::default(),
            ffprobe: Default::default(),
        };
        ClipJobs::load(
            dir.to_path_buf(),
            FfmpegRunner(paths),
            Api::new("https://pulse.example.com"),
            token.to_owned(),
            no_hooks(),
        )
        .await
    }

    /// Jobs loaded for a session that signed out before they were installed stay out (the
    /// install is checked under the lock sign-out takes first); a live session's go in, once.
    #[tokio::test]
    async fn clip_jobs_of_a_signed_out_session_are_never_installed() {
        let root = tempfile::tempdir().unwrap();
        let me = UserId::new();
        let (core, _) = signed_in(root.path(), "https://pulse.example.com", Some(me));
        let dir = root.path().join("jobs");
        let loaded = load_jobs(&dir, "t1").await;
        core.forget(); // signed out between the load and the install
        assert!(core.install_clip_jobs("t1", loaded).is_none());
        assert!(core.clip_jobs.borrow().is_none());

        core.begin(Api::new("https://pulse.example.com"), "t2".into(), Some(me));
        let loaded = load_jobs(&dir, "t2").await;
        assert_eq!(core.install_clip_jobs("t2", loaded), Some(vec![]));
        let again = load_jobs(&dir, "t2").await;
        assert!(
            core.install_clip_jobs("t2", again).is_none(),
            "already loaded"
        );
        assert!(core.clip_jobs.borrow().is_some());
        // an older session's load never replaces the current one's
        assert!(
            core.install_clip_jobs("t1", load_jobs(&dir, "t1").await)
                .is_none()
        );
    }

    /// A pause (startup's server didn't answer) stops the session's installed jobs, and a load
    /// that lands afterwards stays out, as after a sign-out.
    #[tokio::test]
    async fn clip_jobs_of_a_paused_session_are_stopped_and_never_installed() {
        let root = tempfile::tempdir().unwrap();
        let (core, _) = signed_in(
            root.path(),
            "https://pulse.example.com",
            Some(UserId::new()),
        );
        let dir = root.path().join("jobs");
        assert!(
            core.install_clip_jobs("t1", load_jobs(&dir, "t1").await)
                .is_some()
        );
        let late = load_jobs(&dir, "t1").await;
        core.suspend();
        assert!(core.clip_jobs.borrow().is_none());
        assert!(core.install_clip_jobs("t1", late).is_none());
        assert!(core.clip_jobs.borrow().is_none());
    }

    /// Quitting stops clip work: the jobs go, every editor source closes, and it returns once
    /// the editor's work in flight has let go.
    #[tokio::test]
    async fn quitting_stops_clip_work() {
        let root = tempfile::tempdir().unwrap();
        let me = UserId::new();
        let (core, _) = signed_in(root.path(), "https://pulse.example.com", Some(me));
        assert!(
            core.install_clip_jobs("t1", load_jobs(&root.path().join("jobs"), "t1").await)
                .is_some()
        );
        core.clip_sources.insert(
            "a".into(),
            crate::clips::editor::Entry {
                path: "/v/a.mp4".into(),
                dir: root.path().join("sources/a"),
                probe: crate::clips::probe::Probe {
                    duration_ms: 1000,
                    width: 1,
                    height: 1,
                    fps: 1.0,
                    video_codec: "h264".into(),
                    audio: vec![],
                    format_name: String::new(),
                    title: None,
                    size: 1,
                },
                plan: crate::clips::preview::PreviewPlan::Encode,
                preview: None,
                filmstrip: None,
            },
        );
        // a preview in flight: it holds the source's lock until its source closes
        let work = core.clip_sources.lock_for("a").unwrap();
        let (held_tx, held_rx) = tokio::sync::oneshot::channel();
        let let_go = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let flag = let_go.clone();
        tokio::spawn(async move {
            let _one_at_a_time = work.lock().await;
            let _ = held_tx.send(());
            work.closed().await;
            tokio::time::sleep(std::time::Duration::from_millis(50)).await; // ffmpeg being dropped
            flag.store(true, Ordering::SeqCst);
        });
        held_rx.await.unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(2), core.stop_clips())
            .await
            .expect("quitting doesn't hang");
        assert!(
            let_go.load(Ordering::SeqCst),
            "returned only after the preview let go"
        );
        assert!(core.clip_jobs.borrow().is_none());
        assert!(core.clip_sources.lock_for("a").is_none() && core.clip_sources.get("a").is_none());
        assert!(
            core.clip_sources.ids().contains("a"),
            "parked: its folder isn't stale"
        );
    }

    /// #545: an update's install that fails after winding down gives the editor its open sources
    /// back. While wound down they take no new work (no ffmpeg may run while the installer
    /// replaces it); afterwards previews and the filmstrip work again without reopening.
    #[tokio::test]
    async fn failed_install_gives_the_editor_its_sources_back() {
        let root = tempfile::tempdir().unwrap();
        let (core, _) = signed_in(
            root.path(),
            "https://pulse.example.com",
            Some(UserId::new()),
        );
        let preview = root.path().join("sources/a/preview.mp4");
        core.clip_sources.insert(
            "a".into(),
            source_entry(
                root.path(),
                "a",
                std::path::Path::new("/v/a.mkv"),
                Some(&preview),
            ),
        );
        let before = core.clip_sources.lock_for("a").unwrap();
        core.stop_clips().await;
        assert!(
            core.clip_sources.lock_for("a").is_none(),
            "no new work while wound down"
        );
        assert!(core.clip_sources.get("a").is_none());

        // what `resume_clips` does first (the rest, loading the jobs, needs an app)
        assert!(core.clip_sources.unpark());
        let back = core.clip_sources.get("a").expect("the source is back");
        assert_eq!(back.preview.as_deref(), Some(preview.as_path()));
        let work = core.clip_sources.lock_for("a").unwrap();
        assert!(
            !Arc::ptr_eq(&before, &work),
            "fresh work, not the stopped one"
        );
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(50), work.closed())
                .await
                .is_err(),
            "its new work isn't closed"
        );
    }

    /// An editor source on `path`, with a preview at `preview`.
    fn source_entry(
        root: &std::path::Path,
        id: &str,
        path: &std::path::Path,
        preview: Option<&std::path::Path>,
    ) -> crate::clips::editor::Entry {
        crate::clips::editor::Entry {
            path: path.into(),
            dir: root.join("sources").join(id),
            probe: crate::clips::probe::Probe {
                duration_ms: 1000,
                width: 1,
                height: 1,
                fps: 1.0,
                video_codec: "h264".into(),
                audio: vec![],
                format_name: String::new(),
                title: None,
                size: 1,
            },
            plan: crate::clips::preview::PreviewPlan::Remux,
            preview: preview.map(Into::into),
            filmstrip: None,
        }
    }

    /// A Core whose webview may load anything (the video server's asset scope check).
    fn with_videos(core: Core) -> Core {
        core.with_videos(crate::video::Videos::new(Box::new(|_| true)))
    }

    /// A signed-in Core whose webview may load anything, and a 1-byte `a.mkv` in `root`.
    fn videos_core(root: &std::path::Path) -> (Core, std::path::PathBuf) {
        let (core, _) = signed_in(root, "https://pulse.example.com", Some(UserId::new()));
        let file = root.join("a.mkv");
        std::fs::write(&file, b"x").unwrap();
        (with_videos(core), file)
    }

    /// Closing an editor source ends the video addresses it was given (its file's and its
    /// preview's); another open source on the same file keeps its own.
    #[tokio::test]
    async fn closing_a_clip_source_ends_its_video_urls() {
        let root = tempfile::tempdir().unwrap();
        let (core, file) = videos_core(root.path());
        let preview = root.path().join("p.mp4");
        std::fs::write(&preview, b"x").unwrap();
        core.clip_sources.insert(
            "a".into(),
            source_entry(root.path(), "a", &file, Some(&preview)),
        );
        core.clip_sources
            .insert("b".into(), source_entry(root.path(), "b", &file, None));
        assert!(core.video_url("a", &file).await.is_some());
        assert!(core.video_url("a", &preview).await.is_some());
        assert!(core.video_url("b", &file).await.is_some());
        assert_eq!(core.videos.tokens("a"), 2);
        core.close_clip_source("a");
        assert_eq!(core.videos.tokens("a"), 0);
        assert_eq!(core.videos.tokens("b"), 1, "b still plays it");
        core.close_clip_source("b");
        assert_eq!(core.videos.tokens("b"), 0);
    }

    /// Only an open source's own file or preview gets an address: not another file, not an
    /// unknown source, and not a source that has closed (a late `video_url` after the editor shut).
    #[tokio::test]
    async fn only_an_open_sources_file_or_preview_gets_a_video_url() {
        let root = tempfile::tempdir().unwrap();
        let (core, file) = videos_core(root.path());
        let other = root.path().join("elsewhere.mp4");
        std::fs::write(&other, b"x").unwrap();
        core.clip_sources
            .insert("a".into(), source_entry(root.path(), "a", &file, None));
        assert_eq!(core.video_url("a", &other).await, None);
        assert_eq!(core.video_url("nope", &file).await, None);
        assert_eq!(
            core.video_url("a", &root.path().join("gone.mkv")).await,
            None
        );
        core.close_clip_source("a");
        assert_eq!(core.video_url("a", &file).await, None);
        assert_eq!(core.videos.tokens("a"), 0);
    }

    /// `./a.mkv`, `x/../a.mkv` and a symlink are the same file: one address, ended by one close.
    #[tokio::test]
    async fn aliases_of_a_file_share_its_video_url_and_end_with_it() {
        let root = tempfile::tempdir().unwrap();
        let (core, file) = videos_core(root.path());
        std::fs::create_dir(root.path().join("x")).unwrap();
        #[allow(unused_mut)]
        let mut aliases = vec![
            root.path().join(".").join("a.mkv"),
            root.path().join("x").join("..").join("a.mkv"),
        ];
        #[cfg(unix)]
        {
            let link = root.path().join("link.mkv");
            std::os::unix::fs::symlink(&file, &link).unwrap();
            aliases.push(link);
        }
        core.clip_sources
            .insert("a".into(), source_entry(root.path(), "a", &file, None));
        let url = core.video_url("a", &file).await.unwrap();
        for alias in aliases {
            assert_eq!(
                core.video_url("a", &alias).await.as_deref(),
                Some(url.as_str()),
                "{alias:?}"
            );
        }
        assert_eq!(core.videos.tokens("a"), 1);
        core.close_clip_source("a");
        assert_eq!(core.videos.tokens("a"), 0);
    }

    /// `video_url` racing the editor's close never leaves an address behind: the token is made
    /// under the sources' lock, so the close comes wholly before it (no token) or after (ended).
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_video_url_racing_its_close_leaves_nothing_behind() {
        let root = tempfile::tempdir().unwrap();
        let (core, file) = videos_core(root.path());
        let core = Arc::new(core);
        for i in 0..400 {
            let id = format!("s{i}");
            core.clip_sources
                .insert(id.clone(), source_entry(root.path(), &id, &file, None));
            let (c, f, i2) = (core.clone(), file.clone(), id.clone());
            let mint = tokio::spawn(async move { c.video_url(&i2, &f).await });
            // close at a spread of moments through video_url's awaits (spinning: sleep is too coarse)
            let at = std::time::Instant::now() + std::time::Duration::from_micros(i * 5);
            while std::time::Instant::now() < at {
                std::hint::spin_loop();
            }
            core.close_clip_source(&id);
            let _ = mint.await.unwrap();
            assert_eq!(core.videos.tokens(&id), 0, "{id}");
        }
    }

    /// Signing out ends every video address.
    #[tokio::test]
    async fn sign_out_ends_every_video_url() {
        let root = tempfile::tempdir().unwrap();
        let (core, file) = videos_core(root.path());
        core.clip_sources
            .insert("a".into(), source_entry(root.path(), "a", &file, None));
        assert!(core.video_url("a", &file).await.is_some());
        core.forget();
        assert_eq!(core.videos.tokens("a"), 0);
    }

    /// A Core with a sign-out hook that counts, signed in as `me` on `server`.
    fn signed_in(
        root: &std::path::Path,
        server: &str,
        me: Option<UserId>,
    ) -> (Core, Arc<std::sync::atomic::AtomicUsize>) {
        let cleared = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let c = cleared.clone();
        let core = Core::new(
            Store::new(root.join("session"), Some("unit-test")),
            crate::outbox::Outbox::new(std::sync::Arc::new(|_: &str, _, _: Option<&Message>| {})),
            root.join("media"),
            Box::new(move || {
                c.fetch_add(1, Ordering::SeqCst);
            }),
        );
        core.begin(Api::new(server), "t1".into(), me);
        // the run's first sign-in clears too (nothing proves the webview's cache is this
        // account's); the tests count from here
        assert_eq!(cleared.swap(0, Ordering::SeqCst), 1);
        (core, cleared)
    }

    /// A stored server address the login check would refuse (a hand-edited store, or one saved
    /// by an older version) is not restored: the stored session is cleared, as for a dead token.
    #[test]
    fn a_stored_server_address_is_rechecked_before_restoring() {
        let root = tempfile::tempdir().unwrap();
        let (core, _) = signed_in(root.path(), "https://pulse.example.com", None);
        let dir = root.path().join("session");
        for bad in [
            "http://pulse.example.com",
            "https://user:pw@pulse.example.com",
            "https://pulse.example.com/?x=1",
            "file:///etc/passwd",
            "not a url",
        ] {
            crate::session::file::save(&dir, bad, "tok").unwrap();
            assert!(core.load_stored().is_none(), "{bad} was restored");
            assert!(
                !dir.join(crate::session::file::NAME).exists(),
                "{bad}: the stored session is cleared"
            );
        }
        crate::session::file::save(&dir, "https://pulse.example.com", "tok").unwrap();
        let (api, token) = core.load_stored().expect("a good address restores");
        assert_eq!(
            (api.base(), token.as_str()),
            ("https://pulse.example.com", "tok")
        );
        assert!(dir.join(crate::session::file::NAME).exists());
    }

    #[test]
    fn a_stored_login_refused_at_startup_is_signed_out() {
        let root = tempfile::tempdir().unwrap();
        let (core, cleared) = signed_in(root.path(), "https://pulse.example.com", None);
        core.give_up_restoring(true);
        assert_eq!(cleared.load(Ordering::SeqCst), 1);
        assert!(core.media_session().is_none());
    }

    /// Startup couldn't reach the stored session's server (it is paused, kept for the next
    /// launch), and the user signs out while waiting: the stored session goes too.
    #[test]
    fn signing_out_of_a_paused_session_forgets_the_stored_session() {
        let root = tempfile::tempdir().unwrap();
        let server = "https://pulse.example.com";
        let (core, _) = signed_in(root.path(), server, Some(UserId::new()));
        let dir = root.path().join("session");
        crate::session::file::save(&dir, server, "t1").unwrap();
        core.give_up_restoring(false);
        assert!(core.media_session().is_none(), "paused: no live session");
        assert!(
            core.store.load().is_some(),
            "still stored for the next launch"
        );
        core.forget_stored();
        assert!(core.store.load().is_none(), "the stored session is gone");
        assert!(!dir.join(crate::session::file::NAME).exists());
    }

    #[test]
    fn signing_in_as_someone_else_after_a_failed_restore_clears_first() {
        let root = tempfile::tempdir().unwrap();
        let server = "https://pulse.example.com";
        let (core, cleared) = signed_in(root.path(), server, None);
        // the server didn't answer: nobody signed out, nothing cleared
        core.give_up_restoring(false);
        assert_eq!(cleared.load(Ordering::SeqCst), 0);
        // whoever logs in next may not be who that was
        core.begin(Api::new(server), "t2".into(), Some(UserId::new()));
        assert_eq!(cleared.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn only_a_different_account_or_server_clears_on_sign_in() {
        let root = tempfile::tempdir().unwrap();
        let server = "https://pulse.example.com";
        let alex = UserId::new();
        let (core, cleared) = signed_in(root.path(), server, Some(alex));
        let count = || cleared.load(Ordering::SeqCst);
        // the webview reloaded: same session again
        core.begin(Api::new(server), "t1".into(), Some(alex));
        assert_eq!(count(), 0);
        core.begin(
            Api::new("https://other.example.com"),
            "t3".into(),
            Some(alex),
        );
        assert_eq!(count(), 1);
        core.begin(
            Api::new("https://other.example.com"),
            "t4".into(),
            Some(UserId::new()),
        );
        assert_eq!(count(), 2);
    }

    #[test]
    fn a_reload_keeps_the_session_so_a_sign_out_still_ends_its_fetches() {
        let root = tempfile::tempdir().unwrap();
        let server = "https://pulse.example.com";
        let alex = UserId::new();
        let (core, _) = signed_in(root.path(), server, Some(alex));
        let before_reload = core.media_session().unwrap();
        core.begin(Api::new(server), "t1".into(), Some(alex));
        assert!(before_reload.alive.load(Ordering::SeqCst));
        core.forget();
        assert!(!before_reload.alive.load(Ordering::SeqCst));
    }

    #[test]
    fn signing_out_ends_the_media_session_it_handed_out() {
        let root = tempfile::tempdir().unwrap();
        let (core, _) = signed_in(
            root.path(),
            "https://pulse.example.com",
            Some(UserId::new()),
        );
        let media = core.media_session().unwrap();
        assert!(media.alive.load(Ordering::SeqCst));
        core.forget();
        assert!(!media.alive.load(Ordering::SeqCst));
    }

    #[test]
    fn signing_out_clears_the_webview_and_this_accounts_media_cache() {
        let root = tempfile::tempdir().unwrap();
        let server = "https://pulse.example.com";
        let alex = UserId::new();
        let sam = UserId::new();
        let (core, cleared) = signed_in(root.path(), server, Some(alex));
        let scope = core.media_session().unwrap().cache.unwrap();
        assert_eq!(
            scope,
            crate::media::scope_dir(&root.path().join("media"), server, &alex)
        );
        let other = crate::media::scope_dir(&root.path().join("media"), server, &sam);
        for dir in [&scope, &other] {
            std::fs::create_dir_all(dir.join("ab")).unwrap();
            std::fs::write(dir.join("ab").join("x.webp"), b"x").unwrap();
        }

        assert_eq!(
            core.forget().map(|a| a.base().to_string()).as_deref(),
            Some(server)
        );
        assert_eq!(cleared.load(Ordering::SeqCst), 1);
        // removed off the async workers
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while scope.exists() && std::time::Instant::now() < until {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(!scope.exists(), "this account's cache is deleted");
        assert!(other.exists(), "another account's is not");
        assert!(core.media_session().is_none());

        // already signed out (a second 401): the webview is cleared again, nothing else to do
        assert!(core.forget().is_none());
        assert_eq!(cleared.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn media_is_cached_only_once_we_know_who_is_signed_in() {
        let root = tempfile::tempdir().unwrap();
        let (core, _) = signed_in(root.path(), "https://pulse.example.com", None);
        assert!(core.media_session().unwrap().cache.is_none());
        let alex = UserId::new();
        // a Ready from a session that has ended since names nobody
        core.learn_me("old token", alex);
        assert!(core.media_session().unwrap().cache.is_none());
        core.learn_me("t1", alex);
        assert!(core.media_session().unwrap().cache.is_some());
    }

    /// A server that answers every request with 503 (a proxy in front of a Pulse that's down).
    async fn always_503() -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("localhost:0").await.unwrap();
        let base = format!("http://localhost:{}", l.local_addr().unwrap().port());
        tokio::spawn(async move {
            while let Ok((mut s, _)) = l.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 4096];
                    let _ = s.read(&mut buf).await;
                    let _ = s
                        .write_all(b"HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\n\r\n")
                        .await;
                });
            }
        });
        base
    }

    #[tokio::test]
    async fn unrestored_with_a_refused_token_is_unauthorized() {
        let app = testing::spawn().await;
        let api = Api::new(&format!("http://{}", app.addr));
        let why = unrestored_reason(&api, "garbage").await;
        assert!(matches!(why, ApiError::Unauthorized), "{why:?}");
    }

    #[tokio::test]
    async fn unrestored_with_a_struggling_server_says_so() {
        let api = Api::new(&always_503().await);
        let why = unrestored_reason(&api, "t").await;
        assert!(
            matches!(&why, ApiError::Server(s) if s.starts_with("503")),
            "{why:?}"
        );
    }

    #[tokio::test]
    async fn unrestored_with_no_server_is_connect_failed() {
        let api = Api::new("http://localhost:9");
        let why = unrestored_reason(&api, "t").await;
        assert!(
            matches!(&why, ApiError::Network(t) if t == crate::api::CONNECT_FAILED),
            "{why:?}"
        );
    }

    /// `/me` works but the gateway never got to Ready: still "couldn't connect" (controller ruling).
    #[tokio::test]
    async fn unrestored_with_a_working_rest_api_is_connect_failed() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let why = unrestored_reason(&api, &token).await;
        assert!(
            matches!(&why, ApiError::Network(t) if t == crate::api::CONNECT_FAILED),
            "{why:?}"
        );
    }
}

// ---------- soundboard ----------

/// Whether this install can trim and add sounds (the same ffmpeg rule as clips), and why not.
#[tauri::command]
pub async fn soundboard_support(app: AppHandle) -> crate::clips::ffmpeg::ClipSupport {
    use crate::clips::ffmpeg;
    let resource_dir = app.path().resource_dir().ok();
    let found = ffmpeg::locate(
        resource_dir.as_deref(),
        ffmpeg::dev_override().as_deref(),
        ffmpeg::Os::current(),
    );
    let can_send = found.is_some();
    ffmpeg::ClipSupport {
        can_send,
        reason: (!can_send).then(|| crate::soundboard::UNSUPPORTED.to_owned()),
    }
}

/// The system file dialog, filtered to audio. `None` when cancelled.
#[tauri::command]
pub async fn soundboard_pick_file(app: AppHandle) -> Option<String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app
        .dialog()
        .file()
        .add_filter("Audio", &["mp3", "ogg", "wav", "m4a"]);
    if let Some(win) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&win);
    }
    dialog.pick_file(move |f| {
        let _ = tx.send(f);
    });
    let picked = rx.await.ok().flatten()?.into_path().ok()?;
    Some(picked.to_string_lossy().into_owned())
}

/// Look at a picked file: its length and a peak outline for the trimmer.
#[tauri::command]
pub async fn soundboard_open(
    app: AppHandle,
    path: String,
) -> Result<crate::soundboard::encode::Waveform, String> {
    let tools = ffmpeg_paths(&app)?;
    crate::soundboard::encode::waveform(&tools.ffmpeg, std::path::Path::new(&path)).await
}

/// The span as Ogg Opus: the last encode when it is the same span, else a fresh one.
async fn prepared_bytes(
    app: &AppHandle,
    prepared: &crate::soundboard::Prepared,
    path: &str,
    start_ms: u32,
    end_ms: u32,
) -> Result<Vec<u8>, String> {
    let file = std::path::Path::new(path);
    if let Some(bytes) = prepared.get(file, start_ms, end_ms) {
        return Ok(bytes);
    }
    let tools = ffmpeg_paths(app)?;
    let bytes = crate::soundboard::encode::encode(&tools.ffmpeg, file, start_ms, end_ms).await?;
    prepared.put(file, start_ms, end_ms, bytes.clone());
    Ok(bytes)
}

/// Play a (possibly still decoding) sound as it decodes: through the call's mixer when in one,
/// else on the output device (previews outside a call).
/// Returns how long the previous clip waited for the speakers (µs), when in a call. `stop`: ends
/// it early once set (the same person's next sound, #214).
async fn play_decoded(
    app: &AppHandle,
    samples: std::sync::Arc<crate::soundboard::pcm::Pcm>,
    gain: f32,
    output: Option<String>,
    stop: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
) -> Option<u64> {
    if let Some((mix, _)) = app.state::<VoiceManager>().mixer_input().await {
        let last = mix.last_clip_start_us();
        match stop {
            Some(stop) => mix.play_stream_stoppable(samples, gain, stop),
            None => mix.play_stream(samples, gain),
        }
        last
    } else {
        // streamed too (#143): it starts once its first 100 ms are decoded, not the whole sound
        crate::sounds::play_source(crate::sounds::Source::Stream(samples), gain, output, stop);
        None
    }
}

/// A sound's file through the media cache (disk, else the server).
async fn fetch_sound(core: &Core, hash: String) -> Result<Vec<u8>, String> {
    crate::media::serve(core.media_session(), &format!("/{hash}"))
        .await
        .map_err(|status| {
            tracing::warn!(%status, "soundboard: couldn't fetch a sound");
            "That sound couldn't be loaded.".to_owned()
        })
}

/// Play a server sound (by media hash) for yourself: the call's mixer when in one, else the
/// speakers. Fetches nothing at zero gain; a decoded sound is cached for instant replays.
/// `player`: who played it into the call; their previous sound stops (#214). A preview has none.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn soundboard_play(
    app: AppHandle,
    core: State<'_, Core>,
    cache: State<'_, crate::soundboard::Cache>,
    clicks: State<'_, crate::soundboard::Clicks>,
    players: State<'_, crate::soundboard::Players>,
    hash: String,
    calls_percent: u16,
    soundboard_percent: u16,
    sound_percent: u16,
    output: Option<String>,
    sound_id: Option<String>,
    player: Option<String>,
) -> Result<(), String> {
    // your own play, already heard on click (#143): its echo isn't played twice
    if let (Some(id), Some(who)) = (sound_id.as_deref(), player.as_deref())
        && app.state::<crate::soundboard::Echoes>().take(id, who)
    {
        return Ok(());
    }
    // its place in line as it arrives: when mashed, a later press that loads first still wins (#243)
    let ticket = players.ticket();
    let gain = crate::soundboard::gain(calls_percent, soundboard_percent, sound_percent);
    if gain <= 0.0 {
        return Ok(());
    }
    let (samples, timing) = cache
        .load(&hash, || fetch_sound(&core, hash.clone()))
        .await
        .inspect_err(|e| tracing::warn!(error = %e, "soundboard: couldn't load a sound"))?;
    // cut off at the moment the new one is queued, so the two never overlap
    let stop = match player.as_deref() {
        Some(who) => match players.start(who, ticket) {
            Some(stop) => Some(stop),
            None => return Ok(()), // they've already pressed again: that one plays
        },
        None => None,
    };
    let speakers_us = play_decoded(&app, samples, gain, output, stop).await;
    // your own click, when this is its echo: the whole click -> queued delay
    let click_ms = sound_id
        .as_deref()
        .and_then(|id| clicks.take(id))
        .map(|at| at.elapsed().as_secs_f64() * 1000.0);
    tracing::info!(
        cached = timing.cached,
        fetch_ms = format!("{:.1}", timing.fetch_ms),
        decode_start_ms = format!("{:.1}", timing.start_ms),
        click_to_queued_ms = click_ms.map(|m| format!("{m:.1}")),
        last_speaker_wait_us = speakers_us,
        "soundboard: play"
    );
    Ok(())
}

/// Fetch sounds into the media disk cache ahead of their first play (on joining a call), in the
/// background. Nothing is decoded ahead: a streamed decode starts playing in milliseconds.
#[tauri::command]
pub async fn soundboard_warm(app: AppHandle, hashes: Vec<String>) {
    tauri::async_runtime::spawn(async move {
        let t = std::time::Instant::now();
        let core = app.state::<Core>();
        let cache = app.state::<crate::soundboard::Cache>();
        cache.warm(&hashes, |h| fetch_sound(&core, h)).await;
        tracing::info!(
            sounds = hashes.len().min(crate::soundboard::WARM_MAX),
            ms = t.elapsed().as_millis() as u64,
            "soundboard: warmed"
        );
    });
}

/// Trim and encode the span, keep the result for the upload, and play it here.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn soundboard_preview(
    app: AppHandle,
    prepared: State<'_, crate::soundboard::Prepared>,
    path: String,
    start_ms: u32,
    end_ms: u32,
    sound_percent: u16,
    calls_percent: u16,
    soundboard_percent: u16,
    output: Option<String>,
) -> Result<(), String> {
    let bytes = prepared_bytes(&app, &prepared, &path, start_ms, end_ms).await?;
    let samples = crate::soundboard::decode::decode_streaming(bytes).await?;
    let gain = crate::soundboard::gain(calls_percent, soundboard_percent, sound_percent);
    if gain > 0.0 {
        play_decoded(&app, samples, gain, output, None).await;
    }
    Ok(())
}

/// The trimmer's play: the picked file from `from_ms` to `to_ms` (at most 6 s) as it is, only
/// here, replacing any trimmer playback still going. Returns how many ms will play.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn soundboard_trim_play(
    app: AppHandle,
    trimming: State<'_, crate::soundboard::Trimming>,
    path: String,
    from_ms: u32,
    to_ms: u32,
    calls_percent: u16,
    soundboard_percent: u16,
    output: Option<String>,
) -> Result<u32, String> {
    let tools = ffmpeg_paths(&app)?;
    let pcm = crate::soundboard::encode::decode_span(
        &tools.ffmpeg,
        std::path::Path::new(&path),
        from_ms,
        to_ms,
    )
    .await?;
    let ms = (pcm.len() / 48) as u32;
    let samples: std::sync::Arc<[f32]> = pcm.into();
    let stop = trimming.start(samples.clone());
    let gain = crate::soundboard::gain(calls_percent, soundboard_percent, 100);
    if gain > 0.0 {
        if let Some((mix, _)) = app.state::<VoiceManager>().mixer_input().await {
            mix.play_clip_stoppable(samples, gain, stop);
        } else {
            let sound = crate::sounds::Sound {
                rate: 48_000,
                samples: samples.to_vec(),
            };
            crate::sounds::play_samples_stoppable(sound, gain, output, stop);
        }
    }
    Ok(ms)
}

/// The trimmer's pause.
#[tauri::command]
pub fn soundboard_trim_stop(trimming: State<'_, crate::soundboard::Trimming>) {
    trimming.stop();
}

/// Upload the trimmed span (the one just previewed when it is the same span).
#[tauri::command]
pub async fn soundboard_upload(
    app: AppHandle,
    core: State<'_, Core>,
    prepared: State<'_, crate::soundboard::Prepared>,
    path: String,
    start_ms: u32,
    end_ms: u32,
) -> Result<MediaInfo, ApiError> {
    let bytes = prepared_bytes(&app, &prepared, &path, start_ms, end_ms)
        .await
        .map_err(ApiError::Rejected)?;
    let (api, token) = core.current()?;
    core.check(&app, api.upload_sound_media(&token, bytes).await)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn create_sound(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    name: String,
    emoji: Option<String>,
    emoji_id: Option<String>,
    media_hash: String,
    volume: u16,
) -> Result<Sound, ApiError> {
    let (api, token) = core.current()?;
    let body = pulse_protocol::rest::CreateSoundRequest {
        name,
        emoji,
        emoji_id,
        media_hash,
        volume,
    };
    core.check(&app, api.create_sound(&token, server_id, &body).await)
}

/// `request` is the wire struct itself: an absent `emoji` keeps it, `null` clears it.
#[tauri::command]
pub async fn update_sound(
    app: AppHandle,
    core: State<'_, Core>,
    id: String,
    request: UpdateSoundRequest,
) -> Result<Sound, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.update_sound(&token, &id, &request).await)
}

#[tauri::command]
pub async fn delete_sound(
    app: AppHandle,
    core: State<'_, Core>,
    id: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.delete_sound(&token, &id).await)
}

#[tauri::command]
pub async fn list_sounds(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<Vec<Sound>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.list_sounds(&token, server_id).await)
}

/// How to hear your own play on click (#143), as the `SoundPlayed` echo would have played it.
#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HearNow {
    hash: String,
    calls_percent: u16,
    soundboard_percent: u16,
    sound_percent: u16,
    /// You: the player whose previous sound it cuts off (#214), as the echo would name you.
    player: String,
}

/// Ask the server to play this sound to everyone in your call. With `hear_now` (in a call, the
/// soundboard on), you hear it at once through the call's mixer instead of on its echo a round
/// trip later; if the server refuses it (a rate limit, a deleted sound) it stops at once, or never
/// starts. Errors carry a code (`ApiError::code`): the UI drops a rate-limited play quietly.
#[tauri::command]
pub async fn play_sound_to_call(
    app: AppHandle,
    core: State<'_, Core>,
    clicks: State<'_, crate::soundboard::Clicks>,
    id: String,
    hear_now: Option<HearNow>,
) -> Result<(), crate::api::Coded> {
    let (api, token) = core.current()?;
    let clicked = std::time::Instant::now();
    let local = match hear_now {
        Some(h) => hear_on_click(&app, &id, h, clicked).await,
        None => None,
    };
    if local.is_none() {
        clicks.clicked(&id); // matched to its echo, to log click -> queued
    }
    let r = core.check(&app, api.play_sound_to_call(&token, &id).await);
    if r.is_err()
        && let Some((play, player)) = &local
    {
        play.refuse();
        app.state::<crate::soundboard::Echoes>().forget(&id, player);
    }
    tracing::info!(
        rest_ms = format!("{:.1}", clicked.elapsed().as_secs_f64() * 1000.0),
        ok = r.is_ok(),
        heard_on_click = local.is_some(),
        "soundboard: play request"
    );
    r.map_err(Into::into)
}

/// Start hearing your play now (#143), when in a call at a gain above zero: it takes its turn as
/// it arrives (#243) and loads and queues in the background, so the request goes out at once.
/// Returns its handle and player, or None (nothing started: the echo plays it as before).
async fn hear_on_click(
    app: &AppHandle,
    sound_id: &str,
    h: HearNow,
    clicked: std::time::Instant,
) -> Option<(std::sync::Arc<crate::soundboard::LocalPlay>, String)> {
    let gain = crate::soundboard::gain(h.calls_percent, h.soundboard_percent, h.sound_percent);
    if gain <= 0.0 {
        return None;
    }
    app.state::<VoiceManager>().mixer_input().await?;
    let ticket = app.state::<crate::soundboard::Players>().ticket();
    // before the request goes out: its echo can arrive before its response
    app.state::<crate::soundboard::Echoes>()
        .expect(sound_id, &h.player);
    let play = std::sync::Arc::new(crate::soundboard::LocalPlay::default());
    let (app, handle, player) = (app.clone(), play.clone(), h.player.clone());
    tauri::async_runtime::spawn(async move {
        let core = app.state::<Core>();
        let cache = app.state::<crate::soundboard::Cache>();
        let loaded = cache
            .load(&h.hash, || fetch_sound(&core, h.hash.clone()))
            .await;
        let (samples, timing) = match loaded {
            Ok(l) => l,
            Err(e) => {
                tracing::warn!(error = %e, "soundboard: couldn't load a sound");
                return;
            }
        };
        let Some((mix, _)) = app.state::<VoiceManager>().mixer_input().await else {
            return; // left the call meanwhile
        };
        let players = app.state::<crate::soundboard::Players>();
        let Some(stop) = handle.arm(|| players.start(&h.player, ticket)) else {
            return; // refused already, or a newer press of yours plays
        };
        let last = mix.last_clip_start_us();
        mix.play_stream_stoppable(samples, gain, stop);
        tracing::info!(
            cached = timing.cached,
            fetch_ms = format!("{:.1}", timing.fetch_ms),
            decode_start_ms = format!("{:.1}", timing.start_ms),
            click_to_queued_ms = format!("{:.1}", clicked.elapsed().as_secs_f64() * 1000.0),
            last_speaker_wait_us = last,
            heard_on_click = true,
            "soundboard: play"
        );
    });
    Some((play, player))
}

#[tauri::command]
pub async fn set_sound_favourite(
    app: AppHandle,
    core: State<'_, Core>,
    id: String,
    on: bool,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_sound_favourite(&token, &id, on).await)
}

/// Your server rail order (#185), after a drag or a Move left / right.
#[tauri::command]
pub async fn set_server_order(
    app: AppHandle,
    core: State<'_, Core>,
    server_ids: Vec<ServerId>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_server_order(&token, server_ids).await)
}

/// A new conversation category of your own (#305).
#[tauri::command]
pub async fn create_dm_category(
    app: AppHandle,
    core: State<'_, Core>,
    name: String,
) -> Result<pulse_protocol::rest::DmLayout, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.create_dm_category(&token, name).await)
}

/// Rename one of your conversation categories, or fold it (#305).
#[tauri::command]
pub async fn update_dm_category(
    app: AppHandle,
    core: State<'_, Core>,
    id: pulse_protocol::ids::DmCategoryId,
    request: pulse_protocol::rest::UpdateDmCategoryRequest,
) -> Result<pulse_protocol::rest::DmLayout, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.update_dm_category(&token, id, &request).await)
}

/// Delete one of your conversation categories (#305).
#[tauri::command]
pub async fn delete_dm_category(
    app: AppHandle,
    core: State<'_, Core>,
    id: pulse_protocol::ids::DmCategoryId,
) -> Result<pulse_protocol::rest::DmLayout, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.delete_dm_category(&token, id).await)
}

/// Pin or unpin a conversation and put it in a category, or none (#305).
#[tauri::command]
pub async fn place_dm(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    request: pulse_protocol::rest::DmPlacementRequest,
) -> Result<pulse_protocol::rest::DmLayout, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.place_dm(&token, channel_id, &request).await)
}

/// Plan reminders (#399): whether plans' reminder lines ping you, on every device.
#[tauri::command]
pub async fn set_plan_reminders(
    app: AppHandle,
    core: State<'_, Core>,
    on: bool,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.set_plan_reminders(&token, on).await)
}

/// Your scheduled messages (#299), soonest first.
#[tauri::command]
pub async fn list_scheduled(
    app: AppHandle,
    core: State<'_, Core>,
) -> Result<Vec<pulse_protocol::rest::ScheduledMessage>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.list_scheduled(&token).await)
}

/// Write a message now for the server to post at `send_at` (#299). Text only.
#[tauri::command]
pub async fn schedule_message(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    content: String,
    reply_to_id: Option<MessageId>,
    send_at: String,
) -> Result<pulse_protocol::rest::ScheduledMessage, ApiError> {
    let (api, token) = core.current()?;
    let body = pulse_protocol::rest::ScheduleMessageRequest {
        content,
        reply_to_id,
        send_at,
    };
    core.check(&app, api.schedule_message(&token, channel_id, &body).await)
}

/// A scheduled message's new text and/or time (#299).
#[tauri::command]
pub async fn edit_scheduled(
    app: AppHandle,
    core: State<'_, Core>,
    id: pulse_protocol::ids::ScheduledId,
    content: Option<String>,
    send_at: Option<String>,
) -> Result<pulse_protocol::rest::ScheduledMessage, ApiError> {
    let (api, token) = core.current()?;
    let body = pulse_protocol::rest::EditScheduledRequest { content, send_at };
    core.check(&app, api.edit_scheduled(&token, id, &body).await)
}

/// Post a scheduled message now (#299).
#[tauri::command]
pub async fn send_scheduled_now(
    app: AppHandle,
    core: State<'_, Core>,
    id: pulse_protocol::ids::ScheduledId,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.send_scheduled_now(&token, id).await)
}

#[tauri::command]
pub async fn delete_scheduled(
    app: AppHandle,
    core: State<'_, Core>,
    id: pulse_protocol::ids::ScheduledId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.delete_scheduled(&token, id).await)
}

/// A message's versions (#301): the current text first, then the earlier ones, newest first.
#[tauri::command]
pub async fn message_edits(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<Vec<pulse_protocol::rest::MessageVersion>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.message_edits(&token, message_id).await)
}

/// Forward a message (#302) to a chat you can post in, with an optional comment. `nonce` makes a retry land once.
#[tauri::command]
pub async fn forward_message(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    channel_id: ChannelId,
    comment: String,
    nonce: Option<String>,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    let body = pulse_protocol::rest::ForwardMessageRequest {
        channel_id,
        comment,
        nonce,
    };
    core.check(&app, api.forward_message(&token, message_id, &body).await)
}

/// Your saved messages (#315), newest first.
#[tauri::command]
pub async fn list_bookmarks(
    app: AppHandle,
    core: State<'_, Core>,
) -> Result<Vec<pulse_protocol::rest::MessageBookmark>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.list_bookmarks(&token).await)
}

/// Save a message (#315), with an optional note.
#[tauri::command]
pub async fn save_message(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    note: Option<String>,
) -> Result<pulse_protocol::rest::MessageBookmark, ApiError> {
    let (api, token) = core.current()?;
    let body = pulse_protocol::rest::SaveMessageRequest { note };
    core.check(&app, api.save_message(&token, message_id, &body).await)
}

/// A saved message's new note (#315); none or empty clears it.
#[tauri::command]
pub async fn edit_bookmark(
    app: AppHandle,
    core: State<'_, Core>,
    id: pulse_protocol::ids::BookmarkId,
    note: Option<String>,
) -> Result<pulse_protocol::rest::MessageBookmark, ApiError> {
    let (api, token) = core.current()?;
    let body = pulse_protocol::rest::EditBookmarkRequest { note };
    core.check(&app, api.edit_bookmark(&token, id, &body).await)
}

/// Remove a saved message (#315).
#[tauri::command]
pub async fn delete_bookmark(
    app: AppHandle,
    core: State<'_, Core>,
    id: pulse_protocol::ids::BookmarkId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.delete_bookmark(&token, id).await)
}

/// Your reminders (#300), soonest first.
#[tauri::command]
pub async fn list_reminders(
    app: AppHandle,
    core: State<'_, Core>,
) -> Result<Vec<pulse_protocol::rest::MessageReminder>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.list_reminders(&token).await)
}

/// "Remind me about this" (#300).
#[tauri::command]
pub async fn create_reminder(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    remind_at: String,
) -> Result<pulse_protocol::rest::MessageReminder, ApiError> {
    let (api, token) = core.current()?;
    let body = pulse_protocol::rest::CreateReminderRequest { remind_at };
    core.check(&app, api.create_reminder(&token, message_id, &body).await)
}

/// Cancel a reminder, or mark a due one done (#300).
#[tauri::command]
pub async fn delete_reminder(
    app: AppHandle,
    core: State<'_, Core>,
    id: pulse_protocol::ids::ReminderId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.delete_reminder(&token, id).await)
}

/// A due reminder opened (#300).
#[tauri::command]
pub async fn reminder_seen(
    app: AppHandle,
    core: State<'_, Core>,
    id: pulse_protocol::ids::ReminderId,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.reminder_seen(&token, id).await)
}

/// Claim telling you about a reminder you missed while none of your devices was connected (#412).
#[tauri::command]
pub async fn reminder_alerted(
    app: AppHandle,
    core: State<'_, Core>,
    id: pulse_protocol::ids::ReminderId,
) -> Result<bool, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.reminder_alerted(&token, id).await)
}

/// Your join sound in a server (#121): one of its soundboard's sounds, or none (the normal join cue).
#[tauri::command]
pub async fn set_join_sound(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
    sound_id: Option<String>,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.set_join_sound(&token, server_id, sound_id.as_deref())
            .await,
    )
}

/// A server's saved picker wheels (#158).
#[tauri::command]
pub async fn list_server_wheels(
    app: AppHandle,
    core: State<'_, Core>,
    server_id: ServerId,
) -> Result<Vec<pulse_protocol::rest::Wheel>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.server_wheels(&token, server_id).await)
}

/// Your Just me picker wheels (#158).
#[tauri::command]
pub async fn list_my_wheels(
    app: AppHandle,
    core: State<'_, Core>,
) -> Result<Vec<pulse_protocol::rest::Wheel>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.my_wheels(&token).await)
}

/// A new saved wheel: in `request.server_id`, or Just me without one.
#[tauri::command]
pub async fn create_wheel(
    app: AppHandle,
    core: State<'_, Core>,
    request: pulse_protocol::rest::CreateWheelRequest,
) -> Result<pulse_protocol::rest::Wheel, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.create_wheel(&token, &request).await)
}

#[tauri::command]
pub async fn update_wheel(
    app: AppHandle,
    core: State<'_, Core>,
    id: String,
    request: pulse_protocol::rest::UpdateWheelRequest,
) -> Result<pulse_protocol::rest::Wheel, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.update_wheel(&token, &id, &request).await)
}

#[tauri::command]
pub async fn delete_wheel(
    app: AppHandle,
    core: State<'_, Core>,
    id: String,
) -> Result<(), ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.delete_wheel(&token, &id).await)
}

/// Spin a saved wheel (`request.wheel_id`) or a quick one (`request.options`) in a chat.
#[tauri::command]
pub async fn spin_wheel(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    request: pulse_protocol::rest::SpinWheelRequest,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.spin_wheel(&token, channel_id, &request).await)
}

/// Spin quietly (#270): the chat watches it land live, but no line is saved.
#[tauri::command]
pub async fn spin_wheel_quietly(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    request: pulse_protocol::rest::SpinWheelRequest,
) -> Result<pulse_protocol::rest::QuietSpin, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.spin_wheel_quietly(&token, channel_id, &request).await,
    )
}

/// Spin again from a spin's line, or without its winner.
#[tauri::command]
pub async fn spin_again(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    remove_winner: bool,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(
        &app,
        api.spin_again(&token, message_id, remove_winner).await,
    )
}

/// Post a poll in a chat (#157).
#[tauri::command]
pub async fn create_poll(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    request: pulse_protocol::rest::CreatePollRequest,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.create_poll(&token, channel_id, &request).await)
}

/// A poll as you see it now.
#[tauri::command]
pub async fn get_poll(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<pulse_protocol::rest::Poll, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.get_poll(&token, message_id).await)
}

/// Your choices in a poll (none takes your vote back).
#[tauri::command]
pub async fn vote_poll(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    options: Vec<u32>,
) -> Result<pulse_protocol::rest::Poll, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.vote_poll(&token, message_id, options).await)
}

/// Change your open poll's question and options (#265).
#[tauri::command]
pub async fn edit_poll(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    request: pulse_protocol::rest::EditPollRequest,
) -> Result<pulse_protocol::rest::Poll, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.edit_poll(&token, message_id, &request).await)
}

/// End your poll now.
#[tauri::command]
pub async fn close_poll(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<pulse_protocol::rest::Poll, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.close_poll(&token, message_id).await)
}

/// Post a plan in a chat (#387).
#[tauri::command]
pub async fn create_plan(
    app: AppHandle,
    core: State<'_, Core>,
    channel_id: ChannelId,
    request: pulse_protocol::rest::CreatePlanRequest,
) -> Result<Message, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.create_plan(&token, channel_id, &request).await)
}

/// A plan as it is now.
#[tauri::command]
pub async fn get_plan(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<pulse_protocol::rest::Plan, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.get_plan(&token, message_id).await)
}

/// Change your plan.
#[tauri::command]
pub async fn edit_plan(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    request: pulse_protocol::rest::CreatePlanRequest,
) -> Result<pulse_protocol::rest::Plan, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.edit_plan(&token, message_id, &request).await)
}

/// Your answer to a plan (none takes it back).
#[tauri::command]
pub async fn rsvp_plan(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    rsvp: Option<pulse_protocol::rest::Rsvp>,
) -> Result<pulse_protocol::rest::Plan, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.rsvp_plan(&token, message_id, rsvp).await)
}

/// Cancel your plan.
#[tauri::command]
pub async fn cancel_plan(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<pulse_protocol::rest::Plan, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.cancel_plan(&token, message_id).await)
}

/// A plan's forecast, through the server (#387): the app never calls Open-Meteo itself.
#[tauri::command]
pub async fn plan_forecast(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<Option<pulse_protocol::rest::PlanForecast>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.plan_forecast(&token, message_id).await)
}
