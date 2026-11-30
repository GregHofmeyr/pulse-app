//! The machine and this process, for bug reports (#605): memory, CPU, uptime, battery and power profile, and the
//! whole process tree (#607: the page runs in WebView2 / WebKit processes of its own). Read from the OS directly
//! (`/proc` and `/sys` on Linux, a handful of Win32 calls on Windows): no system-info crate. Nothing here names the
//! machine or the person: no hostname, user name or path (child processes go by their file name only).

use std::sync::LazyLock;
use std::time::{Duration, Instant};

use serde::Serialize;

/// When the app started (forced early by `mark_started`; a report before that counts from the first ask).
static STARTED: LazyLock<Instant> = LazyLock::new(Instant::now);

/// How long the CPU sample runs: long enough to mean something, short enough not to hold up the report.
const CPU_SAMPLE: Duration = Duration::from_millis(250);

pub fn mark_started() {
    LazyLock::force(&STARTED);
}

pub fn uptime() -> Duration {
    STARTED.elapsed()
}

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
pub struct System {
    pub uptime_s: u64,
    pub logical_cpus: Option<usize>,
    pub cpu_model: Option<String>,
    pub ram_total_mb: Option<u64>,
    /// What the OS says is available (Linux `MemAvailable`, Windows `ullAvailPhys`).
    pub ram_free_mb: Option<u64>,
    pub process: Process,
    /// This process and everything it started (#607): the WebView2 processes on Windows, WebKit's web and network
    /// processes on Linux. That's where the page's memory is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub process_tree: Option<ProcessTree>,
    /// None on a desktop without a battery (or power profile, on Linux).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub power: Option<Power>,
}

/// This process only: [`ProcessTree`] has the page's.
#[derive(Debug, Default, Clone, PartialEq, Serialize)]
pub struct Process {
    /// Resident set (Linux `VmRSS`) / working set (Windows).
    pub memory_mb: Option<u64>,
    /// Memory only this process holds (Linux `RssAnon`, Windows private bytes).
    pub private_mb: Option<u64>,
    /// CPU over a short sample just now, as a share of the whole machine (Task Manager's way: 100 = every core).
    pub cpu_pct: Option<f64>,
    /// The same averaged over the app's life so far.
    pub cpu_avg_pct: Option<f64>,
}

/// The app's processes added up: this one and all its descendants.
#[derive(Debug, Default, Clone, PartialEq, Serialize)]
pub struct ProcessTree {
    /// Counting this one.
    pub processes: usize,
    pub memory_mb: u64,
    pub private_mb: u64,
    /// The whole tree's CPU over the same sample as [`Process::cpu_pct`] (the processes it could read).
    pub cpu_pct: Option<f64>,
    /// The biggest descendants (not this process), largest first.
    pub children: Vec<Child>,
}

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
pub struct Child {
    /// The executable's file name (`msedgewebview2.exe`, `WebKitWebProcess`).
    pub name: String,
    /// What it does for the page (#758), named as `scripts/perf/sample-windows.ps1` names it: `webview-renderer`,
    /// `webview-gpu`, `webview-utility:NetworkService`, `webkit-web`. None for a process that isn't the webview's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    pub memory_mb: u64,
    pub private_mb: u64,
}

/// How many children a report lists.
const CHILDREN_LISTED: usize = 10;

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
pub struct Power {
    pub on_battery: Option<bool>,
    pub battery_pct: Option<u8>,
    /// Windows' battery saver, or Linux's power-saver profile, is on.
    pub battery_saver: bool,
    /// Linux: power-profiles-daemon's active profile (`power-saver`, `balanced`, `performance`), else the
    /// kernel's platform profile.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub power_profile: Option<String>,
}

/// Everything above, sampling the CPU for [`CPU_SAMPLE`].
pub async fn gather() -> System {
    let tree0 = tokio::task::spawn_blocking(|| (Instant::now(), tree_now()));
    let t0 = (Instant::now(), process_cpu_time());
    let profile = power_profile();
    let (tree0, profile, ()) = tokio::join!(tree0, profile, tokio::time::sleep(CPU_SAMPLE));
    let t1 = (Instant::now(), process_cpu_time());
    let cpus = std::thread::available_parallelism().ok().map(|n| n.get());
    let up = uptime();
    let cpu_pct = match (t0.1, t1.1, cpus) {
        (Some(a), Some(b), Some(n)) => cpu_share(b.saturating_sub(a), t1.0 - t0.0, n),
        _ => None,
    };
    let cpu_avg_pct = match (t1.1, cpus) {
        (Some(total), Some(n)) => cpu_share(total, up, n),
        _ => None,
    };
    // file reads and syscalls: off the async workers
    let rest = tokio::task::spawn_blocking(move || {
        let (memory, private) = process_memory();
        let (total, free) = ram();
        let tree1 = (Instant::now(), tree_now());
        (memory, private, total, free, cpu_model(), power(), tree1)
    })
    .await;
    let (memory, private, total, free, model, power, tree1) = rest.unwrap_or((
        None,
        None,
        None,
        None,
        None,
        None,
        (Instant::now(), Vec::new()),
    ));
    let process_tree = tree0.ok().and_then(|(at0, tree0)| {
        let (at1, tree1) = tree1;
        summarize_tree(&tree0, &tree1, at1 - at0, cpus.unwrap_or(0))
    });
    let power = with_profile(power, profile);
    System {
        uptime_s: up.as_secs(),
        logical_cpus: cpus,
        cpu_model: model,
        ram_total_mb: total.map(mb),
        ram_free_mb: free.map(mb),
        process: Process {
            memory_mb: memory.map(mb),
            private_mb: private.map(mb),
            cpu_pct,
            cpu_avg_pct,
        },
        process_tree,
        power,
    }
}

