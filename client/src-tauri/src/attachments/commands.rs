//! The composer's file commands (#57): queue picked, dropped and pasted files.

use std::time::{Duration, Instant};

use pulse_protocol::ids::{AttachmentId, ChannelId, MessageId};
use pulse_protocol::rest::AttachmentUrl;
use tauri::{AppHandle, Emitter, Manager, State};

use super::send::{Outgoing, Progress, SendError};
use super::{StageResult, Staged};
use crate::api::ApiError;
use crate::commands::Core;
use crate::outbox::Status;

/// At most four progress events a second per send.
const PROGRESS_EVERY: Duration = Duration::from_millis(250);

/// Queue files by path (picked or dropped). One result per path, in order: a folder, an
/// unreadable file or one the user didn't choose (#574) says why instead.
#[tauri::command]
pub async fn stage_attachment_paths(
    core: State<'_, Core>,
    paths: Vec<String>,
) -> Result<Vec<StageResult>, String> {
    Ok(stage_paths(&core.chosen, &core.attachments, paths))
}

/// `stage_attachment_paths` for `paths`: only chosen ones are read.
fn stage_paths(
    chosen: &crate::chosen::Chosen,
    stager: &super::Stager,
    paths: Vec<String>,
) -> Vec<StageResult> {
    let mut out = Vec::with_capacity(paths.len());
    for p in paths {
        let path = std::path::PathBuf::from(&p);
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or(p);
        // Converting an image takes a moment: block_in_place lets this worker's other tasks move
        // to another thread meanwhile.
        let r = match chosen.check(&path) {
            Ok(()) => tokio::task::block_in_place(|| stager.stage_path(&path)),
            Err(e) => Err(e),
        };
        out.push(match r {
            Ok(file) => StageResult::Staged { file },
            Err(error) => StageResult::Refused {
                folder: (error == super::FOLDER).then(|| path.to_string_lossy().into_owned()),
                name,
                error,
            },
        });
    }
    out
}

/// Queue a pasted file: the request body is its bytes, the `x-name` header its name.
#[tauri::command]
pub async fn stage_attachment_bytes(
    core: State<'_, Core>,
    request: tauri::ipc::Request<'_>,
) -> Result<Staged, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file's bytes".into());
    };
    let name = request
        .headers()
        .get("x-name")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .unwrap_or_else(|| "pasted".into());
    let stager = &core.attachments;
    tokio::task::block_in_place(|| stager.stage_bytes(&name, bytes))
}

/// `encodeURIComponent` undone (header values are ASCII; names needn't be).
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%'
            && i + 2 < b.len()
            && let Ok(hex) = std::str::from_utf8(&b[i + 1..i + 3])
            && let Ok(v) = u8::from_str_radix(hex, 16)
        {
            out.push(v);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// "Zip and send": zip a dropped or picked folder and queue the zip (only one the user chose, #574).
#[tauri::command]
pub async fn zip_attachment_folder(core: State<'_, Core>, path: String) -> Result<Staged, String> {
    let path = std::path::PathBuf::from(path);
    core.chosen.check(&path)?;
    let stager = &core.attachments;
    tokio::task::block_in_place(|| stager.stage_folder(&path))
}

/// A queued still image's bytes, for the composer's image editor (#290): the edited picture comes back through
/// `stage_attachment_bytes` as a new queued file.
#[tauri::command]
pub async fn staged_image_bytes(
    core: State<'_, Core>,
    id: String,
) -> Result<tauri::ipc::Response, String> {
    let stager = &core.attachments;
    tokio::task::block_in_place(|| stager.image_bytes(&id)).map(tauri::ipc::Response::new)
}

/// Forget a queued file (its chip was removed).
#[tauri::command]
pub fn unstage_attachment(core: State<'_, Core>, id: String) {
    core.attachments.remove(&id);
}

/// The system file dialog, any files, several at once. Empty when cancelled.
#[tauri::command]
pub async fn pick_attachment_files(app: AppHandle) -> Vec<String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file();
    if let Some(win) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&win);
    }
    dialog.pick_files(move |f| {
        let _ = tx.send(f);
    });
    rx.await
        .ok()
        .flatten()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|f| f.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
        .inspect(|p| app.state::<Core>().chosen.allow([p]))
        .collect()
}

