//! The `pulse-media` URI scheme: emoji images for the webview. The webview can't send our bearer
//! token, so the core fetches each hash once, keeps it on disk and serves it from there.
//! (Windows: `http://pulse-media.localhost/<hash>`; elsewhere `pulse-media://localhost/<hash>`.)
//! `/<hash>/96` asks for a still avatar's 96 px copy instead (`GET /media/{hash}?size=96`), for avatars drawn small.
//! Each account on each server has its own cache: nothing fetched under one login is served
//! under another without that login's own authorised fetch. Signing out deletes it.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use pulse_protocol::ids::UserId;
use sha2::{Digest, Sha256};
use tauri::http::{Response, StatusCode, header};
use tauri::{AppHandle, Manager, UriSchemeContext, UriSchemeResponder, Wry};

use crate::api::{Api, ApiError};
use crate::commands::Core;

pub const SCHEME: &str = "pulse-media";

/// Who is asking: the signed-in session, and its cache (`None` until we know who it is: then
/// nothing is cached).
pub struct Session {
    pub api: Api,
    pub token: String,
    pub cache: Option<PathBuf>,
    /// False once that session has ended (signed out, or another took its place).
    pub alive: Arc<AtomicBool>,
}

/// This account's cache on this server: `root/<sha256(server + user)>`. The server is
/// normalised first, so `HTTPS://Host:443/` and `https://host` are the same scope.
pub fn scope_dir(root: &Path, server: &str, user: &UserId) -> PathBuf {
    let server = match reqwest::Url::parse(server) {
        Ok(u) => u.as_str().trim_end_matches('/').to_string(),
        Err(_) => server.trim_end_matches('/').to_string(),
    };
    root.join(hex(&Sha256::digest(format!("{server}\n{user}"))))
}