/// One process of the tree as read at one moment. `start` tells a process from a later one that reused its id.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Proc {
    pub pid: u32,
    pub ppid: u32,
    pub start: u64,
    pub name: String,
    /// See [`Child::role`].
    pub role: Option<String>,
    pub cpu: Option<Duration>,
    pub memory: Option<u64>,
    pub private: Option<u64>,
}

/// `root` and everything under it in `all`, root first. A child that started before its parent can't be its
/// child: its parent died and the id went to one of ours.
pub fn descendants(all: &[Proc], root: u32) -> Vec<&Proc> {
    let Some(r) = all.iter().find(|p| p.pid == root) else {
        return Vec::new();
    };
    let mut out = vec![r];
    let mut i = 0;
    while i < out.len() {
        let parent = out[i];
        for p in all {
            if p.ppid == parent.pid
                && p.pid != parent.pid
                && p.start >= parent.start
                && !out.iter().any(|o| o.pid == p.pid)
            {
                out.push(p);
            }
        }
        i += 1;
    }
    out
}

/// The tree's totals from two reads `wall` apart (`t1` is the one reported; CPU counts the processes in both).
pub fn summarize_tree(
    t0: &[Proc],
    t1: &[Proc],
    wall: Duration,
    cpus: usize,
) -> Option<ProcessTree> {
    if t1.is_empty() {
        return None;
    }
    let mut used = Duration::ZERO;
    let mut any_cpu = false;
    for p in t1 {
        let before = t0.iter().find(|q| q.pid == p.pid && q.start == p.start);
        if let (Some(a), Some(b)) = (before.and_then(|q| q.cpu), p.cpu) {
            used += b.saturating_sub(a);
            any_cpu = true;
        }
    }
    let mut children: Vec<Child> = t1
        .iter()
        .skip(1)
        .map(|p| Child {
            name: p.name.clone(),
            role: p.role.clone(),
            memory_mb: mb(p.memory.unwrap_or(0)),
            private_mb: mb(p.private.unwrap_or(0)),
        })
        .collect();
    children.sort_by_key(|c| std::cmp::Reverse(c.memory_mb));
    children.truncate(CHILDREN_LISTED);
    Some(ProcessTree {
        processes: t1.len(),
        memory_mb: mb(t1.iter().filter_map(|p| p.memory).sum()),
        private_mb: mb(t1.iter().filter_map(|p| p.private).sum()),
        cpu_pct: if any_cpu {
            cpu_share(used, wall, cpus)
        } else {
            None
        },
        children,
    })
}

/// A file name for the report: no directories, at most 40 characters.
fn exe_name(raw: &str) -> String {
    let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw).trim();
    base.chars().take(40).collect()
}

/// The longest role a report carries (`webview-utility:` and a service name).
#[cfg(any(windows, test))]
const ROLE_MAX: usize = 48;

/// A WebView2 process's role from its command line (#758), exactly as `scripts/perf/sample-windows.ps1` labels it:
/// `--type=renderer` is `webview-renderer`, `--type=utility --utility-sub-type=network.mojom.NetworkService` is
/// `webview-utility:NetworkService`, no `--type=` is the browser process. Only this label leaves the function: the
/// command line itself holds paths (the user's folder) and never goes in a report.
#[cfg(any(windows, test))]
pub fn webview_role(cmdline: &str) -> String {
    // a switch's value: the first token that starts with it, up to the first character the script's regex stops at
    let switch = |name: &str, dots: bool| -> Option<String> {
        cmdline
            .split_whitespace()
            .map(|t| t.trim_matches('"'))
            .find_map(|t| t.strip_prefix(name))
            .map(|v| {
                v.chars()
                    .take_while(|c| {
                        c.is_alphanumeric()
                            || *c == '_'
                            || (*c == '-' && !dots)
                            || (*c == '.' && dots)
                    })
                    .collect::<String>()
            })
            .filter(|v| !v.is_empty())
    };
    let role = match switch("--type=", false).as_deref() {
        None => "webview-browser".to_string(),
        Some("renderer") => "webview-renderer".to_string(),
        Some("gpu-process") => "webview-gpu".to_string(),
        Some("crashpad-handler") => "webview-crashpad".to_string(),
        Some("utility") => match switch("--utility-sub-type=", true) {
            Some(sub) => format!("webview-utility:{}", sub.rsplit('.').next().unwrap_or(&sub)),
            None => "webview-utility".to_string(),
        },
        Some(other) => format!("webview-{other}"),
    };
    role.chars().take(ROLE_MAX).collect()
}

/// A WebKitGTK process's role from its name (#758). `/proc`'s comm stops at 15 characters, so the names arrive cut
/// (`WebKitWebProces`, `WebKitNetworkPr`); the whole name works too.
#[cfg(any(target_os = "linux", test))]
pub fn webkit_role(name: &str) -> Option<String> {
    let role = if name.starts_with("WebKitWebProces") {
        "webkit-web"
    } else if name.starts_with("WebKitNetworkPr") {
        "webkit-network"
    } else if name.starts_with("WebKitGPUProces") {
        "webkit-gpu"
    } else {
        return None;
    };
    Some(role.to_string())
}

/// Linux's power profile on top of what [`power`] found; a machine with only a profile still reports one.
fn with_profile(power: Option<Power>, profile: Option<String>) -> Option<Power> {
    let Some(profile) = profile else {
        return power;
    };
    let mut p = power.unwrap_or_default();
    p.battery_saver |= profile == "power-saver" || profile == "low-power";
    p.power_profile = Some(profile);
    Some(p)
}

fn mb(bytes: u64) -> u64 {
    bytes / (1024 * 1024)
}

