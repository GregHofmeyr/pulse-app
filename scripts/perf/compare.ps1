<#
.SYNOPSIS
  Compares two CSVs from sample-windows.ps1 and prints per-role deltas (After - Before),
  including a TOTAL row (all roles summed per sample, then averaged).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Before,
    [Parameter(Mandatory = $true, Position = 1)][string]$After
)

$ErrorActionPreference = 'Stop'
$inv = [System.Globalization.CultureInfo]::InvariantCulture

function Num($s) {
    if ($null -eq $s -or "$s" -eq '') { return 0.0 }
    return [double]::Parse([string]$s, $inv)
}

function Get-Stats([string]$path) {
    $acc = @{}
    $tot = @{}
    foreach ($r in (Import-Csv -Path $path)) {
        $role = $r.role
        $cpu = Num $r.cpu_pct; $pws = Num $r.private_ws_mb; $com = Num $r.private_commit_mb
        if (-not $acc.ContainsKey($role)) {
            $acc[$role] = @{ cpu = 0.0; mcpu = 0.0; pws = 0.0; mpws = 0.0; com = 0.0; mcom = 0.0 }
        }
        $a = $acc[$role]
        $a.cpu += $cpu; $a.pws += $pws; $a.com += $com
        if ($cpu -gt $a.mcpu) { $a.mcpu = $cpu }
        if ($pws -gt $a.mpws) { $a.mpws = $pws }
        if ($com -gt $a.mcom) { $a.mcom = $com }
        $k = $r.elapsed_s   # unique per tick (timestamp only has 1 s resolution)
        if (-not $tot.ContainsKey($k)) { $tot[$k] = @{ cpu = 0.0; pws = 0.0; com = 0.0 } }
        $t = $tot[$k]
        $t.cpu += $cpu; $t.pws += $pws; $t.com += $com
    }
    $n = $tot.Count
    if ($n -eq 0) { throw ('No rows in ' + $path) }
    $out = @{}
    foreach ($k in $acc.Keys) {
        $a = $acc[$k]   # ticks where a role was absent count as zero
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

function V($s, $key) {
    if ($s) { return $s[$key] }
    return 0.0
}

$sb = Get-Stats $Before
$sa = Get-Stats $After
$roles = @(@($sb.Keys) + @($sa.Keys) | Sort-Object -Unique | Where-Object { $_ -ne 'TOTAL' }) + 'TOTAL'

Write-Host ('Before: ' + $Before)
Write-Host ('After:  ' + $After)
Write-Host 'Deltas are After minus Before. CPU = % of one core; PrivWS = private working set MB; Commit = private bytes MB.'
$roles | ForEach-Object {
    $b = $sb[$_]; $a = $sa[$_]
    [pscustomobject]@{
        Role           = $_
        AvgCpuBefore   = [math]::Round((V $b 'AvgCpu'), 1)
        AvgCpuAfter    = [math]::Round((V $a 'AvgCpu'), 1)
        AvgCpuDelta    = [math]::Round((V $a 'AvgCpu') - (V $b 'AvgCpu'), 1)
        MaxCpuDelta    = [math]::Round((V $a 'MaxCpu') - (V $b 'MaxCpu'), 1)
        AvgPrivWSDelta = [math]::Round((V $a 'AvgPws') - (V $b 'AvgPws'), 1)
        MaxPrivWSDelta = [math]::Round((V $a 'MaxPws') - (V $b 'MaxPws'), 1)
        AvgCommitDelta = [math]::Round((V $a 'AvgCom') - (V $b 'AvgCom'), 1)
    }
} | Format-Table -AutoSize