/// A media hash: sha256 as 64 lowercase hex digits.
pub fn is_hash(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// The side of an avatar's small copy, as the server makes it (`server/src/media/process.rs` `AVATAR_SMALL_SIDE`).
pub const SMALL_SIDE: u32 = 96;

/// The hash in a `/<hash>` request path, and whether it asks for the small copy (`/<hash>/96`).
pub fn parse_path(path: &str) -> Option<(&str, bool)> {
    let rest = path.strip_prefix('/')?;
    let (hash, small) = match rest.split_once('/') {
        Some((hash, size)) if size == SMALL_SIDE.to_string() => (hash, true),
        Some(_) => return None,
        None => (rest, false),
    };
    is_hash(hash).then_some((hash, small))
}

/// `scope/ab/abcdef….webp` (`….96.webp` for the small copy), sharded like the server's store. `hash` comes from
/// `parse_path`.
fn cache_path(scope: &Path, hash: &str, small: bool) -> PathBuf {
    let name = if small {
        format!("{hash}.{SMALL_SIDE}.webp")
    } else {
        format!("{hash}.webp")
    };
    scope.join(&hash[..2]).join(name)
}

/// A small copy's bytes: made by the server from the file `hash` names, so not that hash's content. They pass when
/// they are a whole WebP file (its RIFF header's length matches), or the original itself (a server from before small
/// copies, or a file that has none, answers with that).
pub fn verify_small(hash: &str, bytes: &[u8]) -> bool {
    let whole_webp = bytes.len() >= 12
        && &bytes[0..4] == b"RIFF"
        && &bytes[8..12] == b"WEBP"
        && u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as usize + 8 == bytes.len();
    whole_webp || verify(hash, bytes)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Content-addressed: the bytes must hash to their name.
pub fn verify(hash: &str, bytes: &[u8]) -> bool {
    hex(&Sha256::digest(bytes)) == hash
}

/// The registered handler: the work runs on the async runtime, never the UI thread.
pub fn handle(
    ctx: UriSchemeContext<'_, Wry>,
    req: tauri::http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    let path = req.uri().path().to_string();
    tauri::async_runtime::spawn(async move {
        responder.respond(respond(&app, &path).await);
    });
}

async fn respond(app: &AppHandle, path: &str) -> Response<Vec<u8>> {
    // the window exists a moment before Core does (setup builds it first)
    let Some(core) = app.try_state::<Core>() else {
        return status(StatusCode::SERVICE_UNAVAILABLE);
    };
    let session = core.media_session();
    let alive = session.as_ref().map(|s| s.alive.clone());
    match serve(session, path).await {
        Ok(bytes) => Response::builder()
            .header(header::CONTENT_TYPE, "image/webp")
            .header(header::CACHE_CONTROL, "max-age=31536000, immutable")
            .body(bytes)
            .expect("static headers"),
        Err(code) => {
            // only while the asking session is still current: a 401 because it ended (or for an
            // old one) must not sign out whoever is signed in now
            if code == StatusCode::UNAUTHORIZED && alive.is_some_and(|a| a.load(Ordering::SeqCst)) {
                // the server refused our token: the session is dead, same as any other 401
                let _ = core.check::<()>(app, Err(ApiError::Unauthorized));
            }
            status(code)
        }
    }
}

fn status(code: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(code)
        .body(Vec::new())
        .expect("status only")
}

/// The image behind `path`: from this session's cache, else fetched, checked and cached. Signed
/// out serves nothing, not even what's cached.
pub async fn serve(session: Option<Session>, path: &str) -> Result<Vec<u8>, StatusCode> {
    let (hash, small) = parse_path(path).ok_or(StatusCode::NOT_FOUND)?;
    let check = |bytes: &[u8]| {
        if small {
            verify_small(hash, bytes)
        } else {
            verify(hash, bytes)
        }
    };
    let Session {
        api,
        token,
        cache,
        alive,
    } = session.ok_or(StatusCode::UNAUTHORIZED)?;
    // A session that ended meanwhile gets nothing: the webview was told to forget its images.
    let ended = || !alive.load(Ordering::SeqCst);
    let file = cache.map(|scope| cache_path(&scope, hash, small));
    // checked on the way out too: a cache file that went bad is fetched again
    if let Some(file) = &file
        && let Ok(bytes) = tokio::fs::read(file).await
        && check(&bytes)
    {
        return if ended() {
            Err(StatusCode::UNAUTHORIZED)
        } else {
            Ok(bytes)
        };
    }
    let fetched = if small {
        api.media_small(&token, hash).await
    } else {
        api.media(&token, hash).await
    };
    let bytes = match fetched {
        Ok(b) => b,
        Err(ApiError::Unauthorized) => return Err(StatusCode::UNAUTHORIZED),
        Err(ApiError::Rejected(_) | ApiError::Forbidden(_)) => return Err(StatusCode::NOT_FOUND),
        Err(_) => return Err(StatusCode::BAD_GATEWAY),
    };
    if !check(&bytes) {
        tracing::warn!(
            hash,
            small,
            "media: the server's bytes don't match their hash"
        );
        return Err(StatusCode::BAD_GATEWAY);
    }
    keep(file.as_deref(), bytes, ended).await
}

/// Fetched bytes: cached and returned, unless the session ended before or while storing them.
async fn keep(
    file: Option<&Path>,
    bytes: Vec<u8>,
    ended: impl Fn() -> bool,
) -> Result<Vec<u8>, StatusCode> {
    if ended() {
        return Err(StatusCode::UNAUTHORIZED);
    }
    if let Some(file) = file
        && let Err(e) = store(file, &bytes).await
    {
        tracing::warn!(error = %e, "media: caching failed");
    }
    if ended() {
        // signed out while storing: the scope may have been deleted before this file landed
        if let Some(file) = file {
            let _ = tokio::fs::remove_file(file).await;
        }
        return Err(StatusCode::UNAUTHORIZED);
    }
    Ok(bytes)
}

/// Signed out: the webview drops its HTTP and memory caches, so an image this session loaded
/// (served `immutable`) isn't shown again without the core being asked. Only the caches:
/// `clear_all_browsing_data` would also wipe localStorage, i.e. this machine's audio and other
/// settings. Asynchronous: it returns before the webview has finished.
pub fn clear_webview_cache(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    #[cfg(target_os = "linux")]
    let sent = win.with_webview(|wv| {
        use webkit2gtk::{
            WebContextExt, WebViewExt, WebsiteDataManagerExtManual, WebsiteDataTypes, gio, glib,
        };
        let Some(data) = wv.inner().context().and_then(|c| c.website_data_manager()) else {
            tracing::warn!("webview cache: no data manager");
            return;
        };
        data.clear(
            WebsiteDataTypes::MEMORY_CACHE | WebsiteDataTypes::DISK_CACHE,
            glib::TimeSpan::from_seconds(0),
            None::<&gio::Cancellable>,
            |r| match r {
                Ok(()) => tracing::info!("webview cache cleared"),
                Err(e) => tracing::warn!(error = %e, "webview cache not cleared"),
            },
        );
    });
    #[cfg(windows)]
    let sent = win.with_webview(|wv| {
        use webview2_com::ClearBrowsingDataCompletedHandler;
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE, ICoreWebView2_13, ICoreWebView2Profile2,
        };
        use windows_core::Interface;
        let done = ClearBrowsingDataCompletedHandler::create(Box::new(|r| {
            match r {
                Ok(()) => tracing::info!("webview cache cleared"),
                Err(e) => tracing::warn!(error = %e, "webview cache not cleared"),
            }
            Ok(())
        }));
        // SAFETY: plain COM calls on the webview's own thread (with_webview runs us there).
        let asked = unsafe {
            wv.controller()
                .CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_13>())
                .and_then(|v13| v13.Profile())
                .and_then(|p| p.cast::<ICoreWebView2Profile2>())
                .and_then(|p| {
                    p.ClearBrowsingData(COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE, &done)
                })
        };
        if let Err(e) = asked {
            // ICoreWebView2Profile2 needs WebView2 Runtime 108+
            tracing::warn!(error = %e, "webview cache not cleared");
        }
    });
    #[cfg(not(any(target_os = "linux", windows)))]
    let sent: tauri::Result<()> = Ok(());
    if let Err(e) = sent {
        tracing::warn!(error = %e, "webview cache: webview unavailable");
    }
}

