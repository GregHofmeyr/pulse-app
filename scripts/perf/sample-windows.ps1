<#
.SYNOPSIS
  Samples CPU / RAM of Pulse (pulse-app.exe + its WebView2 process tree) on Windows.

.DESCRIPTION
  Read-only. Needs no admin rights and no installs (Windows PowerShell 5.1 or PowerShell 7).
  Every -IntervalSeconds it finds pulse-app.exe and all descendants, labels each by role,
  and writes one CSV row per role per tick (roles seen earlier but absent now get zero rows).
  Ctrl+C stops early and still prints the summary.

  Roles: pulse-app, webview-browser, webview-renderer, webview-gpu, webview-utility:<sub>,
         webview-crashpad, webview-<other type>, webview-unknown, other.

  CPU is percent of ONE core (200 = two cores busy), from TotalProcessorTime deltas.

.PARAMETER IntervalSeconds  Seconds between samples (default 2).
.PARAMETER DurationSeconds  Total run time (default 600 = 10 min).
.PARAMETER Label            Free-text tag stored in every row and the filename (e.g. idle, voice-liquid).
.PARAMETER OutDir           Where CSVs go (default: $HOME\pulse-perf).
.PARAMETER Threads          Also write a second CSV with the 10 hottest pulse-app.exe threads per tick.
#>
[CmdletBinding()]
param(
    [ValidateRange(1, 3600)][double]$IntervalSeconds = 2,
    [int]$DurationSeconds = 600,
    [string]$Label = '',
    [string]$OutDir = (Join-Path $HOME 'pulse-perf'),
    [switch]$Threads
)

$ErrorActionPreference = 'Stop'
$inv = [System.Globalization.CultureInfo]::InvariantCulture
$freq = [double][System.Diagnostics.Stopwatch]::Frequency

function F([double]$v) { return $v.ToString('0.##', $inv) }

function Get-Role($proc) {
    $name = [string]$proc.Name
    if ($name -ieq 'pulse-app.exe') { return 'pulse-app' }
    if ($name -ieq 'msedgewebview2.exe') {
        $cl = [string]$proc.CommandLine
        if ($cl -match '--type=([\w-]+)') {
            $type = $Matches[1]
            switch ($type) {
                'renderer' { return 'webview-renderer' }
                'gpu-process' { return 'webview-gpu' }
                'crashpad-handler' { return 'webview-crashpad' }
                'utility' {
                    if ($cl -match '--utility-sub-type=([\w.]+)') {
                        $sub = $Matches[1]
                        $dot = $sub.LastIndexOf('.')
                        if ($dot -ge 0) { $sub = $sub.Substring($dot + 1) }
                        return 'webview-utility:' + $sub
                    }
                    return 'webview-utility'
                }
                default { return 'webview-' + $type }
            }
        }
        if ($cl) { return 'webview-browser' }
        return 'webview-unknown'   # command line not readable
    }
    return 'other'
}

$script:roleCache = @{}

# pid -> role for every pulse-app.exe and all descendants.
function Get-PulseTree {
    $all = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId, ParentProcessId, Name, CommandLine, CreationDate)
    $kids = @{}
    $created = @{}
    foreach ($p in $all) {
        $created[[int]$p.ProcessId] = $p.CreationDate
        $pp = [int]$p.ParentProcessId
        if (-not $kids.ContainsKey($pp)) { $kids[$pp] = New-Object System.Collections.ArrayList }
        [void]$kids[$pp].Add($p)
    }
    $result = @{}
    $queue = New-Object System.Collections.Queue
    foreach ($p in $all) {
        if ($p.Name -ieq 'pulse-app.exe') {
            $result[[int]$p.ProcessId] = Cached-Role $p
            $queue.Enqueue([int]$p.ProcessId)
        }
    }
    while ($queue.Count -gt 0) {
        $id = $queue.Dequeue()
        if (-not $kids.ContainsKey($id)) { continue }
        foreach ($c in $kids[$id]) {
            $cid = [int]$c.ProcessId
            if ($result.ContainsKey($cid) -or $cid -eq $id) { continue }
            # PID reuse guard: a real child cannot be older than its parent.
            if ($c.CreationDate -and $created[$id] -and ($c.CreationDate -lt $created[$id])) { continue }
            $result[$cid] = Cached-Role $c
            $queue.Enqueue($cid)
        }
    }
    return $result
}