/// Send a message with queued files: uploads them (`attachments://progress` events), then sends
/// it. Returns at once; the outcome is a `pulse://outbox` event for `nonce`, like any send.
/// Calling it again with the same nonce after a failure uploads only what isn't stored yet.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn send_with_attachments(
    app: AppHandle,
    channel_id: ChannelId,
    content: String,
    reply_to_id: Option<MessageId>,
    thread_root_id: Option<MessageId>,
    nonce: String,
    staged: Vec<String>,
    temp_days: Option<u8>,
    spoilers: Option<Vec<String>>,
    view_once: Option<Vec<String>>,
) -> Result<(), ApiError> {
    let out = Outgoing {
        channel: channel_id,
        content,
        reply_to: reply_to_id,
        thread_root: thread_root_id,
        nonce,
        staged,
        temp_days,
        spoilers: spoilers.unwrap_or_default(),
        view_once: view_once.unwrap_or_default(),
    };
    tauri::async_runtime::spawn(async move {
        let core = app.state::<Core>();
        let result = match core.current() {
            Ok((api, token)) => {
                let emitter = app.clone();
                let throttle = std::sync::Mutex::new(None::<Instant>);
                let on_progress = move |p: Progress| {
                    let mut last = throttle.lock().unwrap_or_else(|e| e.into_inner());
                    let due = last.is_none_or(|t| t.elapsed() >= PROGRESS_EVERY);
                    if due || p.sent >= p.total {
                        *last = Some(Instant::now());
                        let _ = emitter.emit("attachments://progress", &p);
                    }
                };
                core.attachment_sends
                    .run(&api, &token, &core.attachments, &out, on_progress)
                    .await
            }
            Err(e) => Err(e.into()),
        };
        match result {
            Ok(m) => core.outbox.report(&out.nonce, Status::Sent, Some(&m)),
            // a second Retry while the first is still going: that one reports
            Err(SendError::AlreadySending) => {}
            Err(e) => {
                if let SendError::Api(ApiError::Unauthorized) = e {
                    let _ = core.check::<()>(&app, Err(ApiError::Unauthorized));
                }
                if !e.cancelled() {
                    tracing::warn!(error = %e, "a message with files didn't send");
                    let _ = app.emit(
                        "attachments://failed",
                        serde_json::json!({ "nonce": out.nonce, "error": e.to_string() }),
                    );
                }
                core.outbox.report(&out.nonce, Status::Failed, None);
            }
        }
    });
    Ok(())
}

/// Stop sending a message with files; what it stored is dropped on the server.
#[tauri::command]
pub async fn cancel_attachment_send(core: State<'_, Core>, nonce: String) -> Result<(), ApiError> {
    let stored = core.attachment_sends.cancel(&nonce);
    if let Ok((api, token)) = core.current() {
        for id in stored {
            // Best effort: the server sweeps whatever is left.
            let _ = api.cancel_attachment(&token, id).await;
        }
    }
    Ok(())
}

/// Short-lived links to a message's files (the UI caches them like clip links).
#[tauri::command]
pub async fn attachment_urls(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<Vec<AttachmentUrl>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.attachment_urls(&token, message_id).await)
}

/// Who opened a message's view-once files (#311).
#[tauri::command]
pub async fn view_once_state(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<pulse_protocol::rest::ViewOnceState, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.view_once_state(&token, message_id).await)
}

/// Open a message's view-once files, the one time (#311).
#[tauri::command]
pub async fn open_view_once(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
) -> Result<Vec<AttachmentUrl>, ApiError> {
    let (api, token) = core.current()?;
    core.check(&app, api.open_view_once(&token, message_id).await)
}

