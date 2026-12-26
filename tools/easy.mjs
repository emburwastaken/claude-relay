// Builds a single self-extracting, per-user launcher. Called after the regular app build.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const [source, destination] = process.argv.slice(2);
if (!source || !destination) throw new Error("Usage: node tools/easy.mjs <portable folder> <output.exe>");
const cache = path.join(process.env.LOCALAPPDATA, "tauri");
const nsis = readdirSync(cache).filter((n) => n.startsWith("NSIS-")).sort((a, b) => b.localeCompare(a, undefined, { numeric: true })).map((n) => path.join(cache, n, "Bin/makensis.exe")).find(existsSync);
if (!nsis) throw new Error("Build the standard installers once to obtain the NSIS packaging tool.");
const tmp = mkdtempSync(path.join(tmpdir(), "relay-easy-"));
try {
  const payload = path.join(tmp, "payload"); cpSync(source, payload, { recursive: true });
  copyFileSync("tools/portable/start.ps1", path.join(payload, "check/start.ps1"));
  const bootstrapper = path.join(cache, "MicrosoftEdgeWebview2Setup.exe");
  execFileSync("powershell", ["-NoProfile", "-Command", "$ErrorActionPreference='Stop'; Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1'); $s=Get-AuthenticodeSignature -LiteralPath $env:RELAY_WEBVIEW_SETUP; if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation(?:,|$)') { throw 'WebView2 setup is not signed by Microsoft' }"], { env: { ...process.env, RELAY_WEBVIEW_SETUP: bootstrapper }, stdio: "inherit" });
  copyFileSync(bootstrapper, path.join(payload, "WebView2Setup.exe"));
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  const manifest = walk(payload).sort().map((f) => ({ path: path.relative(payload, f).replaceAll("\\", "/"), sha256: createHash("sha256").update(readFileSync(f)).digest("hex") }));
  const json = JSON.stringify(manifest), stamp = createHash("sha256").update(json).digest("hex").slice(0, 12);
  writeFileSync(path.join(payload, "payload-sha256.json"), json);
  const quote = (s) => s.replace(/\$/g, () => "$$").replace(/"/g, () => '$\\"');
  const script = `Unicode true
!include FileFunc.nsh
Name "Start Claude Relay"
OutFile "${quote(path.resolve(destination))}"
Icon "${quote(path.resolve("apps/desktop/src-tauri/icons/icon.ico"))}"
InstallDir "$LOCALAPPDATA\\ClaudeRelay\\portable\\${stamp}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
CRCCheck on
AutoCloseWindow true
Page instfiles
Caption "Starting Claude Relay"
ShowInstDetails nevershow
Section
  StrCpy $2 0
  SetOutPath "$INSTDIR"
  IfFileExists "$OUTDIR\\payload-sha256.json" launch extract
extract:
  ClearErrors
  File /r /x payload-sha256.json "${quote(payload)}\\*"
  IfErrors extraction_failed
  File "${quote(path.join(payload, "payload-sha256.json"))}"
launch:
  StrCpy $3 "$SYSDIR\\WindowsPowerShell\\v1.0\\powershell.exe"
  IfFileExists "$WINDIR\\SysNative\\WindowsPowerShell\\v1.0\\powershell.exe" 0 +2
  StrCpy $3 "$WINDIR\\SysNative\\WindowsPowerShell\\v1.0\\powershell.exe"
  StrCpy $4 ""
  \${GetParameters} $5
  ClearErrors
  \${GetOptions} $5 "/CHECKONLY" $6
  IfErrors +2
  StrCpy $4 "-CheckOnly"
  DetailPrint "Checking files and preparing Relay..."
  nsExec::ExecToStack '\"$3\" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"$OUTDIR\\check\\start.ps1\" $4'
  Pop $0
  Pop $1
  StrCmp $0 "0" done
  StrCmp $0 "2" 0 failed
  StrCmp $2 "0" 0 failed
  StrCpy $2 1
  Delete "$OUTDIR\\payload-sha256.json"
  Goto extract
extraction_failed:
  StrCpy $1 "Files could not be unpacked. Check free disk space and Windows Security, then try again. If Relay is already open, close it first."
failed:
  IfSilent +2
  MessageBox MB_OK|MB_ICONSTOP "Relay could not start.$\\r$\\n$\\r$\\n$1$\\r$\\n$\\r$\\nReports are saved in $LOCALAPPDATA\\ClaudeRelay\\logs. Send a screenshot of this message if you need help."
  SetErrorLevel 1
  Quit
done:
  SetErrorLevel 0
SectionEnd
`;
  const nsi = path.join(tmp, "easy.nsi"); writeFileSync(nsi, script);
  mkdirSync(path.dirname(path.resolve(destination)), { recursive: true });
  execFileSync(nsis, ["/V2", nsi], { stdio: "inherit" });
  console.log("Single-file launcher ready: " + destination);
} finally { rmSync(tmp, { recursive: true, force: true }); }
