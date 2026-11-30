//! Keybinds: which key combination does what. Stored per profile as W3C key codes ("KeyM", "F13"):
//! the physical key, so a bind survives a keyboard layout switch. Windows listens for them globally
//! (hotkeys.rs); on Linux the compositor binds the CLI instead (ipc.rs). A master switch turns the
//! Windows listening off entirely (no hooks at all); it's stored beside the binds.

use std::path::Path;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Bind {
    pub code: String,
    #[serde(default)]
    pub ctrl: bool,
    #[serde(default)]
    pub shift: bool,
    #[serde(default)]
    pub alt: bool,
    #[serde(default)]
    pub meta: bool,
}

/// What can be bound; `None` = unbound. Nothing is bound by default: everyone picks their own.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Keybinds {
    pub toggle_mute: Option<Bind>,
    pub toggle_deafen: Option<Bind>,
    /// Bring Pulse up and open the quick switcher (#319). Unbound by default like the others.
    #[serde(default)]
    pub quick_switch: Option<Bind>,
    /// Leave the call you're in (#72), as the call panel's hang-up button does. Unbound by default.
    #[serde(default)]
    pub leave_call: Option<Bind>,
    /// Go Live (#72): bring Pulse up and open the screen picker, as the call panel's Go Live does. Unbound by
    /// default.
    #[serde(default)]
    pub go_live: Option<Bind>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Action {
    ToggleMute,
    ToggleDeafen,
    QuickSwitch,
    LeaveCall,
    GoLive,
}

impl Action {
    pub fn label(self) -> &'static str {
        match self {
            Self::ToggleMute => "Toggle mute",
            Self::ToggleDeafen => "Toggle deafen",
            Self::QuickSwitch => "Open quick switcher",
            Self::LeaveCall => "Leave call",
            Self::GoLive => "Go Live",
        }
    }

    pub fn command(self) -> crate::ipc::Command {
        match self {
            Self::ToggleMute => crate::ipc::Command::ToggleMute,
            Self::ToggleDeafen => crate::ipc::Command::ToggleDeafen,
            Self::QuickSwitch => crate::ipc::Command::QuickSwitch,
            Self::LeaveCall => crate::ipc::Command::LeaveCall,
            Self::GoLive => crate::ipc::Command::GoLive,
        }
    }

    /// Every action, in the order the settings pane lists them (an earlier one keeps a shared bind).
    pub const ALL: [Action; 5] = [
        Self::ToggleMute,
        Self::ToggleDeafen,
        Self::QuickSwitch,
        Self::LeaveCall,
        Self::GoLive,
    ];
}

impl Keybinds {
    /// Each bound action with its bind.
    pub fn bound(&self) -> Vec<(Action, &Bind)> {
        Action::ALL
            .into_iter()
            .filter_map(|a| self.get(a).as_ref().map(|b| (a, b)))
            .collect()
    }

    /// Whether any bind uses a mouse button (Mouse3/4/5): only then is the mouse hook installed
    /// (#705, `hookwatch::mouse_hook_wanted`).
    pub fn uses_mouse(&self) -> bool {
        self.bound()
            .iter()
            .any(|(_, b)| crate::bindmatch::MOUSE_CODES.contains(&b.code.as_str()))
    }

    pub fn get(&self, a: Action) -> &Option<Bind> {
        match a {
            Action::ToggleMute => &self.toggle_mute,
            Action::ToggleDeafen => &self.toggle_deafen,
            Action::QuickSwitch => &self.quick_switch,
            Action::LeaveCall => &self.leave_call,
            Action::GoLive => &self.go_live,
        }
    }

    fn slot(&mut self, a: Action) -> &mut Option<Bind> {
        match a {
            Action::ToggleMute => &mut self.toggle_mute,
            Action::ToggleDeafen => &mut self.toggle_deafen,
            Action::QuickSwitch => &mut self.quick_switch,
            Action::LeaveCall => &mut self.leave_call,
            Action::GoLive => &mut self.go_live,
        }
    }
}

/// The lone-modifier keys and how they read on their own.
const MODIFIERS: [(&str, &str); 8] = [
    ("ControlLeft", "Left Ctrl"),
    ("ControlRight", "Right Ctrl"),
    ("ShiftLeft", "Left Shift"),
    ("ShiftRight", "Right Shift"),
    ("AltLeft", "Left Alt"),
    ("AltRight", "Right Alt"),
    ("MetaLeft", "Left Win"),
    ("MetaRight", "Right Win"),
];