function Cached-Role($p) {
    $key = '{0}|{1}' -f $p.ProcessId, $p.CreationDate.Ticks
    if (-not $script:roleCache.ContainsKey($key)) { $script:roleCache[$key] = Get-Role $p }
    return $script:roleCache[$key]
}

# pid -> private working set bytes (the Task Manager "Memory" figure).
function Get-PrivateWs {
    $map = @{}
    $items = Get-CimInstance -ClassName Win32_PerfFormattedData_PerfProc_Process `
        -Filter "Name LIKE 'pulse-app%' OR Name LIKE 'msedgewebview2%'" -Property IDProcess, WorkingSetPrivate
    foreach ($i in $items) { $map[[int]$i.IDProcess] = [double]$i.WorkingSetPrivate }
    return $map
}

# rows: objects with tick, role, cpu, pws, com. Returns role -> stats, plus TOTAL (sum per tick, then averaged).
function Get-Stats($rows) {
    $acc = @{}
    $tot = @{}
    foreach ($r in $rows) {
        if (-not $acc.ContainsKey($r.role)) {
            $acc[$r.role] = @{ cpu = 0.0; mcpu = 0.0; pws = 0.0; mpws = 0.0; com = 0.0; mcom = 0.0 }
        }
        $a = $acc[$r.role]
        $a.cpu += $r.cpu; $a.pws += $r.pws; $a.com += $r.com
        if ($r.cpu -gt $a.mcpu) { $a.mcpu = $r.cpu }
        if ($r.pws -gt $a.mpws) { $a.mpws = $r.pws }
        if ($r.com -gt $a.mcom) { $a.mcom = $r.com }
        if (-not $tot.ContainsKey($r.tick)) { $tot[$r.tick] = @{ cpu = 0.0; pws = 0.0; com = 0.0 } }
        $t = $tot[$r.tick]
        $t.cpu += $r.cpu; $t.pws += $r.pws; $t.com += $r.com
    }
    $n = $tot.Count
    if ($n -eq 0) { return $null }
    $out = @{}
    foreach ($k in $acc.Keys) {
        $a = $acc[$k]   # absent ticks count as zero
        $out[$k] = @{ AvgCpu = $a.cpu / $n; MaxCpu = $a.mcpu; AvgPws = $a.pws / $n; MaxPws = $a.mpws; AvgCom = $a.com / $n; MaxCom = $a.mcom }
    }
    $s = @{ cpu = 0.0; pws = 0.0; com = 0.0 }
    $m = @{ cpu = 0.0; pws = 0.0; com = 0.0 }
    foreach ($t in $tot.Values) {
        foreach ($f in 'cpu', 'pws', 'com') {
            $s[$f] += $t[$f]
            if ($t[$f] -gt $m[$f]) { $m[$f] = $t[$f] }
        }
    }
    $out['TOTAL'] = @{ AvgCpu = $s.cpu / $n; MaxCpu = $m.cpu; AvgPws = $s.pws / $n; MaxPws = $m.pws; AvgCom = $s.com / $n; MaxCom = $m.com }
    return $out
}

function Write-Summary($rows) {
    $st = Get-Stats $rows
    if (-not $st) { Write-Host 'No samples collected.'; return }
    Write-Host ''
    Write-Host 'Summary per role. CPU = % of one core; PrivWS = private working set MB (Task Manager "Memory"); Commit = private bytes MB.'
    $st.Keys | Sort-Object { if ($_ -eq 'TOTAL') { 1 } else { 0 } }, { $_ } | ForEach-Object {
        $s = $st[$_]
        [pscustomobject]@{
            Role = $_
            AvgCpu = [math]::Round($s.AvgCpu, 1); MaxCpu = [math]::Round($s.MaxCpu, 1)
            AvgPrivWS = [math]::Round($s.AvgPws, 1); MaxPrivWS = [math]::Round($s.MaxPws, 1)
            AvgCommit = [math]::Round($s.AvgCom, 1); MaxCommit = [math]::Round($s.MaxCom, 1)
        }
    } | Format-Table -AutoSize | Out-String | Write-Host
}

# Append lines, retrying if another program (e.g. Excel) has the file open.
function Append-Lines([string]$path, $lines) {
    if (-not $lines -or @($lines).Count -eq 0) { return $true }
    for ($i = 0; $i -lt 3; $i++) {
        try { Add-Content -Path $path -Encoding UTF8 -Value $lines -ErrorAction Stop; return $true }
        catch { Start-Sleep -Milliseconds 200 }
    }
    return $false
}

if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$safeLabel = ($Label -replace '[^\w.-]', '_')
$base = 'pulse-perf-' + $stamp
if ($safeLabel) { $base += '-' + $safeLabel }
$csv = Join-Path $OutDir ($base + '.csv')
$threadCsv = Join-Path $OutDir ($base + '-threads.csv')
$labelCsv = '"' + $Label.Replace('"', '""') + '"'

$tree = Get-PulseTree
if ($tree.Count -eq 0) {
    Write-Warning 'pulse-app.exe is not running. Start Pulse, then re-run.'
    exit 1
}

Set-Content -Path $csv -Encoding UTF8 -Value 'timestamp,label,elapsed_s,role,procs,cpu_pct,working_set_mb,private_ws_mb,private_commit_mb,handles,threads'
if ($Threads) { Set-Content -Path $threadCsv -Encoding UTF8 -Value 'timestamp,label,elapsed_s,tid,cpu_pct,state' }
Write-Host ('Sampling every {0}s for {1}s -> {2}  (Ctrl+C to stop early; do not open the CSV meanwhile)' -f $IntervalSeconds, $DurationSeconds, $csv)

$prevCpu = @{}       # pid -> @{ cpu; t }
$prevThr = @{}       # tid -> @{ cpu; t }
$knownRoles = @{}
$haveBaseline = $false
$allRows = New-Object System.Collections.ArrayList
$start = Get-Date
$tick = 0
$emptyTicks = 0
$warnedThreads = $false
$warnedPws = $false
$warnedFail = $false
$warnedWrite = $false

try {
    while ($true) {
        $tickStart = Get-Date
        $elapsed = ($tickStart - $start).TotalSeconds
        if ($elapsed -gt $DurationSeconds) { break }

        $tree = Get-PulseTree
        if ($tree.Count -eq 0) {
            $emptyTicks++
            if ($emptyTicks -ge 3) { Write-Warning 'pulse-app.exe has exited; stopping.'; break }
        } else {
            $emptyTicks = 0
            $tick++
            $pws = @{}
            try { $pws = Get-PrivateWs }
            catch {
                if (-not $warnedPws) { Write-Warning ('Private working set unavailable (column will be 0): ' + $_.Exception.Message); $warnedPws = $true }
            }
            $procs = @(Get-Process -Id @($tree.Keys) -ErrorAction SilentlyContinue)
            $agg = @{}
            $newCpu = @{}
            $tickFail = 0
            foreach ($p in $procs) {
                try {
                    $id = [int]$p.Id
                    $role = $tree[$id]
                    $pct = 0.0
                    try {
                        $sec = $p.TotalProcessorTime.TotalSeconds
                        $stamp2 = [System.Diagnostics.Stopwatch]::GetTimestamp()
                        if ($prevCpu.ContainsKey($id)) {
                            $dtp = ($stamp2 - $prevCpu[$id].t) / $freq
                            if ($dtp -gt 0) { $pct = [math]::Max(0.0, ($sec - $prevCpu[$id].cpu) / $dtp * 100.0) }
                        }
                        $newCpu[$id] = @{ cpu = $sec; t = $stamp2 }
                    } catch { $tickFail++ }   # CPU unreadable: still record memory/handles/threads below
                    $ws = [double]$p.WorkingSet64
                    $com = [double]$p.PrivateMemorySize64
                    $h = [int]$p.HandleCount
                    $th = [int]$p.Threads.Count
                    $pw = 0.0
                    if ($pws.ContainsKey($id)) { $pw = $pws[$id] }
                    if (-not $agg.ContainsKey($role)) {
                        $agg[$role] = @{ n = 0; cpu = 0.0; ws = 0.0; pws = 0.0; com = 0.0; h = 0; t = 0 }
                    }
                    $a = $agg[$role]
                    $a.n++; $a.cpu += $pct; $a.ws += $ws; $a.pws += $pw; $a.com += $com; $a.h += $h; $a.t += $th
                } catch {
                    $tickFail++
                    continue
                }
            }
            $prevCpu = $newCpu
            foreach ($r in $agg.Keys) { $knownRoles[$r] = $true }

            if ($haveBaseline) {
                $ts = $tickStart.ToString('s')
                $lines = New-Object System.Collections.ArrayList
                foreach ($role in ($knownRoles.Keys | Sort-Object)) {
                    $a = @{ n = 0; cpu = 0.0; ws = 0.0; pws = 0.0; com = 0.0; h = 0; t = 0 }
                    if ($agg.ContainsKey($role)) { $a = $agg[$role] }
                    [void]$allRows.Add([pscustomobject]@{
                        tick = $tick; role = $role; cpu = $a.cpu; pws = $a.pws / 1MB; com = $a.com / 1MB })
                    [void]$lines.Add(('{0},{1},{2},{3},{4},{5},{6},{7},{8},{9},{10}' -f `
                        $ts, $labelCsv, (F $elapsed), $role, $a.n, (F $a.cpu), (F ($a.ws / 1MB)),
                        (F ($a.pws / 1MB)), (F ($a.com / 1MB)), $a.h, $a.t))
                }
                if (-not (Append-Lines $csv $lines) -and -not $warnedWrite) {
                    Write-Warning 'Could not write to the CSV (is it open in Excel?). Skipping ticks until it is free.'
                    $warnedWrite = $true
                }
            }

            if ($Threads) {
                $newThr = @{}
                $hot = New-Object System.Collections.ArrayList
                $main = $procs | Where-Object { $tree[[int]$_.Id] -eq 'pulse-app' } | Select-Object -First 1
                if ($main) {
                    try {
                        foreach ($t in $main.Threads) {
                            try {
                                $sec = $t.TotalProcessorTime.TotalSeconds
                                $st2 = [System.Diagnostics.Stopwatch]::GetTimestamp()
                                $tid = [int]$t.Id
                                $newThr[$tid] = @{ cpu = $sec; t = $st2 }
                                if ($prevThr.ContainsKey($tid)) {
                                    $dtt = ($st2 - $prevThr[$tid].t) / $freq
                                    if ($dtt -gt 0) {
                                        $tp = [math]::Max(0.0, ($sec - $prevThr[$tid].cpu) / $dtt * 100.0)
                                        [void]$hot.Add([pscustomobject]@{ tid = $tid; pct = $tp; state = [string]$t.ThreadState })
                                    }
                                }
                            } catch { continue }
                        }
                    } catch {
                        if (-not $warnedThreads) { Write-Warning ('Thread data unavailable: ' + $_.Exception.Message); $warnedThreads = $true }
                    }
                }
                $prevThr = $newThr
                if ($haveBaseline -and $hot.Count -gt 0) {
                    $ts = $tickStart.ToString('s')
                    $tl = @($hot | Sort-Object pct -Descending | Select-Object -First 10 | ForEach-Object {
                        '{0},{1},{2},{3},{4},{5}' -f $ts, $labelCsv, (F $elapsed), $_.tid, (F $_.pct), $_.state
                    })
                    [void](Append-Lines $threadCsv $tl)
                }
            }

            if (-not $warnedFail -and $procs.Count -gt 0 -and ($tickFail * 2) -ge $procs.Count) {
                Write-Warning ('{0} of {1} processes could not be read. If Pulse runs elevated (as admin), run this shell at the same privilege level, or CPU/RAM will read as zero.' -f $tickFail, $procs.Count)
                $warnedFail = $true
            }
            $haveBaseline = $true
        }

        $sleepMs = [int](($IntervalSeconds * 1000) - ((Get-Date) - $tickStart).TotalMilliseconds)
        if ($sleepMs -gt 0) { Start-Sleep -Milliseconds $sleepMs }
    }
}
finally {
    Write-Host ''
    Write-Host ('CSV: ' + $csv)
    if ($Threads) { Write-Host ('Threads CSV: ' + $threadCsv) }
    Write-Summary $allRows
}
