//! A few lines on top of `report <id>` (#607): the figures a performance read looks for first (memory of the app and
//! its page, CPU, power, voice drops), picked out of the meta. Everything is still in the JSON below them; a figure
//! the client didn't send (an older client, another OS) is left out.

use serde_json::Value;

/// `1234` MB as `1234 MB`, or `1.2 GB` from 1 GB up.
fn size(mb: u64) -> String {
    if mb >= 1024 {
        format!("{:.1} GB", mb as f64 / 1024.0)
    } else {
        format!("{mb} MB")
    }
}

pub fn lines(meta: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let sys = &meta["system"];
    let proc_ = &sys["process"];
    let tree = &sys["process_tree"];
    let page = &meta["page"];

    let mut mem = Vec::new();
    if let Some(m) = proc_["memory_mb"].as_u64() {
        mem.push(format!("app {}", size(m)));
    }
    if let (Some(n), Some(m)) = (tree["processes"].as_u64(), tree["memory_mb"].as_u64()) {
        let private = tree["private_mb"]
            .as_u64()
            .map(|p| format!(" (private {})", size(p)))
            .unwrap_or_default();
        mem.push(format!("all {n} processes {}{private}", size(m)));
    }
    if let Some(used) = page["js_heap_used_mb"].as_u64() {
        let limit = page["js_heap_limit_mb"]
            .as_u64()
            .map(|l| format!(" of {}", size(l)))
            .unwrap_or_default();
        mem.push(format!("page heap {}{limit}", size(used)));
    }
    if let Some(n) = page["dom_nodes"].as_u64() {
        mem.push(format!("{n} DOM nodes"));
    }
    if !mem.is_empty() {
        out.push(format!("memory: {}", mem.join(", ")));
    }

    let mut cpu = Vec::new();
    if let Some(p) = proc_["cpu_pct"].as_f64() {
        let avg = proc_["cpu_avg_pct"]
            .as_f64()
            .map(|a| format!(" (avg {a}%)"))
            .unwrap_or_default();
        cpu.push(format!("app {p}%{avg}"));
    }
    if let Some(p) = tree["cpu_pct"].as_f64() {
        cpu.push(format!("all processes {p}%"));
    }
    if !cpu.is_empty() {
        out.push(format!("cpu: {}", cpu.join(", ")));
    }

    let power = &sys["power"];
    if power.is_object() {
        let mut p = Vec::new();
        match power["on_battery"].as_bool() {
            Some(true) => p.push("on battery".to_string()),
            Some(false) => p.push("plugged in".to_string()),
            None => {}
        }
        if let Some(pct) = power["battery_pct"].as_u64() {
            p.push(format!("{pct}%"));
        }
        if let Some(profile) = power["power_profile"].as_str() {
            p.push(profile.to_string());
        } else if power["battery_saver"].as_bool() == Some(true) {
            p.push("battery saver".to_string());
        }
        if !p.is_empty() {
            out.push(format!("power: {}", p.join(", ")));
        }
    }

    let net = &meta["network"];
    if let Some(n) = net["voice_drops"].as_u64().filter(|n| *n > 0) {
        let last = net["recent_voice_drops"]
            .as_array()
            .and_then(|a| a.last())
            .map(|d| {
                format!(
                    " (last: {}, {}, {} s ago)",
                    d["reason"].as_str().unwrap_or("?"),
                    if d["rejoin"].as_bool() == Some(true) {
                        "rejoining"
                    } else {
                        "ended"
                    },
                    d["ago_s"].as_u64().unwrap_or(0)
                )
            })
            .unwrap_or_default();
        out.push(format!(
            "voice: {n} {}{last}",
            if n == 1 { "drop" } else { "drops" }
        ));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_full_meta_reads_as_four_lines() {
        let meta = json!({
            "system": {
                "process": { "memory_mb": 210, "private_mb": 150, "cpu_pct": 3.2, "cpu_avg_pct": 1.1 },
                "process_tree": { "processes": 6, "memory_mb": 1180, "private_mb": 820, "cpu_pct": 8.0,
                                  "children": [] },
                "power": { "on_battery": true, "battery_pct": 57, "battery_saver": true,
                           "power_profile": "power-saver" },
            },
            "page": { "js_heap_used_mb": 120, "js_heap_total_mb": 180, "js_heap_limit_mb": 4096,
                      "dom_nodes": 5321 },
            "network": { "voice_drops": 2, "recent_voice_drops": [
                { "ago_s": 300, "reason": "signal_close", "rejoin": true, "network": null },
                { "ago_s": 120, "reason": "rejoin_failed", "rejoin": false, "network": null },
            ] },
        });
        assert_eq!(
            lines(&meta),
            vec![
                "memory: app 210 MB, all 6 processes 1.2 GB (private 820 MB), page heap 120 MB of 4.0 GB, 5321 DOM nodes",
                "cpu: app 3.2% (avg 1.1%), all processes 8%",
                "power: on battery, 57%, power-saver",
                "voice: 2 drops (last: rejoin_failed, ended, 120 s ago)",
            ]
        );
    }

    /// An older client (0.2.20: no tree, page or drops) still gets what it sent; an idea gets nothing.
    #[test]
    fn missing_figures_are_left_out() {
        let old = json!({
            "system": { "process": { "memory_mb": 300, "cpu_pct": null, "cpu_avg_pct": null } },
            "network": { "voice_rejoins": 1 },
        });
        assert_eq!(lines(&old), vec!["memory: app 300 MB"]);
        let windows_desktop =
            json!({ "system": { "power": { "on_battery": null, "battery_saver": false } } });
        assert!(lines(&windows_desktop).is_empty());
        assert!(lines(&json!({})).is_empty());
        let dropped = json!({ "system": "dropped: report details too large" });
        assert!(lines(&dropped).is_empty());
    }
}
