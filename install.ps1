# Claude Relay installer
# Tries a clean one-step install. If anything fails, it saves the add-on to a
# clearly-named folder on your Desktop with a text file explaining what to do.

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$Marketplace = 'emburwastaken/claude-relay'
$ZipUrl = 'https://github.com/emburwastaken/claude-relay/releases/download/v1.0/relay-share.zip'

function Write-Step($msg) { Write-Host ""; Write-Host $msg -ForegroundColor Cyan }
function Write-Good($msg) { Write-Host $msg -ForegroundColor Green }
function Write-Bad($msg)  { Write-Host $msg -ForegroundColor Yellow }

# --- Fix connectivity first (helps PCs that can't reach GitHub) ---
function Fix-Connectivity {
  # 1. Force TLS 1.2. Old PowerShell uses TLS 1.0, which GitHub and many sites now refuse.
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}
  # 2. Clear the DNS cache (gets rid of bad or stale entries).
  try { ipconfig /flushdns | Out-Null } catch {}

  # 3. If GitHub still can't be reached, switch the active connection to a public DNS.
  if (Test-Site 'https://raw.githubusercontent.com') { return }
  Write-Bad "Having trouble reaching GitHub - trying to fix it..."
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if ($admin) {
    try {
      # Skip Tailscale / WireGuard / VPN adapters - changing their DNS can break the connection Relay needs.
      $active = Get-NetIPConfiguration -EA SilentlyContinue | Where-Object { $_.IPv4DefaultGateway -and $_.NetAdapter.Status -eq 'Up' -and $_.InterfaceDescription -notmatch 'Tailscale|WireGuard|VPN|Radmin' }
      foreach ($a in $active) { Set-DnsClientServerAddress -InterfaceIndex $a.InterfaceIndex -ServerAddresses ('1.1.1.1','1.0.0.1','8.8.8.8') -EA SilentlyContinue }
      Clear-DnsClientCache -EA SilentlyContinue
      Write-Good "Switched DNS to Cloudflare (1.1.1.1) + Google (8.8.8.8). This also helps other blocked sites."
      Write-Host "   To undo later: Settings > Network & internet > your connection > DNS server > set back to Automatic."
    } catch {}
  } else {
    Write-Bad "   Tip: close this, re-open PowerShell as Administrator (right-click Start > Terminal (Admin)), and run the command again - that lets it fix the DNS for you."
  }
}
function Test-Site($url) {
  try { Invoke-WebRequest $url -UseBasicParsing -TimeoutSec 8 -Method Head | Out-Null; return $true } catch { return $false }
}

Fix-Connectivity

Write-Step "Claude Relay - installing..."

# --- Try the clean install first ---
$installed = $false
$claude = (Get-Command claude -EA SilentlyContinue).Source
if (-not $claude) {
  $claude = (Get-ChildItem "$env:LOCALAPPDATA\Claude-Data" -Recurse -Filter claude.exe -EA SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1).FullName
}

if ($claude) {
  Write-Host "Found Claude Code. Installing the add-on..."
  & $claude plugin install relay-share --marketplace $Marketplace -y 2>&1 | Out-Host
  if ($LASTEXITCODE -eq 0) { $installed = $true }
  # Best-effort: tell antivirus not to block the connection program
  try { Add-MpPreference -ExclusionPath "$env:USERPROFILE\.claude\plugins\cache\claude-relay" -EA Stop } catch {}
}

if ($installed) {
  Write-Good ""
  Write-Good "Done! Now FULLY restart Claude Code:"
  Write-Good "  1. Right-click the Claude icon near the clock (bottom-right) and click Quit."
  Write-Good "  2. Open Claude again."
  Write-Good "  3. Start a chat and type  /friend"
  return
}

# --- Fallback: save to the Desktop with instructions ---
Write-Bad ""
Write-Bad "Couldn't install automatically. Saving the files to your Desktop instead..."

