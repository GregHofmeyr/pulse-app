<#
.SYNOPSIS
  Samples CPU / RAM of Pulse (pulse-app.exe + its WebView2 process tree) on Windows.

.DESCRIPTION
  Read-only. Needs no admin rights and no installs (Windows PowerShell 5.1 or PowerShell 7).
  Every -IntervalSeconds it finds pulse-app.exe and all descendants, labels each by role,
  and writes one CSV row per role per tick. Ctrl+C stops early and still prints the summary.

  Roles: pulse-app, webview-browser, webview-renderer, webview-gpu, webview-utility,
         webview-crashpad, webview-<other type>, other.

  CPU is percent of ONE core (200 = two cores busy), from TotalProcessorTime deltas.

.PARAMETER IntervalSeconds  Seconds between samples (default 2).
.PARAMETER DurationSeconds  Total run time (default 600 = 10 min).
.PARAMETER Label            Free-text tag stored in every row and the filename (e.g. idle, voice-liquid).
.PARAMETER OutDir           Where CSVs go (default: current directory).
.PARAMETER Threads          Also write a second CSV with the 10 hottest pulse-app.exe threads per tick.

.EXAMPLE
  .\sample-windows.ps1 -Label idle -DurationSeconds 300
#>
[CmdletBinding()]
param(
    [double]$IntervalSeconds = 2,
    [int]$DurationSeconds = 600,
    [string]$Label = '',
    [string]$OutDir = (Get-Location).Path,
    [switch]$Threads
)

$ErrorActionPreference = 'Stop'
$inv = [System.Globalization.CultureInfo]::InvariantCulture

function F([double]$v) { return $v.ToString('0.##', $inv) }

function Get-Role($proc) {
    $name = [string]$proc.Name
    if ($name -ieq 'pulse-app.exe') { return 'pulse-app' }
    if ($name -ieq 'msedgewebview2.exe') {
        $cl = [string]$proc.CommandLine
        if ($cl -match '--type=([\w-]+)') {
            switch ($Matches[1]) {
                'renderer'        { return 'webview-renderer' }
                'gpu-process'     { return 'webview-gpu' }
                'utility'         { return 'webview-utility' }
                'crashpad-handler' { return 'webview-crashpad' }
                default           { return 'webview-' + $Matches[1] }
            }
        }
        if ($cl) { return 'webview-browser' }
        return 'webview-unknown'   # command line not readable
    }
    return 'other'
}

# pid -> @{ Role; Name } for every pulse-app.exe and all descendants.
function Get-PulseTree {
    $all = @(Get-CimInstance Win32_Process)
    $kids = @{}
    foreach ($p in $all) {
        $pp = [int]$p.ParentProcessId
        if (-not $kids.ContainsKey($pp)) { $kids[$pp] = New-Object System.Collections.ArrayList }
        [void]$kids[$pp].Add($p)
    }
    $result = @{}
    $queue = New-Object System.Collections.Queue
    foreach ($p in $all) {
        if ($p.Name -ieq 'pulse-app.exe') { $result[[int]$p.ProcessId] = Get-Role $p; $queue.Enqueue([int]$p.ProcessId) }
    }
    while ($queue.Count -gt 0) {
        $id = $queue.Dequeue()
        if (-not $kids.ContainsKey($id)) { continue }
        foreach ($c in $kids[$id]) {
            $cid = [int]$c.ProcessId
            if ($result.ContainsKey($cid) -or $cid -eq $id) { continue }   # guard against pid reuse loops
            $result[$cid] = Get-Role $c
            $queue.Enqueue($cid)
        }
    }
    return $result
}

function Write-Summary($rows) {
    if (-not $rows -or $rows.Count -eq 0) { Write-Host 'No samples collected.'; return }
    Write-Host ''
    Write-Host 'Summary (per role; CPU = % of one core)'
    $rows | Group-Object role | Sort-Object Name | ForEach-Object {
        $g = $_.Group
        [pscustomobject]@{
            Role       = $_.Name
            Samples    = $g.Count
            AvgCpu     = [math]::Round(($g | Measure-Object cpu_pct -Average).Average, 1)
            MaxCpu     = [math]::Round(($g | Measure-Object cpu_pct -Maximum).Maximum, 1)
            AvgPrivMB  = [math]::Round(($g | Measure-Object private_mb -Average).Average, 1)
            MaxPrivMB  = [math]::Round(($g | Measure-Object private_mb -Maximum).Maximum, 1)
        }
    } | Format-Table -AutoSize | Out-String | Write-Host
}