impl Bind {
    /// A lone modifier doesn't also need itself held: Right Ctrl recorded as "Ctrl + Right Ctrl"
    /// becomes plain Right Ctrl.
    pub fn normalized(mut self) -> Bind {
        match self.code.trim_end_matches("Left").trim_end_matches("Right") {
            "Control" => self.ctrl = false,
            "Shift" => self.shift = false,
            "Alt" => self.alt = false,
            "Meta" => self.meta = false,
            _ => {}
        }
        self
    }
}

impl Keybinds {
    fn normalized(mut self) -> Keybinds {
        for a in Action::ALL {
            let slot = self.slot(a);
            *slot = slot.take().map(Bind::normalized);
        }
        self
    }
}

/// "Ctrl+Shift+M", "Right Ctrl", "Mouse 3": for messages (the UI has its own, richer labels).
pub fn label(b: &Bind) -> String {
    let key = if let Some((_, name)) = MODIFIERS.iter().find(|(c, _)| *c == b.code) {
        (*name).to_string()
    } else if let Some(n) = b.code.strip_prefix("Mouse") {
        format!("Mouse {n}")
    } else {
        b.code
            .strip_prefix("Key")
            .or_else(|| b.code.strip_prefix("Digit"))
            .unwrap_or(&b.code)
            .to_string()
    };
    let mut parts = Vec::new();
    if b.ctrl {
        parts.push("Ctrl".to_string());
    }
    if b.shift {
        parts.push("Shift".to_string());
    }
    if b.alt {
        parts.push("Alt".to_string());
    }
    if b.meta {
        parts.push("Win".to_string());
    }
    parts.push(key);
    parts.join("+")
}

/// Why `binds` can't be used, if anything. Binds pass through (the key keeps working in every
/// app), so nearly anything goes: only Esc (it cancels recording) and left/right click are out.
pub fn validate(binds: &Keybinds) -> Result<(), String> {
    let bound = binds.bound();
    for (action, b) in &bound {
        let (name, key) = (action.label(), label(b));
        match b.code.as_str() {
            "" => return Err(format!("{name}: add a key")),
            "Escape" => return Err(format!("{name}: Esc is used to cancel; pick another key")),
            "Mouse1" | "Mouse2" => {
                return Err(format!("{name}: left and right click can't be binds"));
            }
            code if !crate::bindmatch::is_known(code) => {
                return Err(format!("{name}: {key} isn't a key Pulse knows"));
            }
            _ => {}
        }
    }
    for (i, (a, x)) in bound.iter().enumerate() {
        if let Some((b, _)) = bound[i + 1..].iter().find(|(_, y)| y == x) {
            return Err(format!(
                "{} can't be both {} and {}",
                label(x),
                a.label().to_lowercase(),
                b.label().to_lowercase()
            ));
        }
    }
    Ok(())
}

const FILE: &str = "keybinds.json";

/// What `keybinds.json` holds: the binds and, beside them, the master switch. Missing (a file from
/// before the switch) means on; an older Pulse ignores the extra field.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Saved {
    #[serde(flatten)]
    pub binds: Keybinds,
    /// Global binds on: on Windows, keyboard and mouse hooks run to match them (only while
    /// something is bound: nothing bound, no hooks either). Off: no hooks.
    #[serde(default = "on")]
    pub enabled: bool,
}

fn on() -> bool {
    true
}

impl Default for Saved {
    fn default() -> Self {
        Self {
            binds: Keybinds::default(),
            enabled: true,
        }
    }
}

impl From<Keybinds> for Saved {
    fn from(binds: Keybinds) -> Self {
        Self {
            binds,
            enabled: true,
        }
    }
}

/// The profile's binds (none if nothing is saved yet or the file is unusable) and the switch (on
/// unless the file says off).
pub fn load(dir: &Path) -> Saved {
    let Ok(text) = std::fs::read_to_string(dir.join(FILE)) else {
        return Saved::default();
    };
    let saved = match serde_json::from_str::<Saved>(&text) {
        Ok(s) => s,
        Err(e) => {
            tracing::warn!(error = %e, "keybinds file unreadable; nothing bound");
            return Saved::default();
        }
    };
    Saved {
        binds: usable(saved.binds.normalized()),
        enabled: saved.enabled,
    }
}

