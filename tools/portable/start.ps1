# Used by the self-extracting launcher. No credentials are written to this report.
param([string]$Root = (Split-Path $PSScriptRoot), [switch]$CheckOnly, [string]$LogRoot = (Join-Path $env:LOCALAPPDATA 'ClaudeRelay\logs'))
$ErrorActionPreference = 'Stop'
function FileHash([string]$Path) {
    $stream = [IO.File]::OpenRead($Path); $hash = [Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-', '').ToLowerInvariant() }
    finally { $stream.Dispose(); $hash.Dispose() }
}
function Get-WebViewVersion {
    $id = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach ($base in 'HKLM:\SOFTWARE', 'HKLM:\SOFTWARE\WOW6432Node', 'HKCU:\SOFTWARE', 'HKCU:\SOFTWARE\WOW6432Node') {
        $v = (Get-ItemProperty "$base\Microsoft\EdgeUpdate\Clients\$id" -ErrorAction SilentlyContinue).pv
        if ($v -and $v -ne '0.0.0.0') { return $v }
    }
}
function Get-RelayHealth {
    try { (Invoke-RestMethod 'http://127.0.0.1:47820/api/health' -TimeoutSec 1).app -eq 'claude-relay' } catch { $false }
}
function Invoke-RelayStart {
    $code = 1; $transcribing = $false
    try {
        New-Item -ItemType Directory -Path $LogRoot -Force | Out-Null
        $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
        $report = Join-Path $LogRoot "startup-$stamp.txt"
        Start-Transcript -Path $report | Out-Null; $transcribing = $true
        Write-Host 'Checking Claude Relay...'
        $os = [Environment]::OSVersion.Version
        $cpu = $env:PROCESSOR_ARCHITECTURE
        if ($env:PROCESSOR_ARCHITEW6432) { $cpu = $env:PROCESSOR_ARCHITEW6432 }
        Write-Host "Windows $os, $cpu"
        if ($os.Build -lt 17763 -or $cpu -eq 'x86') { throw 'This download needs 64-bit Windows 10 version 1809 or newer.' }

        # Verify everything, including the worker and repair helper, before running it.
        $code = 2
        $manifest = Get-Content -LiteralPath (Join-Path $Root 'payload-sha256.json') -Raw | ConvertFrom-Json
        foreach ($file in $manifest) {
            $path = Join-Path $Root $file.path
            if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "A required file is missing: $($file.path). Windows Security may have quarantined it." }
            if ((FileHash $path) -ne $file.sha256) { throw "A required file is damaged: $($file.path)." }
        }
        $code = 1
        $node = Join-Path $Root 'worker\node.exe'
        $version = & $node --version 2>&1
        if ($LASTEXITCODE -ne 0) { throw "The bundled runtime cannot run (code $LASTEXITCODE): $version" }
        Write-Host "Bundled runtime: $version"

        if (-not (Get-WebViewVersion)) {
            if ($CheckOnly) { throw 'Microsoft WebView2 is missing. A normal launch will offer to set it up.' }
            $setup = Join-Path $Root 'WebView2Setup.exe'
            Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')
            $signature = Get-AuthenticodeSignature -LiteralPath $setup
            if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation(?:,|$)') {
                throw 'The Microsoft WebView2 setup signature could not be verified. No repair was run.'
            }
            Write-Host 'Setting up Microsoft WebView2. Internet access is needed for this step.'
            $repair = Start-Process -FilePath $setup -ArgumentList '/silent', '/install' -PassThru -WindowStyle Hidden
            if (-not $repair.WaitForExit(180000)) { throw 'WebView2 setup is taking longer than expected. Let it finish, then open Start Relay again.' }
            if (-not (Get-WebViewVersion)) { throw "Microsoft WebView2 setup did not finish successfully (code $($repair.ExitCode)). Check your internet connection and retry." }
        }
        if ($CheckOnly) { Write-Host 'All startup checks passed. No app was opened.'; return 0 }

        $exe = Join-Path $Root 'claude-relay.exe'
        $app = Start-Process -FilePath $exe -WorkingDirectory $Root -PassThru -RedirectStandardOutput (Join-Path $LogRoot "app-$stamp.txt") -RedirectStandardError (Join-Path $LogRoot "error-$stamp.txt")
        for ($i = 0; $i -lt 30; $i++) {
            Start-Sleep -Milliseconds 500
            $app.Refresh()
            if ($app.HasExited -and $app.ExitCode -ne 0) { throw "Relay closed during startup (code $($app.ExitCode))." }
            if (Get-RelayHealth) {
                Start-Sleep -Milliseconds 500; $app.Refresh()
                if (-not $app.HasExited -or $app.ExitCode -eq 0) { Write-Host 'Relay is running.'; return 0 }
            }
        }
        throw 'Relay did not respond after startup. Check the saved error report.'
    } catch {
        Write-Host "Relay could not start: $($_.Exception.Message)"
        Write-Host "Reports: $LogRoot"
        return $code
    } finally {
        if ($transcribing) { Stop-Transcript | Out-Null }
    }
}
if ($MyInvocation.InvocationName -ne '.') { exit (Invoke-RelayStart) }
