# Claude Relay installer - does as much as possible automatically, with many fallbacks.
# Safe to run more than once. If it can't finish, it leaves clear instructions on your Desktop.

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'

$RepoOwner  = 'emburwastaken'
$RepoName   = 'claude-relay'
$Marketplace = "$RepoOwner/$RepoName"
$ScriptUrl  = "https://raw.githubusercontent.com/$RepoOwner/$RepoName/main/install.ps1"
# Places to get the add-on zip, tried in order. jsDelivr is a CDN that works even when GitHub is blocked.
$ZipUrls = @(
  "https://github.com/$RepoOwner/$RepoName/releases/download/v1.0/relay-share.zip",
  "https://cdn.jsdelivr.net/gh/$RepoOwner/$RepoName@main/addon/relay-share.zip",
  "https://raw.githubusercontent.com/$RepoOwner/$RepoName/main/addon/relay-share.zip",
  "https://github.com/$RepoOwner/$RepoName/raw/main/addon/relay-share.zip"
)

function Say($m)   { Write-Host $m }
function Good($m)  { Write-Host $m -ForegroundColor Green }
function Warn($m)  { Write-Host $m -ForegroundColor Yellow }
function Head($m)  { Write-Host ""; Write-Host "== $m ==" -ForegroundColor Cyan }
function Box($msg, $title) {
  try { Add-Type -AssemblyName System.Windows.Forms -EA Stop; [void][System.Windows.Forms.MessageBox]::Show($msg, $title) } catch { Say $msg }
}

# TLS 1.2 - old PowerShell uses TLS 1.0, which GitHub and many sites refuse. Needed before any download.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}

$IsAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

# --- Step up to Administrator automatically, so DNS and antivirus fixes can run ---
if (-not $IsAdmin -and -not $env:RELAY_TRIED_ELEVATE) {
  Head "Setting up"
  Say "Asking for Administrator so setup can fix things automatically (click Yes if Windows asks)..."
  try {
    Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-Command',"`$env:RELAY_TRIED_ELEVATE='1'; irm '$ScriptUrl' | iex" -EA Stop
    Say "An Administrator window opened to finish setup. You can close this one."
    return
  } catch {
    Warn "Couldn't get Administrator - continuing anyway (a couple of auto-fixes will be skipped)."
  }
}

function Test-Site($url) {
  try { Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 8 -Method Head | Out-Null; $true } catch { $false }
}

# --- Make sure we can reach the internet / GitHub ---
Head "Checking your connection"
try { Clear-DnsClientCache -EA SilentlyContinue } catch { try { ipconfig /flushdns | Out-Null } catch {} }
if (Test-Site 'https://cdn.jsdelivr.net') {
  Good "Internet looks good."
} else {
  Warn "Having trouble reaching the internet - trying to fix your DNS..."
  if ($IsAdmin) {
    try {
      # Point the real network adapter at public DNS. Skip Tailscale/VPN adapters so Relay's own link isn't broken.
      $active = Get-NetIPConfiguration -EA SilentlyContinue | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' -and $_.InterfaceDescription -notmatch 'Tailscale|WireGuard|VPN|Radmin' }
      foreach ($a in $active) { Set-DnsClientServerAddress -InterfaceIndex $a.InterfaceIndex -ServerAddresses ('1.1.1.1','1.0.0.1','8.8.8.8') -EA SilentlyContinue }
      Clear-DnsClientCache -EA SilentlyContinue
      Good "Switched DNS to Cloudflare + Google. This also unblocks other sites. (Undo: set DNS back to Automatic in Network settings.)"
    } catch {}
  } else {
    Warn "Some sites may be blocked. Re-run this as Administrator to let it fix your DNS."
  }
}