/// `k` minus any bind this version can't use.
fn usable(mut k: Keybinds) -> Keybinds {
    let mut out = Keybinds::default();
    for a in Action::ALL {
        let Some(b) = k.slot(a).take() else { continue };
        // a bind this version can't use drops only itself (v1 allowed keys v2 doesn't know), and two
        // actions on one bind: the earlier keeps it
        let mut with = out.clone();
        *with.slot(a) = Some(b);
        match validate(&with) {
            Ok(()) => out = with,
            Err(e) => tracing::warn!(error = %e, "keybind dropped"),
        }
    }
    out
}

pub fn save(dir: &Path, saved: &Saved) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let json = serde_json::to_string_pretty(saved).map_err(std::io::Error::other)?;
    // write then rename: a crash mid-write can't leave a half file (which would reset the binds)
    let tmp = dir.join(format!("{FILE}.tmp"));
    std::fs::write(&tmp, json)?;
    std::fs::rename(tmp, dir.join(FILE))
}

/// The profile's binds and switch, as the app is using them.
pub struct Store {
    dir: std::path::PathBuf,
    /// Held across a save, so two settings changes can't interleave their file writes.
    saved: std::sync::Mutex<Saved>,
    /// Why binds aren't working (the Windows key hooks couldn't start), if they aren't.
    problems: std::sync::Mutex<Vec<String>>,
}

impl Store {
    pub fn load(dir: &Path) -> Self {
        Self {
            dir: dir.to_path_buf(),
            saved: std::sync::Mutex::new(load(dir)),
            problems: Default::default(),
        }
    }

    pub fn set_problems(&self, problems: Vec<String>) {
        *self.problems.lock().unwrap_or_else(|e| e.into_inner()) = problems;
    }

    /// What the settings pane shows: the binds, what's wrong with them, and whether the user has
    /// ever chosen (if not, the app nudges them to).
    pub fn applied(&self) -> Applied {
        let saved = self.get();
        Applied {
            binds: saved.binds,
            enabled: saved.enabled,
            problems: self
                .problems
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone(),
            chosen: self.dir.join(FILE).exists(),
        }
    }