/// `used` CPU time over `wall`, as a percentage of `cpus` cores' worth, to one decimal.
pub fn cpu_share(used: Duration, wall: Duration, cpus: usize) -> Option<f64> {
    if wall.is_zero() || cpus == 0 {
        return None;
    }
    let pct = used.as_secs_f64() / (wall.as_secs_f64() * cpus as f64) * 100.0;
    Some((pct.clamp(0.0, 100.0) * 10.0).round() / 10.0)
}

// ---- Linux: /proc ----

#[cfg(target_os = "linux")]
fn process_cpu_time() -> Option<Duration> {
    // SAFETY: sysconf only reads a configuration value.
    let ticks = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    let stat = std::fs::read_to_string("/proc/self/stat").ok()?;
    parse_stat_cpu(&stat, u64::try_from(ticks).ok()?)
}

#[cfg(target_os = "linux")]
fn process_memory() -> (Option<u64>, Option<u64>) {
    match std::fs::read_to_string("/proc/self/status") {
        Ok(s) => (kb_field(&s, "VmRSS:"), kb_field(&s, "RssAnon:")),
        Err(_) => (None, None),
    }
}

#[cfg(target_os = "linux")]
fn ram() -> (Option<u64>, Option<u64>) {
    match std::fs::read_to_string("/proc/meminfo") {
        Ok(s) => (kb_field(&s, "MemTotal:"), kb_field(&s, "MemAvailable:")),
        Err(_) => (None, None),
    }
}

#[cfg(target_os = "linux")]
fn cpu_model() -> Option<String> {
    parse_cpu_model(&std::fs::read_to_string("/proc/cpuinfo").ok()?)
}

#[cfg(target_os = "linux")]
fn power() -> Option<Power> {
    let mut supplies = Vec::new();
    for e in std::fs::read_dir("/sys/class/power_supply").ok()?.flatten() {
        let read = |f: &str| {
            std::fs::read_to_string(e.path().join(f))
                .ok()
                .map(|s| s.trim().to_string())
        };
        supplies.push(Supply {
            kind: read("type").unwrap_or_default(),
            scope: read("scope"),
            online: read("online"),
            status: read("status"),
            capacity: read("capacity"),
        });
    }
    power_from_supplies(&supplies)
}

/// power-profiles-daemon's active profile over D-Bus (both its names), else the kernel's platform profile.
#[cfg(target_os = "linux")]
async fn power_profile() -> Option<String> {
    let ppd = async {
        let conn = zbus::Connection::system().await.ok()?;
        for (name, path, iface) in [
            (
                "org.freedesktop.UPower.PowerProfiles",
                "/org/freedesktop/UPower/PowerProfiles",
                "org.freedesktop.UPower.PowerProfiles",
            ),
            (
                "net.hadess.PowerProfiles",
                "/net/hadess/PowerProfiles",
                "net.hadess.PowerProfiles",
            ),
        ] {
            let Ok(props) = zbus::fdo::PropertiesProxy::builder(&conn)
                .destination(name)
                .and_then(|b| b.path(path))
                .map(|b| b.cache_properties(zbus::proxy::CacheProperties::No))
            else {
                continue;
            };
            let Ok(props) = props.build().await else {
                continue;
            };
            let Ok(iface) = zbus::names::InterfaceName::try_from(iface) else {
                continue;
            };
            if let Ok(v) = props.get(iface, "ActiveProfile").await
                && let Ok(s) = String::try_from(v)
            {
                return Some(s);
            }
        }
        None
    };
    // the system bus answers at once or not at all: don't hold up the report for it
    if let Ok(Some(p)) = tokio::time::timeout(Duration::from_millis(500), ppd).await
        && let Some(p) = clean_profile(&p)
    {
        return Some(p);
    }
    let raw = tokio::task::spawn_blocking(|| {
        std::fs::read_to_string("/sys/firmware/acpi/platform_profile").ok()
    })
    .await
    .ok()
    .flatten()?;
    clean_profile(&raw)
}

/// This process and its descendants, from `/proc` (stat for all, status for ours).
#[cfg(target_os = "linux")]
fn tree_now() -> Vec<Proc> {
    // SAFETY: sysconf only reads a configuration value; getpid can't fail.
    let (ticks, me) = unsafe { (libc::sysconf(libc::_SC_CLK_TCK), libc::getpid()) };
    let (Ok(ticks), Ok(me)) = (u64::try_from(ticks), u32::try_from(me)) else {
        return Vec::new();
    };
    let Ok(dir) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    let all: Vec<Proc> = dir
        .flatten()
        .filter_map(|e| e.file_name().to_str()?.parse::<u32>().ok())
        .filter_map(|pid| {
            let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
            parse_stat_proc(pid, &stat, ticks)
        })
        .collect();
    descendants(&all, me)
        .into_iter()
        .map(|p| {
            let (memory, private) = match std::fs::read_to_string(format!("/proc/{}/status", p.pid))
            {
                Ok(s) => (kb_field(&s, "VmRSS:"), kb_field(&s, "RssAnon:")),
                Err(_) => (None, None),
            };
            Proc {
                memory,
                private,
                role: webkit_role(&p.name),
                ..p.clone()
            }
        })
        .collect()
}

/// utime + stime from `/proc/<pid>/stat` (fields 14 and 15, counted after the `(comm)`, which may hold spaces).
#[cfg(any(target_os = "linux", test))]
pub fn parse_stat_cpu(stat: &str, ticks_per_sec: u64) -> Option<Duration> {
    if ticks_per_sec == 0 {
        return None;
    }
    let after = &stat[stat.rfind(')')? + 1..];
    // after the comm: state is field 3, so utime (14) is the 12th from here
    let mut f = after.split_whitespace().skip(11);
    let utime: u64 = f.next()?.parse().ok()?;
    let stime: u64 = f.next()?.parse().ok()?;
    Some(Duration::from_secs_f64(
        (utime + stime) as f64 / ticks_per_sec as f64,
    ))
}

