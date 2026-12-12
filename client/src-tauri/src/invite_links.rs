//! `pulse://invite/<code>` links (#476): the invite page's "Open in Pulse". And `pulse://build/<channel>/<message>`
//! links (#621): a build's Copy link, which opens its page.
//!
//! The scheme is registered for the user at startup on Windows (`tauri-plugin-deep-link`), and a second launch hands
//! its link to the running app (`tauri-plugin-single-instance`'s `deep-link` feature). Only `pulse://invite/<code>`
//! with a plain code is acted on, and only by telling the UI (the `invite-link` event, or `take_invite_link` for a
//! link that started the app before the UI listened), which shows the invite's card: nothing joins on its own.

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, State};

/// A link that arrived before the UI took it.
#[derive(Default)]
pub struct Pending(Mutex<Option<String>>);

/// A build link that arrived before the UI took it (#621): `<channel>/<message>`.
#[derive(Default)]
pub struct PendingBuild(Mutex<Option<String>>);

/// An id in a link: letters and digits (a ULID), at most 32.
fn plain_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 32 && s.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// A build link's `<channel>/<message>`, if `url` is exactly `pulse://build/<channel>/<message>` (#621).
pub fn build_in(url: &str) -> Option<String> {
    let rest = url.strip_prefix("pulse://build/")?.trim_end_matches('/');
    let (channel, message) = rest.split_once('/')?;
    (plain_id(channel) && plain_id(message)).then(|| format!("{channel}/{message}"))
}

/// The invite code in `url`, if it's exactly `pulse://invite/<code>` (letters and digits, at most 32).
pub fn code_in(url: &str) -> Option<String> {
    let rest = url.strip_prefix("pulse://invite/")?;
    let code = rest.trim_end_matches('/');
    plain_id(code).then(|| code.to_string())
}

/// Act on links that opened the app: the newest invite among them, and the newest build, are kept for the UI and
/// announced.
pub fn opened(app: &AppHandle, urls: impl IntoIterator<Item = String>) {
    let urls: Vec<String> = urls.into_iter().collect();
    if let Some(build) = urls.iter().filter_map(|u| build_in(u)).last() {
        tracing::info!("build link opened");
        if let Some(p) = app.try_state::<PendingBuild>() {
            *p.0.lock().unwrap() = Some(build.clone());
        }
        let _ = app.emit_to("main", "build-link", build);
        crate::bring_to_front(app);
    }
    let Some(code) = urls.iter().filter_map(|u| code_in(u)).last() else {
        return;
    };
    tracing::info!("invite link opened");
    if let Some(p) = app.try_state::<Pending>() {
        *p.0.lock().unwrap() = Some(code.clone());
    }
    let _ = app.emit_to("main", "invite-link", code);
    crate::bring_to_front(app);
}

/// The invite link that opened the app, once (the UI asks when it starts listening).
#[tauri::command]
pub fn take_invite_link(pending: State<'_, Pending>) -> Option<String> {
    pending.0.lock().unwrap().take()
}

/// The build link that opened the app, once (#621).
#[tauri::command]
pub fn take_build_link(pending: State<'_, PendingBuild>) -> Option<String> {
    pending.0.lock().unwrap().take()
}

#[cfg(test)]
mod tests {
    use super::{build_in, code_in};

    #[test]
    fn a_build_link_is_a_channel_and_a_message() {
        assert_eq!(
            build_in("pulse://build/01JCHANNEL0000000000000000/01JMESSAGE0000000000000000")
                .as_deref(),
            Some("01JCHANNEL0000000000000000/01JMESSAGE0000000000000000")
        );
        assert_eq!(build_in("pulse://build/C1/M1/").as_deref(), Some("C1/M1"));
        for bad in [
            "pulse://build/",
            "pulse://build/C1",
            "pulse://build/C1/",
            "pulse://build//M1",
            "pulse://build/C1/M1/extra",
            "pulse://build/C1/M1?x=1",
            "pulse://build/../M1",
            "pulse://invite/abc",
        ] {
            assert_eq!(build_in(bad), None, "{bad}");
        }
        assert_eq!(
            build_in(&format!("pulse://build/C1/{}", "a".repeat(33))),
            None
        );
    }

    #[test]
    fn only_a_plain_invite_code_is_taken() {
        assert_eq!(
            code_in("pulse://invite/abcDEF2345"),
            Some("abcDEF2345".into())
        );
        assert_eq!(
            code_in("pulse://invite/abcDEF2345/"),
            Some("abcDEF2345".into())
        );
        for bad in [
            "pulse://invite/",
            "pulse://invite/abc?join=1",
            "pulse://invite/../settings",
            "pulse://join/abcDEF2345",
            "https://evil.example/invite/abcDEF2345",
            "pulse://invite/abc def",
            &format!("pulse://invite/{}", "a".repeat(33)),
        ] {
            assert_eq!(code_in(bad), None, "{bad}");
        }
    }
}