    pub fn get(&self) -> Saved {
        self.lock().clone()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Saved> {
        self.saved.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// What a settings change did: the binds now in use, and why they aren't working, if they aren't.
#[derive(Serialize)]
pub struct Applied {
    pub binds: Keybinds,
    /// The master switch (off: no global listening at all).
    pub enabled: bool,
    pub problems: Vec<String>,
    pub chosen: bool,
}

#[tauri::command]
pub fn get_keybinds(store: tauri::State<'_, Store>) -> Applied {
    // the hooks may have failed (or recovered) since the last change: ask, don't remember
    store.set_problems(crate::hotkeys::problems());
    store.applied()
}

/// Validate, save and use `binds`. An invalid set is refused (nothing changes).
#[tauri::command]
pub fn set_keybinds(
    app: tauri::AppHandle,
    store: tauri::State<'_, Store>,
    binds: Keybinds,
) -> Result<Applied, String> {
    let binds = binds.normalized();
    validate(&binds)?;
    let problems = {
        let mut saved = store.lock();
        let next = Saved {
            binds,
            enabled: saved.enabled,
        };
        save(&store.dir, &next).map_err(|e| format!("couldn't save keybinds: {e}"))?;
        let problems = crate::hotkeys::apply(&app, &next.binds);
        *saved = next;
        problems
    };
    tracing::info!(?problems, "keybinds changed");
    store.set_problems(problems);
    Ok(store.applied())
}

/// The master switch: save it, then add or remove the Windows hooks to match. Under the store's
/// lock, so concurrent calls reach the hooks in the order they reached the file.
#[tauri::command]
pub fn set_keybinds_enabled(
    app: tauri::AppHandle,
    store: tauri::State<'_, Store>,
    enabled: bool,
) -> Result<Applied, String> {
    let problems = {
        let mut saved = store.lock();
        let next = Saved {
            binds: saved.binds.clone(),
            enabled,
        };
        save(&store.dir, &next).map_err(|e| format!("couldn't save keybinds: {e}"))?;
        *saved = next;
        crate::hotkeys::set_enabled(&app, enabled)
    };
    tracing::info!(enabled, ?problems, "global keybinds switched");
    store.set_problems(problems);
    Ok(store.applied())
}

/// Recording a bind: binds don't fire meanwhile (pressing the new key mustn't toggle anything).
#[tauri::command]
pub fn pause_keybinds(app: tauri::AppHandle, paused: bool) {
    for problem in crate::hotkeys::pause(&app, paused) {
        tracing::warn!(%problem, "hotkey");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `mods`: c = Ctrl, s = Shift, a = Alt, w = Win.
    fn b(code: &str, mods: &str) -> Bind {
        Bind {
            code: code.into(),
            ctrl: mods.contains('c'),
            shift: mods.contains('s'),
            alt: mods.contains('a'),
            meta: mods.contains('w'),
        }
    }

    fn check(bind: Bind) -> Result<(), String> {
        validate(&Keybinds {
            toggle_mute: Some(bind),
            ..Default::default()
        })
    }

    /// Greg 2026-10-13: no defaults (a global bind takes its keys from every app); everyone
    /// picks their own, nudged on first run until they've chosen.
    #[test]
    fn nothing_is_bound_until_the_user_chooses() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::load(dir.path());
        assert!(store.get().binds.bound().is_empty());
        assert!(!store.applied().chosen, "first run: nudge");
        save(dir.path(), &Saved::default()).unwrap(); // dismissing the nudge saves 'none'
        assert!(Store::load(dir.path()).applied().chosen);
    }

    /// #705: the mouse hook only for a bind on a mouse button; a modifier with it doesn't
    /// change that, and keyboard-only binds (lone modifiers included) never need it.
    #[test]
    fn only_a_mouse_button_bind_uses_the_mouse() {
        assert!(!Keybinds::default().uses_mouse());
        let keys = Keybinds {
            toggle_mute: Some(b("KeyM", "cs")),
            toggle_deafen: Some(b("ControlRight", "")),
            go_live: Some(b("F13", "")),
            ..Default::default()
        };
        assert!(!keys.uses_mouse());
        for code in ["Mouse3", "Mouse4", "Mouse5"] {
            let with = Keybinds {
                leave_call: Some(b(code, "c")),
                ..keys.clone()
            };
            assert!(with.uses_mouse(), "{code}");
        }
    }

    #[test]
    fn keys_that_dont_type_may_stand_alone() {
        for code in ["F13", "F1", "Pause", "MediaPlayPause", "AudioVolumeMute"] {
            assert!(check(b(code, "")).is_ok(), "{code}");
        }
    }

    /// Binds pass through (the key keeps working everywhere), so anything goes: binding a key
    /// you type with is the user's call.
    #[test]
    fn any_key_may_stand_alone() {
        for (code, mods) in [
            ("PageDown", ""),
            ("KeyM", ""),
            ("Space", ""),
            ("Numpad3", ""),
            ("F13", ""),
            ("ControlRight", ""),
            ("MetaLeft", ""),
            ("Mouse3", ""),
            ("Mouse5", ""),
            ("KeyM", "w"),
        ] {
            assert!(check(b(code, mods)).is_ok(), "{code}+{mods}");
        }
    }

    #[test]
    fn escape_and_left_right_click_are_refused() {
        for code in ["Escape", "Mouse1", "Mouse2"] {
            let e = check(b(code, "")).unwrap_err();
            assert!(e.contains("Esc") || e.contains("click"), "{code}: {e}");
        }
    }

    #[test]
    fn unknown_codes_are_refused() {
        for code in ["Banana", "Mouse6"] {
            assert!(check(b(code, "")).is_err(), "{code}");
        }
    }

    #[test]
    fn a_lone_modifier_drops_its_own_flag() {
        assert!(!b("ControlRight", "c").normalized().ctrl);
        assert!(!b("MetaLeft", "w").normalized().meta);
        assert!(b("KeyM", "c").normalized().ctrl);
    }

    /// v1 files (combos with modifiers) keep working after the update.
    #[test]
    fn old_binds_still_load() {
        let dir = tempfile::tempdir().unwrap();
        let v1 = Keybinds {
            toggle_mute: Some(b("KeyM", "cs")),
            toggle_deafen: Some(b("F13", "ca")),
            ..Default::default()
        };
        save(dir.path(), &v1.clone().into()).unwrap();
        assert_eq!(load(dir.path()).binds, v1);
    }

    /// One bind this version can't use (v1 allowed MediaPlay) mustn't cost the other one.
    #[test]
    fn an_unusable_bind_only_drops_itself() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(FILE),
            r#"{"toggle_mute":{"code":"MediaPlay"},"toggle_deafen":{"code":"F13"}}"#,
        )
        .unwrap();
        let k = load(dir.path()).binds;
        assert_eq!(k.toggle_mute, None);
        assert_eq!(k.toggle_deafen, Some(b("F13", "")));
        // two actions on one bind: the first keeps it
        std::fs::write(
            dir.path().join(FILE),
            r#"{"toggle_mute":{"code":"F13"},"toggle_deafen":{"code":"F13"}}"#,
        )
        .unwrap();
        let k = load(dir.path()).binds;
        assert_eq!((k.toggle_mute, k.toggle_deafen), (Some(b("F13", "")), None));
    }

    #[test]
    fn labels() {
        assert_eq!(label(&b("Mouse3", "")), "Mouse 3");
        assert_eq!(label(&b("ControlRight", "")), "Right Ctrl");
        assert_eq!(label(&b("ShiftLeft", "")), "Left Shift");
        assert_eq!(label(&b("KeyM", "cs")), "Ctrl+Shift+M");
        assert_eq!(label(&b("Mouse4", "c")), "Ctrl+Mouse 4");
    }

    #[test]
    fn a_bind_needs_a_real_key() {
        assert!(check(b("", "c")).unwrap_err().contains("add a key"));
    }

    #[test]
    fn two_actions_cant_share_a_bind() {
        // whichever was changed, the message names both
        let k = Keybinds {
            toggle_mute: Some(b("KeyD", "cs")),
            toggle_deafen: Some(b("KeyD", "cs")),
            ..Default::default()
        };
        assert_eq!(
            validate(&k).unwrap_err(),
            "Ctrl+Shift+D can't be both toggle mute and toggle deafen"
        );
    }

    /// Teams owns Ctrl+Shift+M: the settings pane must say so after a restart too, not show the
    /// bind as if it worked.
    #[test]
    fn startup_problems_are_kept_for_the_settings_pane() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::load(dir.path());
        store.set_problems(vec![
            "Keybinds couldn't start (access denied); restart Pulse to try again".into(),
        ]);
        let shown = store.applied();
        assert_eq!(shown.problems.len(), 1);
        assert_eq!(shown.binds, Keybinds::default());
    }