/// pid, ppid (field 4), name (the comm), CPU (14 + 15) and start time (22, in ticks) from `/proc/<pid>/stat`.
#[cfg(any(target_os = "linux", test))]
pub fn parse_stat_proc(pid: u32, stat: &str, ticks_per_sec: u64) -> Option<Proc> {
    let open = stat.find('(')?;
    let close = stat.rfind(')')?;
    let name = exe_name(stat.get(open + 1..close)?);
    let f: Vec<&str> = stat[close + 1..].split_whitespace().collect();
    // f[0] is field 3 (state)
    Some(Proc {
        pid,
        ppid: f.get(1)?.parse().ok()?,
        start: f.get(19)?.parse().ok()?,
        name,
        cpu: parse_stat_cpu(stat, ticks_per_sec),
        ..Default::default()
    })
}

/// One `/sys/class/power_supply/*` entry's files.
#[cfg(any(target_os = "linux", test))]
#[derive(Debug, Default, Clone)]
pub struct Supply {
    pub kind: String,
    pub scope: Option<String>,
    pub online: Option<String>,
    pub status: Option<String>,
    pub capacity: Option<String>,
}

/// On battery when the machine has one (not a mouse's: scope `Device`) and no mains supply is online.
#[cfg(any(target_os = "linux", test))]
pub fn power_from_supplies(supplies: &[Supply]) -> Option<Power> {
    let battery = supplies
        .iter()
        .find(|s| s.kind == "Battery" && s.scope.as_deref() != Some("Device"))?;
    let mains: Vec<&Supply> = supplies
        .iter()
        .filter(|s| {
            s.kind == "Mains" || (s.kind.starts_with("USB") && s.scope.as_deref() != Some("Device"))
        })
        .collect();
    let plugged = mains.iter().any(|s| s.online.as_deref() == Some("1"));
    let on_battery = if plugged {
        Some(false)
    } else {
        match battery.status.as_deref() {
            Some("Discharging") => Some(true),
            Some("Charging" | "Full" | "Not charging") => Some(false),
            _ if !mains.is_empty() => Some(true),
            _ => None,
        }
    };
    Some(Power {
        on_battery,
        battery_pct: battery
            .capacity
            .as_deref()
            .and_then(|c| c.parse::<u8>().ok())
            .filter(|p| *p <= 100),
        battery_saver: false,
        power_profile: None,
    })
}

/// A profile name as reported: one short word of letters and dashes, else nothing.
#[cfg(any(target_os = "linux", test))]
pub fn clean_profile(raw: &str) -> Option<String> {
    let p = raw.trim();
    (!p.is_empty() && p.len() <= 32 && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        .then(|| p.to_string())
}

/// A `Name:   1234 kB` line's value in bytes.
#[cfg(any(target_os = "linux", test))]
pub fn kb_field(text: &str, name: &str) -> Option<u64> {
    let line = text.lines().find(|l| l.starts_with(name))?;
    let kb: u64 = line[name.len()..].split_whitespace().next()?.parse().ok()?;
    Some(kb * 1024)
}

#[cfg(any(target_os = "linux", test))]
pub fn parse_cpu_model(cpuinfo: &str) -> Option<String> {
    cpuinfo
        .lines()
        .find(|l| l.starts_with("model name"))
        .and_then(|l| l.split_once(':'))
        .map(|(_, v)| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

// ---- Windows ----

#[cfg(windows)]
fn filetime(t: windows::Win32::Foundation::FILETIME) -> Duration {
    // 100 ns units
    let n = (u64::from(t.dwHighDateTime) << 32) | u64::from(t.dwLowDateTime);
    Duration::from_nanos(n.saturating_mul(100))
}

#[cfg(windows)]
fn process_cpu_time() -> Option<Duration> {
    use windows::Win32::Foundation::FILETIME;
    use windows::Win32::System::Threading::{GetCurrentProcess, GetProcessTimes};
    let (mut created, mut exited, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    // SAFETY: the pseudo-handle of our own process; four FILETIMEs to fill.
    unsafe {
        GetProcessTimes(
            GetCurrentProcess(),
            &mut created,
            &mut exited,
            &mut kernel,
            &mut user,
        )
    }
    .ok()?;
    Some(filetime(kernel) + filetime(user))
}

#[cfg(windows)]
fn process_memory() -> (Option<u64>, Option<u64>) {
    use windows::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
    };
    use windows::Win32::System::Threading::GetCurrentProcess;
    let mut c = PROCESS_MEMORY_COUNTERS_EX {
        cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
        ..Default::default()
    };
    // SAFETY: our own process's pseudo-handle; `c` is the _EX struct and `cb` says so (the API takes it via the
    // base struct's pointer).
    let r = unsafe {
        GetProcessMemoryInfo(
            GetCurrentProcess(),
            (&mut c as *mut PROCESS_MEMORY_COUNTERS_EX).cast::<PROCESS_MEMORY_COUNTERS>(),
            c.cb,
        )
    };
    match r {
        Ok(()) => (Some(c.WorkingSetSize as u64), Some(c.PrivateUsage as u64)),
        Err(_) => (None, None),
    }
}

#[cfg(windows)]
fn ram() -> (Option<u64>, Option<u64>) {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut m = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: `m` is a MEMORYSTATUSEX with its length set, as the call requires.
    match unsafe { GlobalMemoryStatusEx(&mut m) } {
        Ok(()) => (Some(m.ullTotalPhys), Some(m.ullAvailPhys)),
        Err(_) => (None, None),
    }
}

#[cfg(windows)]
fn cpu_model() -> Option<String> {
    use windows::Win32::Foundation::ERROR_SUCCESS;
    use windows::Win32::System::Registry::{HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ, RegGetValueW};
    use windows::core::w;
    let mut buf = vec![0u16; 256];
    let mut size = (buf.len() * 2) as u32;
    // SAFETY: static wide key/value names; `buf` holds `size` bytes.
    let r = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            w!("HARDWARE\\DESCRIPTION\\System\\CentralProcessor\\0"),
            w!("ProcessorNameString"),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut size),
        )
    };
    if r != ERROR_SUCCESS {
        return None;
    }
    let n = buf.iter().position(|c| *c == 0).unwrap_or(buf.len());
    let s = String::from_utf16_lossy(&buf[..n]).trim().to_string();
    (!s.is_empty()).then_some(s)
}