if ($IntervalSeconds -le 0) { throw 'IntervalSeconds must be > 0' }
if (-not (Test-Path $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }

$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$safeLabel = ($Label -replace '[^\w.-]', '_')
$base = 'pulse-perf-' + $stamp
if ($safeLabel) { $base += '-' + $safeLabel }
$csv = Join-Path $OutDir ($base + '.csv')
$threadCsv = Join-Path $OutDir ($base + '-threads.csv')

$tree = Get-PulseTree
if ($tree.Count -eq 0) {
    Write-Warning 'pulse-app.exe is not running. Start Pulse, then re-run.'
    exit 1
}

Set-Content -Path $csv -Encoding UTF8 -Value 'timestamp,label,elapsed_s,role,procs,cpu_pct,working_set_mb,private_mb,handles,threads'
if ($Threads) {
    Set-Content -Path $threadCsv -Encoding UTF8 -Value 'timestamp,label,elapsed_s,tid,cpu_pct,start_address,state'
}
Write-Host ('Sampling every {0}s for {1}s -> {2}  (Ctrl+C to stop early)' -f $IntervalSeconds, $DurationSeconds, $csv)

$prevCpu = @{}      # pid -> cumulative CPU seconds
$prevThr = @{}      # tid -> cumulative CPU seconds
$prevTime = $null
$allRows = New-Object System.Collections.ArrayList
$start = Get-Date
$emptyTicks = 0
$warnedThreads = $false

try {
    while ($true) {
        $now = Get-Date
        $elapsed = ($now - $start).TotalSeconds
        if ($elapsed -gt $DurationSeconds) { break }

        $tree = Get-PulseTree
        if ($tree.Count -eq 0) {
            $emptyTicks++
            if ($emptyTicks -ge 3) { Write-Warning 'pulse-app.exe has exited; stopping.'; break }
        } else {
            $emptyTicks = 0
            $dt = 0.0
            if ($prevTime) { $dt = ($now - $prevTime).TotalSeconds }
            $procs = @(Get-Process -Id @($tree.Keys) -ErrorAction SilentlyContinue)
            $agg = @{}
            $newCpu = @{}
            foreach ($p in $procs) {
                $id = [int]$p.Id
                $role = $tree[$id]
                $cpuSec = $null
                try { $cpuSec = $p.TotalProcessorTime.TotalSeconds } catch { }
                $pct = 0.0
                if ($null -ne $cpuSec) {
                    $newCpu[$id] = $cpuSec
                    if ($dt -gt 0 -and $prevCpu.ContainsKey($id)) {
                        $pct = [math]::Max(0.0, ($cpuSec - $prevCpu[$id]) / $dt * 100.0)
                    }
                }
                if (-not $agg.ContainsKey($role)) {
                    $agg[$role] = @{ n = 0; cpu = 0.0; ws = 0.0; priv = 0.0; h = 0; t = 0 }
                }
                $a = $agg[$role]
                $a.n++
                $a.cpu += $pct
                $a.ws += $p.WorkingSet64
                $a.priv += $p.PrivateMemorySize64
                $a.h += $p.HandleCount
                $a.t += $p.Threads.Count
            }
            $prevCpu = $newCpu

            # The first tick has no baseline, so CPU would read 0; skip writing it.
            if ($prevTime) {
                $ts = $now.ToString('s')
                $lines = New-Object System.Collections.ArrayList
                foreach ($role in ($agg.Keys | Sort-Object)) {
                    $a = $agg[$role]
                    $row = [pscustomobject]@{
                        role = $role; cpu_pct = $a.cpu; private_mb = $a.priv / 1MB
                    }
                    [void]$allRows.Add($row)
                    [void]$lines.Add(('{0},{1},{2},{3},{4},{5},{6},{7},{8},{9}' -f `
                        $ts, ('"' + $Label.Replace('"', '""') + '"'), (F $elapsed), $role, $a.n,
                        (F $a.cpu), (F ($a.ws / 1MB)), (F ($a.priv / 1MB)), $a.h, $a.t))
                }
                Add-Content -Path $csv -Encoding UTF8 -Value $lines
            }

            if ($Threads) {
                $newThr = @{}
                $hot = New-Object System.Collections.ArrayList
                $main = $procs | Where-Object { $tree[[int]$_.Id] -eq 'pulse-app' } | Select-Object -First 1
                if ($main) {
                    try {
                        foreach ($t in $main.Threads) {
                            $sec = $null
                            try { $sec = $t.TotalProcessorTime.TotalSeconds } catch { continue }
                            $tid = [int]$t.Id
                            $newThr[$tid] = $sec
                            if ($dt -gt 0 -and $prevThr.ContainsKey($tid)) {
                                $pct = [math]::Max(0.0, ($sec - $prevThr[$tid]) / $dt * 100.0)
                                $addr = ''
                                try { $addr = '0x{0:X}' -f [int64]$t.StartAddress } catch { }
                                [void]$hot.Add([pscustomobject]@{ tid = $tid; pct = $pct; addr = $addr; state = [string]$t.ThreadState })
                            }
                        }
                    } catch {
                        if (-not $warnedThreads) { Write-Warning ('Thread data unavailable: ' + $_.Exception.Message); $warnedThreads = $true }
                    }
                }
                $prevThr = $newThr
                if ($prevTime -and $hot.Count -gt 0) {
                    $ts = $now.ToString('s')
                    $tl = $hot | Sort-Object pct -Descending | Select-Object -First 10 | ForEach-Object {
                        '{0},{1},{2},{3},{4},{5},{6}' -f $ts, ('"' + $Label.Replace('"', '""') + '"'), (F $elapsed), $_.tid, (F $_.pct), $_.addr, $_.state
                    }
                    Add-Content -Path $threadCsv -Encoding UTF8 -Value $tl
                }
            }
        }
        $prevTime = $now

        $sleepMs = [int](($IntervalSeconds * 1000) - ((Get-Date) - $now).TotalMilliseconds)
        if ($sleepMs -gt 0) { Start-Sleep -Milliseconds $sleepMs }
    }
}
finally {
    Write-Host ''
    Write-Host ('CSV: ' + $csv)
    if ($Threads) { Write-Host ('Threads CSV: ' + $threadCsv) }
    Write-Summary $allRows
}