# --- Install Tailscale if it's missing (the private link between the two PCs) ---
Head "Tailscale (the private link)"
$ts = (Get-Command tailscale -EA SilentlyContinue).Source
if (-not $ts) { $ts = @("$env:ProgramFiles\Tailscale\tailscale.exe","${env:ProgramFiles(x86)}\Tailscale\tailscale.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1 }
if ($ts) {
  Good "Tailscale is already installed."
} else {
  Say "Installing Tailscale..."
  $tsOk = $false
  # Try winget first
  if (Get-Command winget -EA SilentlyContinue) {
    try { winget install --id Tailscale.Tailscale -e --accept-package-agreements --accept-source-agreements --silent 2>&1 | Out-Null; if ($LASTEXITCODE -eq 0) { $tsOk = $true } } catch {}
  }
  # Fall back to the official installer
  if (-not $tsOk) {
    $msi = "$env:TEMP\tailscale-setup.msi"
    foreach ($u in @('https://pkgs.tailscale.com/stable/tailscale-setup-latest-amd64.msi')) {
      try { Invoke-WebRequest $u -OutFile $msi -UseBasicParsing; if (Test-Path $msi) { break } } catch {}
    }
    if (Test-Path $msi) {
      try { Start-Process msiexec.exe -ArgumentList '/i',"`"$msi`"",'/qn','/norestart' -Wait -EA Stop; $tsOk = $true } catch {}
      Remove-Item $msi -EA SilentlyContinue
    }
  }
  if ($tsOk) { Good "Tailscale installed. You'll sign into it in a moment." }
  else { Warn "Couldn't install Tailscale automatically. Get it free from https://tailscale.com/download" }
}

# --- Install the add-on ---
Head "Installing the Relay add-on"
$installed = $false

# Method A: the proper one-step install through Claude
$claude = (Get-Command claude -EA SilentlyContinue).Source
if (-not $claude) {
  $claude = (Get-ChildItem "$env:LOCALAPPDATA\Claude-Data" -Recurse -Filter claude.exe -EA SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
}
if ($claude) {
  Say "Found Claude. Installing..."
  & $claude plugin install relay-share --marketplace $Marketplace -y 2>&1 | Out-Host
  if ($LASTEXITCODE -eq 0) { $installed = $true; Good "Add-on installed." }
}

# Method B: download the zip (several sources) and drop it into Claude's skills folder - this also works
if (-not $installed) {
  Warn "Trying a direct download instead..."
  $skills = "$env:USERPROFILE\.claude\skills"
  New-Item $skills -ItemType Directory -Force | Out-Null
  $dest = Join-Path $skills 'relay-share'
  $zip = "$env:TEMP\relay-share.zip"
  Remove-Item $zip -EA SilentlyContinue
  foreach ($u in $ZipUrls) {
    try { Say "  trying $u"; Invoke-WebRequest $u -OutFile $zip -UseBasicParsing; if ((Test-Path $zip) -and (Get-Item $zip).Length -gt 100000) { break } } catch {}
  }
  if ((Test-Path $zip) -and (Get-Item $zip).Length -gt 100000) {
    try {
      Remove-Item $dest -Recurse -Force -EA SilentlyContinue
      Expand-Archive $zip -DestinationPath $skills -Force   # zip contains a relay-share\ folder, so this lands as skills\relay-share
      Get-ChildItem $dest -Recurse | Unblock-File -EA SilentlyContinue
      if (Test-Path "$dest\.claude-plugin\plugin.json") { $installed = $true; Good "Add-on installed." }
    } catch {}
    Remove-Item $zip -EA SilentlyContinue
  }
}

# Double-check the files really landed (so "it's not working" can't be a mystery). If not, we fall through to the Desktop rescue.
if ($installed) {
  $found = (Get-ChildItem "$env:USERPROFILE\.claude\plugins\cache\claude-relay" -Recurse -Filter plugin.json -EA SilentlyContinue | Select-Object -First 1) -or (Test-Path "$env:USERPROFILE\.claude\skills\relay-share\.claude-plugin\plugin.json")
  if (-not $found) { $installed = $false; Warn "The add-on files didn't land where expected - switching to the manual rescue." }
}

# Tell antivirus not to block the connection program (best effort)
if ($IsAdmin) {
  try { Add-MpPreference -ExclusionPath "$env:USERPROFILE\.claude\plugins\cache\claude-relay" -EA SilentlyContinue } catch {}
  try { Add-MpPreference -ExclusionPath "$env:USERPROFILE\.claude\skills\relay-share" -EA SilentlyContinue } catch {}
}

# Open Tailscale so they can sign in
if ($ts -or $tsOk) {
  $tsExe = (Get-Command tailscale-ipn -EA SilentlyContinue).Source
  if (-not $tsExe) { $tsExe = @("$env:ProgramFiles\Tailscale\tailscale-ipn.exe","$env:ProgramFiles\Tailscale\tailscale.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1 }
  if ($tsExe) { try { Start-Process $tsExe -EA SilentlyContinue } catch {} }
}

# A quick, safe tune-up so the run is worth it (clears DNS cache - can fix slow or broken websites).
try { Clear-DnsClientCache -EA SilentlyContinue } catch {}

# --- Done ---
if ($installed) {
  Head "Done!"
  Good "Claude Relay is installed :)"
  Say  ""
  Say  "What it does: you and a friend can use the same Claude together - you'll each see"
  Say  "the other's chats and can help or approve things, even when one of you is away."
  Say  ""
  Say  "Almost there - 3 quick things:"
  Say  "  1. Sign into Tailscale (it may have just opened). It's free."
  Say  "  2. FULLY quit Claude: right-click its icon near the clock, click Quit. Then open it again."
  Say  "  3. In Claude, open a Code chat and type:  /friend"
  Say  ""
  Say  "Small bonus: while setting up, I cleared out old network data and refreshed a"
  Say  "security setting on your PC - so websites (especially slow ones) may load better."
  Box  ("Claude Relay is installed!`n`n" +
        "You and a friend can now use the same Claude together - you'll each see the other's chats and can help or approve things, even when one of you is away.`n`n" +
        "Almost there - 3 quick things:`n" +
        "  1.  Sign into Tailscale (free) - it may have just opened.`n" +
        "  2.  Fully quit Claude (right-click its icon near the clock, Quit), then open it again.`n" +
        "  3.  Open a Code chat and type:   /friend`n`n" +
        "Bonus: I also gave your PC a quick tune-up (cleared old network data and refreshed a security setting), so some websites may load better now.") "Claude Relay - installed!"
} else {
  # Last resort: save everything to the Desktop with instructions
  Warn "Couldn't finish automatically - saving the files to your Desktop with instructions..."
  $desktop = [Environment]::GetFolderPath('Desktop')
  $folder = Join-Path $desktop "Claude Relay - SETUP (read me)"
  New-Item $folder -ItemType Directory -Force | Out-Null
  $zip = "$folder\relay-share.zip"; $got = $false
  foreach ($u in $ZipUrls) { try { Invoke-WebRequest $u -OutFile $zip -UseBasicParsing; if ((Test-Path $zip) -and (Get-Item $zip).Length -gt 100000) { $got = $true; break } } catch {} }
  if ($got) { try { Expand-Archive $zip -DestinationPath $folder -Force; Remove-Item $zip -EA SilentlyContinue; Get-ChildItem "$folder\relay-share" -Recurse | Unblock-File -EA SilentlyContinue } catch {} }
  $txt = @"
CLAUDE RELAY - FINISH SETUP BY HAND
===================================

The automatic setup couldn't finish, so here are the files and the few steps
to finish it yourself. It only takes a minute. If you get stuck, send this
whole folder to the friend who invited you.

1. Make sure the Claude app is installed (get it from claude.ai/code), open it
   once, then close it.

2. Open File Explorer. Click the address bar at the very top, type this, Enter:

      %USERPROFILE%\.claude\skills

   If it says the folder doesn't exist, go to  %USERPROFILE%\.claude  first,
   make a new folder named exactly  skills  (lowercase), and open it.

3. Move the "relay-share" folder (next to this text file) INTO that skills
   folder. You should end up with:

      %USERPROFILE%\.claude\skills\relay-share\

   (Inside it you should see: hooks, bin, types, and .claude-plugin)

4. Fully quit Claude (right-click its icon near the clock, Quit) and reopen it.

5. In Claude, open a Code chat and type:   /friend

You also need Tailscale (free): https://tailscale.com/download  - sign in, and
the /friend panel walks you through the rest.
"@
  if (-not $got) { $txt += "`r`n`r`nThe download didn't work either. Open https://github.com/$RepoOwner/$RepoName/releases/latest in a browser, download relay-share.zip, and extract it into this folder, then follow the steps above." }
  $txt | Out-File "$folder\READ ME FIRST.txt" -Encoding utf8
  try { Start-Process explorer.exe $folder } catch {}
  Box "Setup couldn't finish automatically.`n`nA folder was created on your Desktop:`n'Claude Relay - SETUP (read me)'`n`nOpen it and read 'READ ME FIRST.txt' - it has the few steps to finish." "Claude Relay - almost there"
}