$desktop = [Environment]::GetFolderPath('Desktop')
$folder = Join-Path $desktop "Claude Relay - SETUP (read me)"
New-Item $folder -ItemType Directory -Force | Out-Null

$ok = $true
try {
  Invoke-WebRequest $ZipUrl -OutFile "$folder\relay-share.zip" -UseBasicParsing
  Expand-Archive "$folder\relay-share.zip" -DestinationPath $folder -Force
  Remove-Item "$folder\relay-share.zip" -EA SilentlyContinue
  Get-ChildItem "$folder\relay-share" -Recurse | Unblock-File -EA SilentlyContinue
} catch { $ok = $false }

$why = if (-not $claude) {
  "Claude Code wasn't found on this PC. You need the Claude desktop app installed first - get it free from claude.ai/code, then run the install again."
} else {
  "Claude Code is installed, but the automatic install didn't finish (this is usually a network or permission hiccup)."
}

$readme = @"
CLAUDE RELAY - MANUAL SETUP
===========================

What happened
-------------
$why

The add-on files have been saved here in the "relay-share" folder next to this
text file. You can finish setup by hand in about a minute. Follow the steps below.

If you get stuck, send this whole folder to the friend who invited you and ask
them for help.


How to finish setup by hand
---------------------------
1. Make sure the Claude app is installed. If it isn't, get it from:
      claude.ai/code
   Install it, open it once, then close it.

2. Open File Explorer (the yellow folder icon on your taskbar).

3. Click the white ADDRESS BAR at the very top of the File Explorer window
   (where it shows the current folder), delete what's there, type exactly:

      %USERPROFILE%\.claude\skills

   ...and press Enter.

   - If it says the folder doesn't exist, go to  %USERPROFILE%\.claude  first,
     then create a new folder inside it named exactly:  skills
     (lowercase, no spaces), and open it.

4. Move the "relay-share" folder (the one next to this text file) INTO that
   skills folder. When you're done, you should have:

      %USERPROFILE%\.claude\skills\relay-share\

   Inside relay-share you should see folders named: hooks, bin, types
   and a folder named .claude-plugin  (if you don't see .claude-plugin, you may
   have moved the wrong folder - look one level deeper).

5. Fully restart Claude:
   - Right-click the Claude icon near the clock (bottom-right corner; you may
     need to click the little up-arrow  ^  to find it) and click Quit.
   - Open Claude again.

6. In Claude, click Code, start a chat, and type:

      /friend

   The Relay panel opens and walks you through connecting to your friend.


If antivirus blocks the connection
-----------------------------------
The small program that runs the connection (relay-host.exe, inside the bin
folder) is sometimes flagged by antivirus by mistake. It is not a virus. If
the connection won't start, open PowerShell as Administrator (right-click the
Start button, pick Terminal (Admin) or Windows PowerShell (Admin)), paste this
line and press Enter:

   Add-MpPreference -ExclusionPath "`$env:USERPROFILE\.claude\skills\relay-share"

Then try /friend again.


You also need Tailscale
-----------------------
Both you and your friend need Tailscale (a free app that privately links your
two PCs). Get it from  tailscale.com/download  and sign in. The /friend panel
walks you through the rest.
"@

$readme | Out-File "$folder\READ ME FIRST.txt" -Encoding utf8

if (-not $ok) {
  @"
The download didn't finish. Please download the add-on manually:

1. Open this page in your browser:
   https://github.com/emburwastaken/claude-relay/releases/latest

2. Download the file named  relay-share.zip

3. Right-click it, choose "Extract All", and extract it into THIS folder.

4. Then follow the steps in "READ ME FIRST.txt".
"@ | Out-File "$folder\READ ME FIRST.txt" -Encoding utf8 -Append
}

Start-Process explorer.exe $folder

Write-Bad ""
Write-Bad "A folder has been created on your Desktop:"
Write-Bad "   Claude Relay - SETUP (read me)"
Write-Bad "Open it and read 'READ ME FIRST.txt' - it explains the few steps to finish."
