# Windows performance sampling

Read-only CPU/RAM sampling of Pulse on Windows. No admin, no installs; works in
Windows PowerShell 5.1 and PowerShell 7.

`sample-windows.ps1` finds `pulse-app.exe` and every descendant (the WebView2
tree), labels each process by role (`pulse-app`, `webview-browser`,
`webview-renderer`, `webview-gpu`, `webview-utility`, ...) and writes one CSV row
per role per sample: CPU % of one core, working set, private MB, handles,
threads. It prints an avg/max CPU and private-MB summary at the end (also on
Ctrl+C).

```powershell
# Start Pulse first. If scripts are blocked: powershell -ExecutionPolicy Bypass -File ...
.\scripts\perf\sample-windows.ps1 -Label idle -DurationSeconds 300
.\scripts\perf\sample-windows.ps1 -Label voice-liquid -DurationSeconds 300 -Threads
.\scripts\perf\compare.ps1 .\pulse-perf-<idle>.csv .\pulse-perf-<voice-liquid>.csv
```

Options: `-IntervalSeconds` (default 2), `-DurationSeconds` (default 600),
`-Label`, `-OutDir` (default current directory), `-Threads` (also writes
`*-threads.csv` with the 10 hottest `pulse-app.exe` threads per sample, to spot a
spinning thread).

Notes: CPU is summed per role, so 200 means two cores busy. The first sample is
a baseline and is not written. Keep the machine and window state the same between
runs you intend to compare.