/// Written aside, then renamed: a reader never sees half a file.
/// The image types a quote line takes: the image picker's own list (PNG, JPEG, GIF, WebP).
pub const IMAGE_EXTENSIONS: [&str; 5] = ["png", "jpg", "jpeg", "gif", "webp"];
/// The server's limit on an uploaded image (`media::process::MAX_INPUT`).
pub const MAX_IMAGE_BYTES: u64 = 2 * 1024 * 1024;
/// The server's own words for a file it can't take as an image.
pub const NOT_AN_IMAGE: &str = "that isn't a supported image: use PNG, JPEG, GIF or WebP";
pub const UNREADABLE_IMAGE: &str = "Pulse couldn't read that file.";

fn is_image_name(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| IMAGE_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Several files dropped at once: the first that is an image by name (as a paste or a drop in a
/// browser takes the first image file), if any.
pub fn first_image(paths: &[PathBuf]) -> Option<&Path> {
    paths
        .iter()
        .map(PathBuf::as_path)
        .find(|p| is_image_name(p))
}

/// A file dropped on a quote line (the webview gets only its path, so the core reads it). Only an
/// image by name, and no bigger than the server takes: anything larger is refused unread, in the
/// words the upload itself would use.
pub fn read_quote_image(path: &Path) -> Result<Vec<u8>, ApiError> {
    use std::io::Read;
    if !is_image_name(path) {
        return Err(ApiError::Rejected(NOT_AN_IMAGE.into()));
    }
    let unreadable = || ApiError::Rejected(UNREADABLE_IMAGE.into());
    if !path.is_absolute() || !path.is_file() {
        return Err(unreadable());
    }
    let file = std::fs::File::open(path).map_err(|_| unreadable())?;
    let mut bytes = Vec::new();
    // bounded: a file that grew past the limit after it was checked is still not read whole
    file.take(MAX_IMAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| unreadable())?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(ApiError::Rejected(crate::api::TOO_BIG.into()));
    }
    Ok(bytes)
}

pub(crate) async fn store(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = file.parent().expect("sharded path");
    tokio::fs::create_dir_all(dir).await?;
    let tmp = dir.join(format!(".{}.tmp", rand::random::<u64>()));
    tokio::fs::write(&tmp, bytes).await?;
    let renamed = tokio::fs::rename(&tmp, file).await;
    if renamed.is_err() {
        let _ = tokio::fs::remove_file(&tmp).await;
    }
    renamed
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use pulse_server::testing;

    const HASH: &str = "ab0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd";

    fn session(api: &Api, token: &str, cache: Option<&Path>) -> Option<Session> {
        Some(Session {
            api: api.clone(),
            token: token.into(),
            cache: cache.map(Path::to_path_buf),
            alive: Arc::new(AtomicBool::new(true)),
        })
    }

    // A file dropped on a quote line: the core reads it (the webview only gets its path).
    #[test]
    fn a_dropped_image_is_read_whole() {
        let dir = tempfile::tempdir().unwrap();
        let png = dir.path().join("cat.png");
        std::fs::write(&png, PNG).unwrap();
        assert_eq!(read_quote_image(&png).unwrap(), PNG);
        let jpg = dir.path().join("CAT.JPEG");
        std::fs::write(&jpg, b"jpeg bytes").unwrap();
        assert_eq!(read_quote_image(&jpg).unwrap(), b"jpeg bytes");
    }

    #[test]
    fn of_several_dropped_files_the_first_image_is_taken() {
        let p = |s: &str| PathBuf::from(s);
        let dropped = [p("/x/notes.txt"), p("/x/cat.PNG"), p("/x/dog.png")];
        assert_eq!(first_image(&dropped), Some(p("/x/cat.PNG").as_path()));
        assert_eq!(first_image(&[p("/x/notes.txt"), p("/x/clip.mp4")]), None);
        assert_eq!(first_image(&[]), None);
    }

    #[test]
    fn a_dropped_file_that_isnt_an_image_says_so() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["notes.txt", "clip.mp4", "no-extension", "cat.png.exe"] {
            let f = dir.path().join(name);
            std::fs::write(&f, b"x").unwrap();
            assert_eq!(
                read_quote_image(&f).unwrap_err().to_string(),
                NOT_AN_IMAGE,
                "{name}"
            );
        }
    }

    #[test]
    fn a_dropped_image_over_the_limit_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("big.png");
        std::fs::write(&f, vec![0u8; MAX_IMAGE_BYTES as usize + 1]).unwrap();
        assert_eq!(
            read_quote_image(&f).unwrap_err().to_string(),
            crate::api::TOO_BIG
        );
        let ok = dir.path().join("edge.png");
        std::fs::write(&ok, vec![0u8; MAX_IMAGE_BYTES as usize]).unwrap();
        assert_eq!(
            read_quote_image(&ok).unwrap().len(),
            MAX_IMAGE_BYTES as usize
        );
    }

    #[test]
    fn a_missing_relative_or_folder_path_is_unreadable() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("pics.png");
        std::fs::create_dir(&folder).unwrap();
        for p in [
            dir.path().join("gone.png"),
            PathBuf::from("cat.png"),
            folder,
        ] {
            assert_eq!(
                read_quote_image(&p).unwrap_err().to_string(),
                UNREADABLE_IMAGE,
                "{}",
                p.display()
            );
        }
    }

    #[test]
    fn parses_only_hex_hashes() {
        assert_eq!(parse_path(&format!("/{HASH}")), Some((HASH, false)));
        assert_eq!(parse_path(&format!("/{HASH}/96")), Some((HASH, true)));
        assert_eq!(parse_path(&format!("/{HASH}/64")), None);
        assert_eq!(parse_path(&format!("/{HASH}/96/")), None);
        assert_eq!(parse_path(&format!("/{}/96", &HASH[1..])), None);
        assert_eq!(parse_path(HASH), None, "the path starts with a slash");
        assert_eq!(parse_path(&format!("/{}", HASH.to_uppercase())), None);
        assert_eq!(parse_path(&format!("/{}", &HASH[1..])), None);
        assert_eq!(parse_path(&format!("/{HASH}0")), None);
        assert_eq!(parse_path(&format!("/../{}", &HASH[3..])), None);
        assert_eq!(parse_path(&format!("/{HASH}/x")), None);
        assert_eq!(parse_path("/"), None);
    }

    #[test]
    fn cache_path_is_sharded() {
        let scope = Path::new("scope");
        assert_eq!(
            cache_path(scope, HASH, false),
            scope.join("ab").join(format!("{HASH}.webp"))
        );
        assert_eq!(
            cache_path(scope, HASH, true),
            scope.join("ab").join(format!("{HASH}.96.webp"))
        );
    }

    #[test]
    fn each_account_on_each_server_has_its_own_scope() {
        let root = Path::new("media");
        let alex: UserId = "01J0000000000000000000000A".parse().unwrap();
        let sam: UserId = "01J0000000000000000000000B".parse().unwrap();
        let here = scope_dir(root, "https://pulse.example.com", &alex);
        assert_eq!(here.parent(), Some(root));
        assert!(is_hash(&here.file_name().unwrap().to_string_lossy()));
        assert_ne!(here, scope_dir(root, "https://pulse.example.com", &sam));
        assert_ne!(here, scope_dir(root, "https://other.example.com", &alex));
        assert_ne!(
            here,
            scope_dir(root, "https://pulse.example.com:8443", &alex)
        );
        assert_ne!(here, scope_dir(root, "https://pulse.example.com/b", &alex));
        for same in [
            "https://pulse.example.com/",
            "HTTPS://Pulse.Example.COM",
            "https://pulse.example.com:443",
        ] {
            assert_eq!(here, scope_dir(root, same, &alex), "{same}");
        }
    }

    #[test]
    fn rejects_bytes_that_dont_match_hash() {
        // sha256("abc")
        let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(verify(abc, b"abc"));
        assert!(!verify(abc, b"abd"));
        assert!(!verify(HASH, b"abc"));
    }

    /// 1×1 transparent PNG.
    pub(crate) const PNG: &[u8] = &[
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f,
        0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0xda, 0x63, 0x64,
        0x60, 0xf8, 0x5f, 0x0f, 0x00, 0x02, 0x87, 0x01, 0x80, 0xeb, 0x47, 0xba, 0x92, 0x00, 0x00,
        0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ];

    #[tokio::test]
    async fn signed_out_serves_nothing_even_when_cached() {
        let dir = tempfile::tempdir().unwrap();
        let file = cache_path(dir.path(), HASH, false);
        store(&file, b"cached").await.unwrap();
        assert_eq!(
            serve(None, &format!("/{HASH}")).await,
            Err(StatusCode::UNAUTHORIZED)
        );
        assert_eq!(serve(None, "/nope").await, Err(StatusCode::NOT_FOUND));
    }

    #[tokio::test]
    async fn fetches_once_then_serves_from_the_cache() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let info = api.upload_emoji_media(&token, PNG.to_vec()).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = format!("/{}", info.hash);

        let first = serve(session(&api, &token, Some(dir.path())), &path)
            .await
            .unwrap();
        assert!(verify(&info.hash, &first));
        assert!(cache_path(dir.path(), &info.hash, false).exists());

        // the server is gone: the cache answers
        let offline = Api::new("http://localhost:9");
        let again = serve(session(&offline, &token, Some(dir.path())), &path)
            .await
            .unwrap();
        assert_eq!(again, first);

        // a hash nobody stored, with nothing reachable: a gateway error, not a crash
        assert_eq!(
            serve(
                session(&offline, "t", Some(dir.path())),
                &format!("/{HASH}")
            )
            .await,
            Err(StatusCode::BAD_GATEWAY)
        );
    }

    #[tokio::test]
    async fn an_avatars_small_copy_is_fetched_cached_and_kept_apart() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let mut png = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(300, 200, image::Rgba([20, 120, 200, 255]))
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let info = api
            .upload_profile_media(
                &token,
                crate::api::ProfileMediaKind::Avatar,
                png.into_inner(),
                None,
            )
            .await
            .unwrap();
        let dir = tempfile::tempdir().unwrap();
        let dims = |b: &[u8]| {
            let i = image::load_from_memory(b).unwrap();
            (i.width(), i.height())
        };

        let small = serve(
            session(&api, &token, Some(dir.path())),
            &format!("/{}/96", info.hash),
        )
        .await
        .unwrap();
        assert_eq!(dims(&small), (96, 96));
        assert!(verify_small(&info.hash, &small) && !verify(&info.hash, &small));
        assert!(cache_path(dir.path(), &info.hash, true).exists());
        // the full picture is its own file, still checked against its hash
        assert!(!cache_path(dir.path(), &info.hash, false).exists());
        let full = serve(
            session(&api, &token, Some(dir.path())),
            &format!("/{}", info.hash),
        )
        .await
        .unwrap();
        assert_eq!(dims(&full), (256, 256));

        // offline, the cache answers the small one
        let offline = Api::new("http://localhost:9");
        let again = serve(
            session(&offline, &token, Some(dir.path())),
            &format!("/{}/96", info.hash),
        )
        .await
        .unwrap();
        assert_eq!(again, small);
    }

    #[test]
    fn a_small_copy_must_be_a_whole_webp_or_the_original() {
        let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert!(verify_small(abc, b"abc"), "the original passes");
        let mut webp = b"RIFF\x04\x00\x00\x00WEBP".to_vec();
        assert!(verify_small(HASH, &webp));
        webp.push(0);
        assert!(!verify_small(HASH, &webp), "longer than its header says");
        assert!(!verify_small(HASH, &webp[..11]), "cut short");
        assert!(!verify_small(HASH, b"RIFF\x04\x00\x00\x00WAVE"));
        assert!(!verify_small(HASH, b""));
    }

    #[tokio::test]
    async fn another_account_or_server_fetches_for_itself() {
        let app = testing::spawn().await;
        let base = format!("http://{}", app.addr);
        let (alex_id, alex) = testing::register(&app, "alex").await;
        let (sam_id, sam) = testing::register(&app, "sam").await;
        let api = Api::new(&base);
        let info = api.upload_emoji_media(&alex, PNG.to_vec()).await.unwrap();
        let path = format!("/{}", info.hash);
        let root = tempfile::tempdir().unwrap();
        let alex_here = scope_dir(root.path(), &base, &alex_id);
        let sam_here = scope_dir(root.path(), &base, &sam_id);
        let alex_elsewhere = scope_dir(root.path(), "https://other.example.com", &alex_id);
        serve(session(&api, &alex, Some(&alex_here)), &path)
            .await
            .unwrap();

        // sam's cache doesn't have it: with the server gone there is nothing to serve
        let offline = Api::new("http://localhost:9");
        assert_eq!(
            serve(session(&offline, &sam, Some(&sam_here)), &path).await,
            Err(StatusCode::BAD_GATEWAY)
        );
        // ...and the fetch is sam's own, checked by the server
        assert_eq!(
            serve(session(&api, "garbage", Some(&sam_here)), &path).await,
            Err(StatusCode::UNAUTHORIZED)
        );
        assert!(!cache_path(&sam_here, &info.hash, false).exists());
        let bytes = serve(session(&api, &sam, Some(&sam_here)), &path)
            .await
            .unwrap();
        assert!(verify(&info.hash, &bytes));
        assert!(cache_path(&sam_here, &info.hash, false).exists());

        // the same account on another server starts empty too
        assert_eq!(
            serve(session(&offline, &alex, Some(&alex_elsewhere)), &path).await,
            Err(StatusCode::BAD_GATEWAY)
        );
    }

    #[tokio::test]
    async fn before_we_know_who_it_is_it_still_serves() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let info = api.upload_emoji_media(&token, PNG.to_vec()).await.unwrap();
        let bytes = serve(session(&api, &token, None), &format!("/{}", info.hash))
            .await
            .unwrap();
        assert!(verify(&info.hash, &bytes));
    }

    #[tokio::test]
    async fn an_ended_session_neither_serves_nor_stores() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let info = api.upload_emoji_media(&token, PNG.to_vec()).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = format!("/{}", info.hash);
        let ended = |api: &Api| {
            let s = session(api, &token, Some(dir.path())).unwrap();
            s.alive.store(false, Ordering::SeqCst);
            Some(s)
        };
        // fetched after the sign-out: not cached, not handed to the webview
        assert_eq!(
            serve(ended(&api), &path).await,
            Err(StatusCode::UNAUTHORIZED)
        );
        assert!(!cache_path(dir.path(), &info.hash, false).exists());
        // nor is what it had cached
        serve(session(&api, &token, Some(dir.path())), &path)
            .await
            .unwrap();
        assert_eq!(
            serve(ended(&api), &path).await,
            Err(StatusCode::UNAUTHORIZED)
        );
    }

    #[tokio::test]
    async fn signed_out_while_storing_takes_the_file_back() {
        let dir = tempfile::tempdir().unwrap();
        let file = cache_path(dir.path(), HASH, false);
        // alive at the first check, ended by the second (after the store)
        let checks = std::cell::Cell::new(0);
        let ended = || {
            checks.set(checks.get() + 1);
            checks.get() > 1
        };
        assert_eq!(
            keep(Some(&file), b"bytes".to_vec(), ended).await,
            Err(StatusCode::UNAUTHORIZED)
        );
        assert_eq!(checks.get(), 2);
        assert!(!file.exists());
        // still alive: kept and returned
        assert_eq!(
            keep(Some(&file), b"bytes".to_vec(), || false).await,
            Ok(b"bytes".to_vec())
        );
        assert!(file.exists());
    }

    #[tokio::test]
    async fn unknown_hash_is_404_and_a_dead_token_401() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let dir = tempfile::tempdir().unwrap();
        let path = format!("/{HASH}");
        assert_eq!(
            serve(session(&api, &token, Some(dir.path())), &path).await,
            Err(StatusCode::NOT_FOUND)
        );
        assert_eq!(
            serve(session(&api, "garbage", Some(dir.path())), &path).await,
            Err(StatusCode::UNAUTHORIZED)
        );
    }

    #[tokio::test]
    async fn a_bad_cache_file_is_fetched_again() {
        let app = testing::spawn().await;
        let (_, token) = testing::register(&app, "alex").await;
        let api = Api::new(&format!("http://{}", app.addr));
        let info = api.upload_emoji_media(&token, PNG.to_vec()).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let file = cache_path(dir.path(), &info.hash, false);
        store(&file, b"truncated").await.unwrap();
        let bytes = serve(
            session(&api, &token, Some(dir.path())),
            &format!("/{}", info.hash),
        )
        .await
        .unwrap();
        assert!(verify(&info.hash, &bytes));
        assert_eq!(std::fs::read(&file).unwrap(), bytes);
    }
}
