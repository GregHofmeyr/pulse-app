//! On Linux the clip editor plays local videos from a loopback HTTP server (src/video.rs), so the
//! Linux configs allow its ports (`video::PORTS`, #574) as media sources: those, not every port.
//! Tauri merges `tauri.linux.conf.json` over `tauri.conf.json` (a JSON merge patch: the CSP string
//! is replaced whole), and `just dev-client` adds `tauri.dev.linux.conf.json` over
//! `tauri.dev.conf.json` the same way. So each Linux CSP is a full copy: it must stay its base plus
//! those sources, and nothing else.

use std::{fs, path::Path};

/// The video server's sources, as the Linux CSPs list them.
fn loopback() -> String {
    pulse_client::video::PORTS
        .iter()
        .map(|p| format!("http://127.0.0.1:{p}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn config(name: &str) -> serde_json::Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(name);
    serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap()
}

fn csp(name: &str) -> String {
    config(name)["app"]["security"]["csp"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// `csp` with `source` added at the end of `media-src`.
fn with_media_source(csp: &str, source: &str) -> String {
    let directives: Vec<String> = csp
        .split(';')
        .map(|d| {
            if d.trim_start().starts_with("media-src ") {
                format!("{d} {source}")
            } else {
                d.to_owned()
            }
        })
        .collect();
    assert_ne!(directives.join(";"), csp, "no media-src in {csp}");
    directives.join(";")
}

fn media_src(csp: &str) -> Vec<&str> {
    let d = csp
        .split(';')
        .map(str::trim)
        .find(|d| d.starts_with("media-src "))
        .unwrap();
    d.split_whitespace().skip(1).collect()
}

#[test]
fn the_linux_csp_is_the_base_csp_plus_loopback_media() {
    assert_eq!(
        csp("tauri.linux.conf.json"),
        with_media_source(&csp("tauri.conf.json"), &loopback())
    );
}

#[test]
fn the_linux_dev_csp_is_the_dev_csp_plus_loopback_media() {
    assert_eq!(
        csp("tauri.dev.linux.conf.json"),
        with_media_source(&csp("tauri.dev.conf.json"), &loopback())
    );
}

#[test]
fn the_linux_configs_change_nothing_but_the_csp() {
    for name in ["tauri.linux.conf.json", "tauri.dev.linux.conf.json"] {
        let mut v = config(name);
        v["app"]["security"]
            .as_object_mut()
            .unwrap()
            .remove("csp")
            .unwrap();
        assert_eq!(
            v,
            serde_json::json!({ "app": { "security": {} } }),
            "{name}"
        );
    }
}

/// Windows (and macOS) play from the asset protocol: no loopback media there.
#[test]
fn the_base_csps_allow_no_loopback_media() {
    for name in ["tauri.conf.json", "tauri.dev.conf.json"] {
        let csp = csp(name);
        let media = media_src(&csp);
        for source in loopback().split(' ') {
            assert!(!media.contains(&source), "{name}");
        }
    }
}

/// No config lets anything load from every loopback port (#574).
#[test]
fn no_csp_allows_any_loopback_port() {
    for name in ALL {
        assert!(!csp(name).contains("127.0.0.1:*"), "{name}");
        assert!(!csp(name).contains("localhost:*"), "{name}");
    }
}

const ALL: [&str; 4] = [
    "tauri.conf.json",
    "tauri.dev.conf.json",
    "tauri.linux.conf.json",
    "tauri.dev.linux.conf.json",
];

/// Link-preview players are iframes of the server's embed page, and only production's: the one
/// frame source every config allows (link embeds spec, "Settled after the builder check").
#[test]
fn every_csp_frames_only_the_embed_page_origin() {
    for name in ALL {
        let csp = csp(name);
        let framing: Vec<&str> = csp
            .split(';')
            .map(str::trim)
            .filter(|d| d.starts_with("frame-src") || d.starts_with("child-src"))
            .collect();
        assert_eq!(framing, ["frame-src https://pulsechat.co.za"], "{name}");
    }
}

fn sources<'a>(csp: &'a str, directive: &str) -> Vec<&'a str> {
    csp.split(';')
        .map(str::trim)
        .find(|d| d.starts_with(&format!("{directive} ")))
        .map(|d| d.split_whitespace().skip(1).collect())
        .unwrap_or_default()
}

/// Attachment images (#57) are `<img>`s of presigned R2 links, like clips are `<video>`s: every
/// config that lets media load from the store must let images load from it too.
#[test]
fn every_csp_loads_images_from_wherever_it_loads_media() {
    for name in ALL {
        let csp = csp(name);
        let img = sources(&csp, "img-src");
        for store in sources(&csp, "media-src")
            .into_iter()
            .filter(|s| s.contains("r2.cloudflarestorage.com") || s.ends_with(":7895"))
        {
            assert!(img.contains(&store), "{name}: img-src lacks {store}");
        }
    }
}

/// `Object.prototype` is frozen before any page script runs (#574), so a script that got into the
/// page can't pollute it. Set once in the base config; no other config may turn it off.
#[test]
fn every_config_freezes_the_object_prototype() {
    assert_eq!(
        config("tauri.conf.json")["app"]["security"]["freezePrototype"],
        serde_json::json!(true)
    );
    for name in ALL.into_iter().chain(["tauri.windows.conf.json"]) {
        let v = &config(name)["app"]["security"]["freezePrototype"];
        assert!(v.is_null() || *v == serde_json::json!(true), "{name}");
    }
}