    #[test]
    fn unbound_actions_are_fine() {
        let k = Keybinds::default();
        assert!(validate(&k).is_ok());
        assert!(k.bound().is_empty());
    }

    /// The master switch is on unless the user turned it off: a file from before the switch
    /// existed (or no file at all) means on.
    #[test]
    fn global_binds_are_on_by_default() {
        let dir = tempfile::tempdir().unwrap();
        assert!(load(dir.path()).enabled, "nothing saved yet");
        assert!(Store::load(dir.path()).applied().enabled);
        std::fs::write(
            dir.path().join(FILE),
            r#"{"toggle_mute":{"code":"F13"},"toggle_deafen":null}"#,
        )
        .unwrap();
        let k = load(dir.path());
        assert!(k.enabled, "an older file has no switch: on");
        assert_eq!(k.binds.toggle_mute, Some(b("F13", "")));
    }

    #[test]
    fn the_switch_survives_a_restart_with_the_binds() {
        let dir = tempfile::tempdir().unwrap();
        let off = Saved {
            binds: Keybinds {
                toggle_mute: Some(b("KeyM", "cs")),
                ..Default::default()
            },
            enabled: false,
        };
        save(dir.path(), &off).unwrap();
        assert_eq!(load(dir.path()), off);
        assert!(!Store::load(dir.path()).applied().enabled);
        let on = Saved {
            enabled: true,
            ..off.clone()
        };
        save(dir.path(), &on).unwrap();
        assert_eq!(load(dir.path()), on);
    }