/// Download one file of a message to where the system Save dialog says, suggesting its name, its
/// progress as `download://progress` events keyed `file:<attachment id>` (#205). The saved path
/// (#333); `None` when the dialog or the download is cancelled, or this file is already
/// downloading. Pulse never opens what it saves (it only shows it in its folder).
#[tauri::command]
pub async fn save_attachment(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    attachment_id: AttachmentId,
    name: String,
) -> Result<Option<String>, String> {
    use crate::clips::download;
    use crate::commands::{save_reporting, saved_to};
    let Some(run) = core.downloads.begin(format!("file:{attachment_id}")) else {
        return Ok(None);
    };
    let (api, token) = core.current().map_err(|e| e.to_string())?;
    let link = async || -> Result<String, String> {
        let urls = core
            .check(&app, api.attachment_urls(&token, message_id).await)
            .map_err(|e| e.to_string())?;
        urls.into_iter()
            .find(|u| u.id == attachment_id)
            .and_then(|u| u.url)
            .ok_or_else(|| GONE.to_string())
    };
    // asked first: a file that is gone (or expired) says so before any dialog
    let first = link().await?;
    let Some(dest) = ask_save_path(&app, safe_name(&name)).await else {
        return Ok(None);
    };
    let http = crate::clips::upload::client();
    let saved = match save_reporting(&app, &run, http.get(&first), &dest).await {
        // the link lasts an hour; a dialog left open longer gets a fresh one
        Err(download::DownloadError::Rejected(403)) => {
            let fresh = link().await?;
            save_reporting(&app, &run, http.get(&fresh), &dest).await
        }
        other => other,
    }
    .map_err(|e| e.to_string())?;
    Ok(saved_to(&core, dest, saved))
}

const GONE: &str = "That file isn't available any more.";

/// The largest text file a message previews (#318); anything bigger is offered for download only.
pub const TEXT_PREVIEW_MAX: u64 = 256 * 1024;

/// A small text file of a message, read for its inline preview (#318) through the same short-lived link a
/// download uses. `None` when it can't be previewed: bigger than [`TEXT_PREVIEW_MAX`] (whatever its size says), not
/// UTF-8, or binary (see [`preview_text`]). An error when the file is gone or the read fails.
#[tauri::command]
pub async fn attachment_text(
    app: AppHandle,
    core: State<'_, Core>,
    message_id: MessageId,
    attachment_id: AttachmentId,
) -> Result<Option<String>, String> {
    let (api, token) = core.current().map_err(|e| e.to_string())?;
    let urls = core
        .check(&app, api.attachment_urls(&token, message_id).await)
        .map_err(|e| e.to_string())?;
    let Some(url) = urls
        .into_iter()
        .find(|u| u.id == attachment_id)
        .and_then(|u| u.url)
    else {
        return Err(GONE.into());
    };
    let mut res = crate::clips::upload::client()
        .get(&url)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !res.status().is_success() {
        return Err(GONE.into());
    }
    if res.content_length().is_some_and(|n| n > TEXT_PREVIEW_MAX) {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
        bytes.extend_from_slice(&chunk);
        // never more than the cap in memory, whatever the store sends
        if bytes.len() as u64 > TEXT_PREVIEW_MAX {
            return Ok(None);
        }
    }
    Ok(preview_text(&bytes))
}

/// Bytes as preview text (#318): UTF-8 only (a leading byte-order mark dropped), and never binary (a NUL byte, or
/// other control characters than tab, newlines and form feed). Line endings become `\n`. `None` otherwise: the
/// preview says it can't show the file rather than guessing an encoding.
pub fn preview_text(bytes: &[u8]) -> Option<String> {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let text = std::str::from_utf8(bytes).ok()?;
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r' | '\x0C'))
    {
        return None;
    }
    Some(text.replace("\r\n", "\n").replace('\r', "\n"))
}

