# Says in plain words why Claude Relay might not open on this PC. Changes nothing and sends nothing.
param([switch]$NoStart)
$bad = @(); $dir = Split-Path $PSScriptRoot; $exe = Join-Path $dir 'claude-relay.exe'
$os = [Environment]::OSVersion.Version; $cpu = $env:PROCESSOR_ARCHITECTURE; if ($env:PROCESSOR_ARCHITEW6432) { $cpu = $env:PROCESSOR_ARCHITEW6432 }
Write-Host "Windows $os, $cpu"
if ($os.Build -lt 17763) { $bad += 'Windows is too old. Relay needs Windows 10 version 1809 or newer.' }
if ($cpu -eq 'x86') { $bad += 'This is 32-bit Windows. Relay needs 64-bit.' }
foreach ($f in $exe, "$dir\worker\node.exe", "$dir\worker\worker.mjs", "$dir\ui\index.html") { if (-not (Test-Path $f)) { $bad += "A file is missing: $(Split-Path $f -Leaf). Unzip everything again. If it disappears, antivirus removed it." } }
$id = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'; $wv = $null
foreach ($k in "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$id", "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$id", "HKCU:\Software\Microsoft\EdgeUpdate\Clients\$id") { $v = (Get-ItemProperty $k -ErrorAction SilentlyContinue).pv; if ($v -and $v -ne '0.0.0.0') { $wv = $v } }
Write-Host "WebView2: $(if ($wv) { $wv } else { 'not found' })"
if (-not $wv) { $bad += 'Microsoft WebView2 is missing. Relay needs it to draw its window. Get the "Evergreen Bootstrapper" from https://developer.microsoft.com/microsoft-edge/webview2/' }
$sac = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\CI\Policy' -ErrorAction SilentlyContinue).VerifiedAndReputablePolicyState
if ($sac -eq 1) { $bad += 'Smart App Control is on. It blocks apps without a paid certificate, and Relay has none.' }
$start = Get-Date
if (-not $NoStart -and (Test-Path $exe)) {
  try { $p = Start-Process $exe -PassThru -ErrorAction Stop; Start-Sleep 8; $p.Refresh(); if ($p.HasExited -and $p.ExitCode -ne 0) { $bad += "Relay closed by itself with code $($p.ExitCode)." } else { Write-Host 'Relay started.' } }
  catch { $bad += "Windows refused to start Relay: $($_.Exception.Message)" }
  Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'Application Error'; StartTime = $start } -ErrorAction SilentlyContinue | Where-Object Message -like '*claude-relay*' | Select-Object -First 1 | ForEach-Object { $bad += ($_.Message -split "`n")[0..2] -join ' ' }
}
Write-Host ''
if ($bad) { Write-Host 'FOUND A PROBLEM:' -ForegroundColor Yellow; $bad | ForEach-Object { Write-Host " - $_" } } else { Write-Host 'No problem found.' -ForegroundColor Green }
Write-Host "`nSend a picture of this window to your friend."