    /// The flag sits beside the binds in the same file, so an older Pulse (which ignores unknown
    /// fields) still reads its binds after a downgrade.
    #[test]
    fn the_switch_is_a_sibling_of_the_binds_in_the_file() {
        let dir = tempfile::tempdir().unwrap();
        save(
            dir.path(),
            &Saved {
                binds: Keybinds {
                    toggle_mute: Some(b("F13", "")),
                    ..Default::default()
                },
                enabled: false,
            },
        )
        .unwrap();
        let text = std::fs::read_to_string(dir.path().join(FILE)).unwrap();
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["enabled"], false);
        assert_eq!(v["toggle_mute"]["code"], "F13");
        let old: Keybinds = serde_json::from_str(&text).unwrap();
        assert_eq!(old.toggle_mute, Some(b("F13", "")));
    }

    /// Binds this version can't use are dropped, but the user's "off" is kept.
    #[test]
    fn off_survives_unusable_binds() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(FILE),
            r#"{"toggle_mute":{"code":"Escape"},"enabled":false}"#,
        )
        .unwrap();
        let k = load(dir.path());
        assert!(!k.enabled);
        assert_eq!(k.binds, Keybinds::default());
    }

    #[test]
    fn binds_are_saved_per_profile_and_survive_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            load(dir.path()).binds,
            Keybinds::default(),
            "nothing saved yet"
        );
        let mine = Keybinds {
            toggle_mute: Some(b("F13", "")),
            ..Default::default()
        };
        save(dir.path(), &mine.clone().into()).unwrap();
        assert_eq!(load(dir.path()).binds, mine);
        // a broken file means nothing bound (and a warning in the log)
        std::fs::write(dir.path().join(FILE), "{nope").unwrap();
        assert_eq!(load(dir.path()).binds, Keybinds::default());
        // so does one that parses but can't be used
        std::fs::write(
            dir.path().join(FILE),
            r#"{"toggle_mute":{"code":"Escape"},"toggle_deafen":null}"#,
        )
        .unwrap();
        assert_eq!(load(dir.path()).binds, Keybinds::default());
        // a missing action reads as unbound (an older file)
        std::fs::write(dir.path().join(FILE), r#"{"toggle_mute":{"code":"F13"}}"#).unwrap();
        assert_eq!(load(dir.path()).binds.toggle_deafen, None);
        assert_eq!(load(dir.path()).binds.quick_switch, None);
    }

    /// #319: one more bindable action, listed and validated like the others; an older Pulse
    /// reading the file ignores it, and a file from before it reads as unbound.
    #[test]
    fn the_quick_switcher_is_bindable_like_the_others() {
        let dir = tempfile::tempdir().unwrap();
        let k = Keybinds {
            quick_switch: Some(b("KeyK", "cs")),
            ..Default::default()
        };
        assert!(validate(&k).is_ok());
        assert_eq!(k.bound(), vec![(Action::QuickSwitch, &b("KeyK", "cs"))]);
        assert_eq!(
            Action::QuickSwitch.command(),
            crate::ipc::Command::QuickSwitch
        );
        save(dir.path(), &k.clone().into()).unwrap();
        assert_eq!(load(dir.path()).binds, k);
        let clash = Keybinds {
            toggle_mute: Some(b("KeyK", "cs")),
            ..k.clone()
        };
        assert_eq!(
            validate(&clash).unwrap_err(),
            "Ctrl+Shift+K can't be both toggle mute and open quick switcher"
        );
        // on load, the earlier action keeps a shared bind
        save(dir.path(), &clash.into()).unwrap();
        let loaded = load(dir.path()).binds;
        assert_eq!(loaded.toggle_mute, Some(b("KeyK", "cs")));
        assert_eq!(loaded.quick_switch, None);
    }

    /// #72: leaving the call and Go Live are bindable like the others; a file from before them reads as unbound,
    /// and the earlier action keeps a shared bind.
    #[test]
    fn leave_call_and_go_live_are_bindable_like_the_others() {
        let dir = tempfile::tempdir().unwrap();
        let k = Keybinds {
            leave_call: Some(b("F9", "")),
            go_live: Some(b("KeyL", "cs")),
            ..Default::default()
        };
        assert!(validate(&k).is_ok());
        assert_eq!(
            k.bound(),
            vec![
                (Action::LeaveCall, &b("F9", "")),
                (Action::GoLive, &b("KeyL", "cs"))
            ]
        );
        assert_eq!(Action::LeaveCall.command(), crate::ipc::Command::LeaveCall);
        assert_eq!(Action::GoLive.command(), crate::ipc::Command::GoLive);
        assert_eq!(Action::LeaveCall.label(), "Leave call");
        save(dir.path(), &k.clone().into()).unwrap();
        assert_eq!(load(dir.path()).binds, k);
        let clash = Keybinds {
            quick_switch: Some(b("F9", "")),
            ..k.clone()
        };
        assert_eq!(
            validate(&clash).unwrap_err(),
            "F9 can't be both open quick switcher and leave call"
        );
        save(dir.path(), &clash.into()).unwrap();
        let loaded = load(dir.path()).binds;
        assert_eq!(loaded.quick_switch, Some(b("F9", "")));
        assert_eq!(loaded.leave_call, None);
        assert_eq!(loaded.go_live, Some(b("KeyL", "cs")));
        std::fs::write(dir.path().join(FILE), r#"{"toggle_mute":{"code":"F13"}}"#).unwrap();
        let old = load(dir.path()).binds;
        assert_eq!((old.leave_call, old.go_live), (None, None));
    }
}