/// This process and its descendants: a Toolhelp snapshot for the parent links, then each one's times and memory.
#[cfg(windows)]
fn tree_now() -> Vec<Proc> {
    use windows::Win32::Foundation::{CloseHandle, FILETIME};
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::ProcessStatus::{
        GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
    };
    use windows::Win32::System::Threading::{
        GetCurrentProcessId, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    // SAFETY: a process snapshot, closed below.
    let Ok(snap) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return Vec::new();
    };
    let mut all = Vec::new();
    let mut e = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    // SAFETY: `e` has its size set, as the walk requires; `snap` is live until closed.
    let mut more = unsafe { Process32FirstW(snap, &mut e) }.is_ok();
    while more {
        let n = e
            .szExeFile
            .iter()
            .position(|c| *c == 0)
            .unwrap_or(e.szExeFile.len());
        all.push(Proc {
            pid: e.th32ProcessID,
            ppid: e.th32ParentProcessID,
            name: exe_name(&String::from_utf16_lossy(&e.szExeFile[..n])),
            ..Default::default()
        });
        // SAFETY: as above.
        more = unsafe { Process32NextW(snap, &mut e) }.is_ok();
    }
    // SAFETY: the snapshot handle from above, closed once.
    let _ = unsafe { CloseHandle(snap) };
    // SAFETY: no arguments.
    let me = unsafe { GetCurrentProcessId() };
    // by parent link first (start times unknown, so nothing is ruled out), then read each and check again
    let filled: Vec<Proc> = descendants(&all, me)
        .into_iter()
        .map(|p| {
            let mut p = p.clone();
            // a webview process whose command line can't be read is still the webview's (the perf script's label)
            let webview = p.name.eq_ignore_ascii_case("msedgewebview2.exe");
            if webview {
                p.role = Some("webview-unknown".to_string());
            }
            // SAFETY: a query-only handle, closed below; failure (gone, not ours) leaves the figures empty.
            if let Ok(h) = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, p.pid) } {
                let (mut created, mut exited, mut kernel, mut user) = (
                    FILETIME::default(),
                    FILETIME::default(),
                    FILETIME::default(),
                    FILETIME::default(),
                );
                // SAFETY: a live handle; four FILETIMEs to fill.
                if unsafe { GetProcessTimes(h, &mut created, &mut exited, &mut kernel, &mut user) }
                    .is_ok()
                {
                    p.start = filetime(created).as_nanos() as u64;
                    p.cpu = Some(filetime(kernel) + filetime(user));
                }
                let mut c = PROCESS_MEMORY_COUNTERS_EX {
                    cb: size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
                    ..Default::default()
                };
                // SAFETY: as in `process_memory`, with this handle.
                if unsafe {
                    GetProcessMemoryInfo(
                        h,
                        (&mut c as *mut PROCESS_MEMORY_COUNTERS_EX)
                            .cast::<PROCESS_MEMORY_COUNTERS>(),
                        c.cb,
                    )
                }
                .is_ok()
                {
                    p.memory = Some(c.WorkingSetSize as u64);
                    p.private = Some(c.PrivateUsage as u64);
                }
                // #758: the webview's processes say what they are in their command line (the label only is kept)
                if webview && let Some(cl) = command_line(h) {
                    p.role = Some(webview_role(&cl));
                }
                // SAFETY: opened above, closed once.
                let _ = unsafe { CloseHandle(h) };
            }
            p
        })
        .collect();
    descendants(&filled, me).into_iter().cloned().collect()
}

/// The longest command line Windows allows (32,767 UTF-16 units) plus the `UNICODE_STRING` in front of it: the
/// most [`command_line`] ever allocates.
#[cfg(windows)]
const CMDLINE_MAX_BYTES: usize = 32_768 * 2 + 16;

/// Another process's command line (#758), through `NtQueryInformationProcess(ProcessCommandLineInformation)`:
/// Windows 8.1+, no admin, a `PROCESS_QUERY_LIMITED_INFORMATION` handle to a process of the same user. The answer is
/// a `UNICODE_STRING` whose text follows it in the same buffer; anything that doesn't fit that shape is refused.
#[cfg(windows)]
fn command_line(h: windows::Win32::Foundation::HANDLE) -> Option<String> {
    use windows::Wdk::System::Threading::{
        NtQueryInformationProcess, ProcessCommandLineInformation,
    };
    use windows::Win32::Foundation::UNICODE_STRING;
    let header = size_of::<UNICODE_STRING>();
    let mut need = 0u32;
    // SAFETY: a zero-length ask with no buffer only reports the size needed in `need`.
    let _ = unsafe {
        NtQueryInformationProcess(
            h,
            ProcessCommandLineInformation,
            std::ptr::null_mut(),
            0,
            &mut need,
        )
    };
    let need = need as usize;
    if need < header || need > CMDLINE_MAX_BYTES {
        return None;
    }
    // u64s: aligned for the UNICODE_STRING (pointer-sized fields) at its start
    let mut buf = vec![0u64; need.div_ceil(8)];
    let len = buf.len() * 8;
    let mut got = 0u32;
    // SAFETY: `buf` is `len` writable bytes, 8-aligned; the call writes at most that much.
    let status = unsafe {
        NtQueryInformationProcess(
            h,
            ProcessCommandLineInformation,
            buf.as_mut_ptr().cast(),
            len as u32,
            &mut got,
        )
    };
    if status.is_err() {
        return None;
    }
    // SAFETY: `buf` starts with the UNICODE_STRING the call filled, and is aligned and long enough for one.
    let us: UNICODE_STRING = unsafe { std::ptr::read(buf.as_ptr().cast::<UNICODE_STRING>()) };
    let bytes = usize::from(us.Length);
    if bytes == 0 {
        return Some(String::new());
    }
    // the text must lie inside our buffer, after the header, on a UTF-16 boundary
    let offset = (us.Buffer.0 as usize).checked_sub(buf.as_ptr() as usize)?;
    if offset < header || offset % 2 != 0 || bytes % 2 != 0 || offset.checked_add(bytes)? > len {
        return None;
    }
    // SAFETY: the same `len` initialised bytes, viewed as u16s (u64 alignment covers u16's).
    let units: &[u16] = unsafe { std::slice::from_raw_parts(buf.as_ptr().cast::<u16>(), len / 2) };
    Some(String::from_utf16_lossy(
        &units[offset / 2..(offset + bytes) / 2],
    ))
}

