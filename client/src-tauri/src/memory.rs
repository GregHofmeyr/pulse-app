//! Giving memory back to the system after a call (Linux, glibc). A call's audio chain (DeepFilterNet, libwebrtc)
//! allocates tens of MB on its own threads; freed, glibc keeps those pages in the threads' arenas, so the process
//! looks as big as it was in the call. `malloc_trim` returns the free ones. Elsewhere this does nothing: Windows'
//! heap gives freed memory back by itself.

use std::time::Duration;

/// How long after leaving to trim: the call's pipeline and room close in the background after the leave returns.
pub const TRIM_AFTER: Duration = Duration::from_secs(5);

/// After leaving a call: wait [`TRIM_AFTER`], then, if `still_out()` (no new call meanwhile), trim on a blocking
/// thread. Cheap (a few ms walking the free lists) and harmless: it only returns pages nothing uses.
pub fn trim_after_call(still_out: impl FnOnce() -> bool + Send + 'static) {
    // on the runtime the caller (a command) runs on, which is the app's
    tokio::spawn(async move {
        tokio::time::sleep(TRIM_AFTER).await;
        if still_out() {
            let _ = tokio::task::spawn_blocking(release_freed).await;
        }
    });
}

/// Return freed heap pages to the system; true if any were (Linux with glibc only).
pub fn release_freed() -> bool {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        // SAFETY: malloc_trim only releases free memory at the top of each arena and unused whole pages inside them;
        // it takes glibc's own arena locks, so it is safe from any thread at any time.
        let released = unsafe { libc::malloc_trim(0) } == 1;
        tracing::debug!(released, "memory: trimmed after a call");
        released
    }
    #[cfg(not(all(target_os = "linux", target_env = "gnu")))]
    false
}

/// Async runtime worker threads (L4 in docs/superpowers/research/opt-client.md): at most 4, not one per logical
/// CPU. The core's async work is I/O (HTTP, the gateway, IPC); audio, video and image work run on their own threads
/// or the blocking pool, and `block_in_place` hands a worker's other tasks to the rest. Each idle worker is a stack
/// plus, on Linux, a malloc arena of its own.
pub const MAX_WORKERS: usize = 4;

/// The worker count for a machine with `cpus` logical CPUs.
pub fn workers(cpus: usize) -> usize {
    cpus.clamp(1, MAX_WORKERS)
}

/// Build the async runtime Tauri and everything spawned on it use, with [`workers`] threads. Call before
/// `tauri::Builder::default()`.
pub fn install_runtime() {
    let cpus = std::thread::available_parallelism().map_or(MAX_WORKERS, |n| n.get());
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(workers(cpus))
        .thread_name("pulse-rt")
        .enable_all()
        .build()
        .expect("the async runtime starts");
    // Tauri keeps the handle; the runtime itself lives as long as the app (it is the app's runtime).
    tauri::async_runtime::set(rt.handle().clone());
    std::mem::forget(rt);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn at_most_four_workers_and_never_none() {
        assert_eq!(workers(32), 4);
        assert_eq!(workers(4), 4);
        assert_eq!(workers(2), 2);
        assert_eq!(workers(1), 1);
        assert_eq!(workers(0), 1);
    }

    #[test]
    fn releasing_freed_memory_is_safe_to_call() {
        // a big allocation freed, then trimmed: no crash, and on glibc something comes back
        drop(vec![1u8; 64 * 1024 * 1024]);
        let r = release_freed();
        #[cfg(not(all(target_os = "linux", target_env = "gnu")))]
        assert!(!r);
        let _ = r;
    }

    #[tokio::test(start_paused = true)]
    async fn the_trim_waits_then_asks_whether_still_out_of_a_call() {
        let asked = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let a = asked.clone();
        trim_after_call(move || {
            a.store(true, std::sync::atomic::Ordering::SeqCst);
            false
        });
        // paused time: this sleep jumps the clock past the trim's own
        tokio::time::sleep(TRIM_AFTER + Duration::from_millis(10)).await;
        for _ in 0..10 {
            tokio::task::yield_now().await;
        }
        assert!(asked.load(std::sync::atomic::Ordering::SeqCst));
    }
}
