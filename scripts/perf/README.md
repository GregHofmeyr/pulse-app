# Windows performance sampling

Read-only CPU/RAM sampling of Pulse on Windows. No admin, no installs; works in
Windows PowerShell 5.1 and PowerShell 7.

`sample-windows.ps1` finds `pulse-app.exe` and every descendant (the WebView2
tree), labels each process by role and writes one CSV row per role per sample to
`%USERPROFILE%\pulse-perf\pulse-perf-<timestamp>-<label>.csv`. It prints a summary
(avg/max per role plus a TOTAL) at the end, also on Ctrl+C. Do not open the CSV
(Excel locks it) while sampling; open it after the run.

## Run it

Start Pulse, then in PowerShell from the repo root (or wherever the scripts are).
If the files came from a zip, first run
`Get-ChildItem .\scripts\perf\*.ps1 | Unblock-File`. Each command bypasses the
execution policy for that one run only (group policy can override Bypass; if it
still refuses, ask IT or copy the script text into a PowerShell prompt).

```powershell
# 0. Quick 20 s smoke test first (should print a summary with a pulse-app row):
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\perf\sample-windows.ps1 -Label test -DurationSeconds 20

# 1. Idle, 5 minutes:
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\perf\sample-windows.ps1 -Label idle -DurationSeconds 300 -Threads

# 2. In a voice channel with a ring style on, 5 minutes:
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\perf\sample-windows.ps1 -Label voice-liquid -DurationSeconds 300 -Threads

# 3. Compare (latest idle vs latest voice-liquid):
$dir = Join-Path $HOME 'pulse-perf'
$idle  = (Get-ChildItem $dir -Filter "pulse-perf-*-idle.csv" | Where-Object { $_.Name -match '^pulse-perf-\d{8}-\d{6}-idle\.csv$' } | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
$voice = (Get-ChildItem $dir -Filter "pulse-perf-*-voice-liquid.csv" | Where-Object { $_.Name -match '^pulse-perf-\d{8}-\d{6}-voice-liquid\.csv$' } | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\perf\compare.ps1 $idle $voice
```

Options: `-IntervalSeconds` (default 2, minimum 1; 2-5 s recommended), `-DurationSeconds` (default 600),
`-Label`, `-OutDir` (default `$HOME\pulse-perf`), `-Threads`.

## Columns

- `cpu_pct`: percent of one core, summed over the role's processes (200 = two
  cores busy). The first sample is a baseline and is not written.
- `working_set_mb`: working set; shared pages are counted in every process that
  maps them, so the sum over-counts.
- `private_ws_mb`: private working set, the "Memory" figure Task Manager shows.
  Best number for comparing RAM. Reads 0 if the performance counter class is
  unavailable (a warning is printed).
- `private_commit_mb`: private bytes (committed memory), not the same as the
  above.
- `handles`, `threads`: summed per role. `procs`: process count in the role.

Short-lived processes are undercounted: they lose their first and last
interval (the first has no CPU baseline, the last is gone before it is read).

Roles that existed earlier in the run but are gone get zero rows, and averages
treat absent samples as zero. TOTAL sums all roles per sample, then averages.

## Privilege

Run the shell at the same privilege level as Pulse. If Pulse is elevated and the
shell is not, reads fail and values come out zero; the script warns once.

## Hot threads (`-Threads`)

Writes `*-threads.csv` with the 10 busiest `pulse-app.exe` threads per sample
(`tid`, `cpu_pct`). A thread pinned near 100 across many samples is a spinner.
To see what it is doing: open Process Explorer (Sysinternals), double-click
`pulse-app.exe`, Threads tab, find the TID, and click Stack (needs symbols and
may need admin). Start addresses are not recorded because they are
`RtlUserThreadStart` for nearly every thread.
