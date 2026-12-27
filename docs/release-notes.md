**Joining a friend? You don't need any of these files.** Install [Tailscale](https://tailscale.com/download), sign in, and open your friend's invite link in your browser.

The files below are for sharing your own Claude, or if you'd rather join in an app.

**Recommended: download `ClaudeRelay-1.0-Start-Relay.exe` and open it.** No MSI, admin installation or manual ZIP extraction. Keep that download and open it whenever you want Relay.

It unpacks to your local app-data folder, checks every bundled file, restores missing or damaged files, checks its included runtime and sets up Microsoft's signed WebView2 runtime if missing (internet needed for that step). If startup fails, it shows an error with the saved report folder instead of disappearing. It does not change Windows file associations or security settings.

Alternatives below. All need 64-bit Windows 10 version 1809 or newer, or Windows 11. These are unsigned builds; Windows security policies can still block them.

- **no-install.zip**: nothing to install. Right-click it, choose **Extract All**, and open **claude-relay** in the new folder. If it doesn't open, run **If it does not open** and send a picture of what it says.
- **setup.exe**: installs for you only. No admin rights needed.
- **.msi**: installs for everyone on the PC. Needs admin rights.

These builds are unsigned, so Windows may show a publisher warning. Check that the download came from your trusted sender. Do not disable antivirus or Smart App Control.

If the ZIP cannot extract, download the release asset again (not GitHub's source-code ZIP) and extract into a short local folder such as Downloads\Relay. Ask your friend to compare its SHA-256 with `SHA256SUMS.txt`; a mismatch means the file changed or the download was incomplete. An extraction failure happens before WebView2 or Relay runs.

For an MSI failure, open Command Prompt in the download folder and run `msiexec /i "ClaudeRelay-1.0.msi" /L*V "%TEMP%\ClaudeRelay-install.log"` (adjust the filename if needed). Send the error and log to your friend. For a portable startup failure, **If it does not open.cmd** saves a report in the temporary folder and prints its location.

If a window flashes and disappears, download **Install-with-log.cmd** beside the MSI and run it. It starts Windows Installer directly, keeps the window open and prints the saved log paths. It records Windows version and file associations without changing them.