#[cfg(windows)]
async fn power_profile() -> Option<String> {
    None
}

#[cfg(windows)]
fn power() -> Option<Power> {
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut p = SYSTEM_POWER_STATUS::default();
    // SAFETY: `p` is the struct the call fills.
    unsafe { GetSystemPowerStatus(&mut p) }.ok()?;
    power_from(
        p.ACLineStatus,
        p.BatteryFlag,
        p.BatteryLifePercent,
        p.SystemStatusFlag,
    )
}

/// `SYSTEM_POWER_STATUS`'s fields as a [`Power`]; `None` for a PC with no battery (battery flag 128).
#[cfg(any(windows, test))]
pub fn power_from(ac_line: u8, battery_flag: u8, pct: u8, status_flag: u8) -> Option<Power> {
    if battery_flag == 128 {
        return None;
    }
    Some(Power {
        on_battery: match ac_line {
            0 => Some(true),
            1 => Some(false),
            _ => None,
        },
        battery_pct: (pct <= 100).then_some(pct),
        battery_saver: status_flag == 1,
        power_profile: None,
    })
}

#[cfg(not(any(target_os = "linux", windows)))]
fn process_cpu_time() -> Option<Duration> {
    None
}

#[cfg(not(any(target_os = "linux", windows)))]
fn process_memory() -> (Option<u64>, Option<u64>) {
    (None, None)
}

#[cfg(not(any(target_os = "linux", windows)))]
fn ram() -> (Option<u64>, Option<u64>) {
    (None, None)
}

#[cfg(not(any(target_os = "linux", windows)))]
fn cpu_model() -> Option<String> {
    None
}

#[cfg(not(any(target_os = "linux", windows)))]
fn power() -> Option<Power> {
    None
}

#[cfg(not(any(target_os = "linux", windows)))]
async fn power_profile() -> Option<String> {
    None
}

