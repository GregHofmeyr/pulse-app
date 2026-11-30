<#
.SYNOPSIS
  Compares two CSVs from sample-windows.ps1 and prints per-role deltas (After - Before).

.EXAMPLE
  .\compare.ps1 -Before pulse-perf-...-idle.csv -After pulse-perf-...-voice.csv
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)][string]$Before,
    [Parameter(Mandatory = $true, Position = 1)][string]$After
)

$ErrorActionPreference = 'Stop'

function Get-Stats([string]$path) {
    $stats = @{}
    $rows = @(Import-Csv -Path $path)
    foreach ($g in ($rows | Group-Object role)) {
        $cpu = @($g.Group | ForEach-Object { [double]$_.cpu_pct })
        $priv = @($g.Group | ForEach-Object { [double]$_.private_mb })
        $stats[$g.Name] = @{
            AvgCpu  = ($cpu | Measure-Object -Average).Average
            MaxCpu  = ($cpu | Measure-Object -Maximum).Maximum
            AvgPriv = ($priv | Measure-Object -Average).Average
            MaxPriv = ($priv | Measure-Object -Maximum).Maximum
        }
    }
    return $stats
}

function D($b, $a, $key) {
    $bv = 0.0; $av = 0.0
    if ($b) { $bv = $b[$key] }
    if ($a) { $av = $a[$key] }
    return $av - $bv
}

$sb = Get-Stats $Before
$sa = Get-Stats $After
$roles = @($sb.Keys) + @($sa.Keys) | Sort-Object -Unique

Write-Host ('Before: ' + $Before)
Write-Host ('After:  ' + $After)
Write-Host 'Deltas are After minus Before. CPU = % of one core.'
$roles | ForEach-Object {
    $b = $sb[$_]; $a = $sa[$_]
    [pscustomobject]@{
        Role         = $_
        AvgCpuBefore = if ($b) { [math]::Round($b.AvgCpu, 1) } else { '-' }
        AvgCpuAfter  = if ($a) { [math]::Round($a.AvgCpu, 1) } else { '-' }
        AvgCpuDelta  = [math]::Round((D $b $a 'AvgCpu'), 1)
        MaxCpuDelta  = [math]::Round((D $b $a 'MaxCpu'), 1)
        AvgPrivDelta = [math]::Round((D $b $a 'AvgPriv'), 1)
        MaxPrivDelta = [math]::Round((D $b $a 'MaxPriv'), 1)
    }
} | Format-Table -AutoSize