/// A name safe to suggest in a Save dialog: the server cleaned it already; this is the last line
/// (no path, nothing Windows refuses, no bidirectional controls that make `x<RLO>fdp.exe` read as `xexe.pdf`).
fn safe_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = last
        .chars()
        .filter(|c| !crate::saved_files::is_bidi_control(*c))
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').trim_start_matches('.');
    if cleaned.is_empty() {
        "file".into()
    } else {
        cleaned.into()
    }
}

/// The system Save dialog over the main window, suggesting `name`; `None` when cancelled.
async fn ask_save_path(app: &AppHandle, name: String) -> Option<std::path::PathBuf> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_file_name(name);
    if let Some(win) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&win);
    }
    dialog.save_file(move |f| {
        let _ = tx.send(f);
    });
    rx.await.ok().flatten().and_then(|f| f.into_path().ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "multi_thread")]
    async fn only_chosen_paths_are_staged() {
        let dir = tempfile::tempdir().unwrap();
        let (picked, other) = (dir.path().join("notes.txt"), dir.path().join("secret.txt"));
        std::fs::write(&picked, b"notes").unwrap();
        std::fs::write(&other, b"secret").unwrap();
        let chosen = crate::chosen::Chosen::default();
        chosen.allow([&picked]);
        let stager = super::super::Stager::new(dir.path().join("staged"));
        let s = |p: &std::path::Path| p.to_string_lossy().into_owned();
        let out = stage_paths(&chosen, &stager, vec![s(&picked), s(&other)]);
        assert!(matches!(&out[0], StageResult::Staged { .. }));
        match &out[1] {
            StageResult::Refused {
                name,
                error,
                folder,
            } => {
                assert_eq!(name, "secret.txt");
                assert_eq!(error, crate::chosen::NOT_CHOSEN);
                assert_eq!(folder, &None);
            }
            _ => panic!("staged a file nobody chose"),
        }
    }

    #[test]
    fn save_names_are_safe() {
        assert_eq!(safe_name("report.pdf"), "report.pdf");
        assert_eq!(safe_name("../../x.exe"), "x.exe");
        assert_eq!(safe_name("a:b?.txt"), "a_b_.txt");
        assert_eq!(safe_name("..."), "file");
        assert_eq!(safe_name("name. "), "name");
        // bidirectional controls are dropped, so the name reads as what it is
        assert_eq!(safe_name("invoice\u{202E}fdp.exe"), "invoicefdp.exe");
        assert_eq!(
            safe_name(
                "\u{200E}a\u{200F}b\u{202A}\u{202B}\u{202C}\u{202D}\u{2066}\u{2067}\u{2068}\u{2069}\u{061C}.txt"
            ),
            "ab.txt"
        );
        assert_eq!(safe_name("\u{202E}"), "file");
    }

    #[test]
    fn preview_text_is_utf8_and_never_binary() {
        assert_eq!(
            preview_text(b"# notes\r\nline 2").as_deref(),
            Some("# notes\nline 2")
        );
        assert_eq!(
            preview_text("\u{feff}café\tok".as_bytes()).as_deref(),
            Some("café\tok")
        );
        assert_eq!(preview_text(b"").as_deref(), Some(""));
        // not UTF-8 (Latin-1 "café"): no guessing
        assert_eq!(preview_text(b"caf\xe9"), None);
        // binary
        assert_eq!(preview_text(b"PK\x03\x04\0\0"), None);
        assert_eq!(preview_text(b"abc\0def"), None);
        // HTML is just text here: the UI shows it as source
        assert_eq!(
            preview_text(b"<script>alert(1)</script>").as_deref(),
            Some("<script>alert(1)</script>")
        );
    }

    #[test]
    fn names_from_the_header_are_decoded() {
        assert_eq!(percent_decode("caf%C3%A9.png"), "café.png");
        assert_eq!(percent_decode("a%2"), "a%2");
        assert_eq!(percent_decode("plain"), "plain");
        assert_eq!(percent_decode("100%"), "100%");
    }
}