#[cfg(not(any(target_os = "linux", windows)))]
fn tree_now() -> Vec<Proc> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stat_cpu_skips_a_comm_with_spaces_and_parens() {
        // pid (comm) state ppid pgrp session tty tpgid flags minflt cminflt majflt cmajflt utime stime ...
        let stat = "4242 (pulse (app) x) S 1 4242 4242 0 -1 4194560 100 0 0 0 250 50 0 0 20 0 30 0";
        assert_eq!(parse_stat_cpu(stat, 100), Some(Duration::from_secs(3)));
        assert_eq!(parse_stat_cpu(stat, 0), None);
        assert_eq!(parse_stat_cpu("garbage", 100), None);
    }

    #[test]
    fn kb_fields_read_in_bytes() {
        let status = "Name:\tpulse\nVmRSS:\t  204800 kB\nRssAnon:\t  102400 kB\n";
        assert_eq!(kb_field(status, "VmRSS:"), Some(200 * 1024 * 1024));
        assert_eq!(kb_field(status, "RssAnon:"), Some(100 * 1024 * 1024));
        assert_eq!(kb_field(status, "VmSwap:"), None);
    }

    #[test]
    fn cpu_model_is_the_first_model_name() {
        let info = "processor\t: 0\nvendor_id\t: AuthenticAMD\nmodel name\t: AMD Ryzen 7 7840U\nprocessor\t: 1\nmodel name\t: AMD Ryzen 7 7840U\n";
        assert_eq!(parse_cpu_model(info).as_deref(), Some("AMD Ryzen 7 7840U"));
        assert_eq!(parse_cpu_model("processor\t: 0\n"), None);
    }

    #[test]
    fn cpu_share_is_of_the_whole_machine() {
        let s = |used_ms, wall_ms, cpus| {
            cpu_share(
                Duration::from_millis(used_ms),
                Duration::from_millis(wall_ms),
                cpus,
            )
        };
        assert_eq!(s(250, 250, 1), Some(100.0));
        assert_eq!(s(250, 250, 8), Some(12.5));
        assert_eq!(s(1, 3, 1), Some(33.3));
        assert_eq!(s(10, 0, 4), None);
        // timer slop can't make it more than everything
        assert_eq!(s(300, 250, 1), Some(100.0));
    }

    #[test]
    fn power_reads_the_battery_and_saver() {
        assert_eq!(power_from(1, 128, 255, 0), None, "no battery");
        assert_eq!(
            power_from(0, 0, 42, 1),
            Some(Power {
                on_battery: Some(true),
                battery_pct: Some(42),
                battery_saver: true,
                power_profile: None,
            })
        );
        let unknown = power_from(255, 0, 255, 0).unwrap();
        assert_eq!(unknown.on_battery, None);
        assert_eq!(unknown.battery_pct, None);
    }

    fn proc(pid: u32, ppid: u32, start: u64, name: &str, mem_mb: u64, cpu_ms: u64) -> Proc {
        Proc {
            pid,
            ppid,
            start,
            name: name.into(),
            role: None,
            cpu: Some(Duration::from_millis(cpu_ms)),
            memory: Some(mem_mb * 1024 * 1024),
            private: Some(mem_mb * 512 * 1024),
        }
    }

    /// #607: the WebView2 browser is our child and its renderers its children: all of them count, nothing else does.
    #[test]
    fn descendants_take_the_whole_tree_and_nothing_else() {
        let all = vec![
            proc(1, 0, 0, "explorer.exe", 100, 0),
            proc(10, 1, 5, "pulse-app.exe", 200, 0),
            proc(11, 10, 6, "msedgewebview2.exe", 150, 0),
            proc(12, 11, 7, "msedgewebview2.exe", 400, 0),
            proc(13, 11, 7, "msedgewebview2.exe", 80, 0),
            proc(20, 1, 8, "other.exe", 900, 0),
            // its parent (id 12) died before ours got that id: not ours
            proc(30, 12, 2, "stale.exe", 50, 0),
        ];
        let d: Vec<u32> = descendants(&all, 10).iter().map(|p| p.pid).collect();
        assert_eq!(d, vec![10, 11, 12, 13]);
        assert!(descendants(&all, 99).is_empty());
        // a loop in the parent links can't spin forever
        let looped = vec![proc(1, 2, 0, "a", 1, 0), proc(2, 1, 0, "b", 1, 0)];
        assert_eq!(descendants(&looped, 1).len(), 2);
    }

    #[test]
    fn the_tree_adds_up_memory_and_cpu() {
        let t0 = vec![
            proc(10, 1, 5, "pulse-app.exe", 200, 1_000),
            proc(11, 10, 6, "msedgewebview2.exe", 150, 500),
            proc(12, 11, 7, "msedgewebview2.exe", 400, 2_000),
        ];
        let mut t1 = vec![
            proc(10, 1, 5, "pulse-app.exe", 210, 1_100),
            proc(11, 10, 6, "msedgewebview2.exe", 150, 550),
            proc(12, 11, 7, "msedgewebview2.exe", 420, 2_100),
            // started during the sample: memory counts, CPU doesn't
            proc(14, 11, 9, "msedgewebview2.exe", 30, 5_000),
        ];
        t1[1].private = None;
        let t = summarize_tree(&t0, &t1, Duration::from_millis(250), 4).unwrap();
        assert_eq!(t.processes, 4);
        assert_eq!(t.memory_mb, 210 + 150 + 420 + 30);
        assert_eq!(t.private_mb, (210 + 420 + 30) / 2);
        // 250 ms of CPU over 250 ms on 4 cores
        assert_eq!(t.cpu_pct, Some(25.0));
        assert_eq!(t.children.len(), 3);
        assert_eq!(t.children[0].memory_mb, 420);
        assert_eq!(t.children[2].name, "msedgewebview2.exe");
        assert_eq!(
            summarize_tree(&t0, &[], Duration::from_millis(250), 4),
            None
        );
    }

    #[test]
    fn the_tree_lists_only_the_biggest_children() {
        let mut t1 = vec![proc(10, 1, 5, "pulse-app", 200, 0)];
        t1.extend((0..20).map(|i| proc(100 + i, 10, 6, "WebKitWebProcess", u64::from(i), 0)));
        let t = summarize_tree(&[], &t1, Duration::from_millis(250), 4).unwrap();
        assert_eq!(t.processes, 21);
        assert_eq!(t.children.len(), CHILDREN_LISTED);
        assert_eq!(t.children[0].memory_mb, 19);
        assert_eq!(t.cpu_pct, None, "no earlier read to compare with");
        // the meta has a 12 KB budget: the tree stays a small part of it
        let len = serde_json::to_string(&t).unwrap().len();
        assert!(len < 1024, "{len}");
        for p in &mut t1[1..] {
            p.name = "msedgewebview2.exe".into();
            p.memory = Some(9_999 * 1024 * 1024);
            p.private = p.memory;
            p.role = Some(webview_role(
                "--type=utility --utility-sub-type=network.mojom.NetworkServiceWithAVeryLongName",
            ));
        }
        // ... still, with every child at its longest role and biggest figures
        let t = summarize_tree(&[], &t1, Duration::from_millis(250), 4).unwrap();
        let len = serde_json::to_string(&t).unwrap().len();
        assert!(len < 1536, "{len}");
    }

    /// #758: the same labels as `scripts/perf/sample-windows.ps1`, so a report and a perf run read alike.
    #[test]
    fn webview_roles_match_the_perf_script() {
        let exe = r#""C:\Program Files (x86)\Microsoft\EdgeWebView\Application\131.0\msedgewebview2.exe""#;
        let role = |args: &str| webview_role(&format!("{exe} {args}"));
        assert_eq!(
            role(
                r#"--embedded-browser-webview=1 --user-data-dir="C:\Users\alex\AppData\Local\pulse\EBWebView""#
            ),
            "webview-browser"
        );
        assert_eq!(
            role("--type=renderer --service-sandbox-type=none --lang=en-US"),
            "webview-renderer"
        );
        assert_eq!(
            role("--type=gpu-process --gpu-preferences=x"),
            "webview-gpu"
        );
        assert_eq!(
            role(r#"--type=crashpad-handler "--database=C:\Users\alex\x""#),
            "webview-crashpad"
        );
        assert_eq!(
            role("--type=utility --utility-sub-type=network.mojom.NetworkService --lang=en-US"),
            "webview-utility:NetworkService"
        );
        assert_eq!(
            role("--type=utility --utility-sub-type=audio.mojom.AudioService"),
            "webview-utility:AudioService"
        );
        assert_eq!(
            role("--type=utility --utility-sub-type=storage.mojom.StorageService"),
            "webview-utility:StorageService"
        );
        assert_eq!(role("--type=utility"), "webview-utility");
        assert_eq!(role("--type=ppapi-broker"), "webview-ppapi-broker");
        // a lookalike switch isn't `--type=`; a quoted one still is
        assert_eq!(role("--service-sandbox-type=utility"), "webview-browser");
        assert_eq!(role(r#""--type=renderer""#), "webview-renderer");
        // only the label comes out: never a path or a user folder, however the switch is written
        let odd = webview_role(r#"--type=renderer\Users\alex --type=x"#);
        assert_eq!(odd, "webview-renderer");
        let long = webview_role(&format!("--type={}", "a".repeat(200)));
        assert_eq!(long.len(), ROLE_MAX);
        assert!(!role("--type=utility --utility-sub-type=C:\\Users\\alex").contains("alex"));
    }

    #[test]
    fn webkit_roles_from_cut_names() {
        assert_eq!(
            webkit_role("WebKitWebProces").as_deref(),
            Some("webkit-web")
        );
        assert_eq!(
            webkit_role("WebKitWebProcess").as_deref(),
            Some("webkit-web")
        );
        assert_eq!(
            webkit_role("WebKitNetworkPr").as_deref(),
            Some("webkit-network")
        );
        assert_eq!(
            webkit_role("WebKitGPUProces").as_deref(),
            Some("webkit-gpu")
        );
        assert_eq!(webkit_role("ffmpeg"), None);
    }

    #[test]
    fn stat_reads_parent_start_and_name() {
        // ... field 22 (starttime) is the 20th after the comm
        let stat = "4242 (WebKitWebProcess) S 4000 4242 4242 0 -1 4194560 100 0 0 0 250 50 0 0 20 0 30 0 987654 0 0";
        let p = parse_stat_proc(4242, stat, 100).unwrap();
        assert_eq!((p.pid, p.ppid, p.start), (4242, 4000, 987654));
        assert_eq!(p.name, "WebKitWebProcess");
        assert_eq!(p.cpu, Some(Duration::from_secs(3)));
        assert_eq!(parse_stat_proc(1, "1 (x) S", 100), None);
    }

    #[test]
    fn names_are_file_names_only() {
        assert_eq!(exe_name("C:\\Users\\alex\\AppData\\x.exe"), "x.exe");
        assert_eq!(exe_name("/home/alex/bin/tool"), "tool");
        assert_eq!(exe_name(&"a".repeat(80)).len(), 40);
    }

    fn supply(
        kind: &str,
        scope: Option<&str>,
        online: Option<&str>,
        status: Option<&str>,
        cap: Option<&str>,
    ) -> Supply {
        Supply {
            kind: kind.into(),
            scope: scope.map(Into::into),
            online: online.map(Into::into),
            status: status.map(Into::into),
            capacity: cap.map(Into::into),
        }
    }

    /// #607: Linux reads the battery from `/sys/class/power_supply`, like Windows' `GetSystemPowerStatus`.
    #[test]
    fn linux_power_from_the_supplies() {
        let plugged = [
            supply("Mains", None, Some("1"), None, None),
            supply("Battery", None, None, Some("Not charging"), Some("100")),
            supply("USB", Some("System"), Some("0"), None, None),
        ];
        let p = power_from_supplies(&plugged).unwrap();
        assert_eq!((p.on_battery, p.battery_pct), (Some(false), Some(100)));
        let unplugged = [
            supply("Mains", None, Some("0"), None, None),
            supply("Battery", None, None, Some("Discharging"), Some("57")),
        ];
        let p = power_from_supplies(&unplugged).unwrap();
        assert_eq!((p.on_battery, p.battery_pct), (Some(true), Some(57)));
        // a desktop with only a wireless mouse's battery has none
        assert_eq!(
            power_from_supplies(&[supply(
                "Battery",
                Some("Device"),
                None,
                Some("Discharging"),
                Some("80")
            )]),
            None
        );
        assert_eq!(power_from_supplies(&[]), None);
    }

    #[test]
    fn the_power_profile_joins_the_battery() {
        let p = with_profile(None, Some("power-saver".into())).unwrap();
        assert!(p.battery_saver);
        assert_eq!(p.power_profile.as_deref(), Some("power-saver"));
        assert_eq!(p.on_battery, None);
        let base = Power {
            on_battery: Some(true),
            battery_pct: Some(40),
            ..Default::default()
        };
        let p = with_profile(Some(base.clone()), Some("balanced".into())).unwrap();
        assert!(!p.battery_saver);
        assert_eq!(p.on_battery, Some(true));
        assert_eq!(with_profile(Some(base.clone()), None), Some(base));
        assert_eq!(clean_profile("balanced\n").as_deref(), Some("balanced"));
        assert_eq!(clean_profile("low-power"), Some("low-power".into()));
        assert_eq!(clean_profile("/home/alex"), None);
        assert_eq!(clean_profile(""), None);
    }

    #[tokio::test]
    async fn gather_fills_what_this_os_has() {
        let s = gather().await;
        assert!(s.logical_cpus.is_some_and(|n| n > 0));
        #[cfg(any(target_os = "linux", windows))]
        {
            assert!(s.ram_total_mb.is_some_and(|t| t > 0));
            assert!(s.process.memory_mb.is_some());
            assert!(s.process.cpu_pct.is_some());
            let tree = s
                .process_tree
                .as_ref()
                .expect("the tree has at least this process");
            assert!(tree.processes >= 1);
            assert!(tree.memory_mb > 0);
        }
        let v = serde_json::to_value(&s).unwrap();
        assert!(v["process"].is_object());
    }
}
