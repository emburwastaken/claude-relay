// Gathers the finished installers and a no-install zip. Personal builds go in release/, GitHub builds in release-github/.
import { execFileSync } from "node:child_process"; import { createHash } from "node:crypto"; import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import path from "node:path";
const { version } = JSON.parse(readFileSync("package.json", "utf8")), name = version.replace(/\.0$/, ""), target = process.env.CARGO_TARGET_DIR ?? "target", out = process.env.RELAY_EDITION === "github" ? "release-github" : "release";
const find = (kind, end) => { const d = path.join(target, "release/bundle", kind), f = existsSync(d) && readdirSync(d).find((x) => x.includes("_" + version + "_") && x.endsWith(end)); if (!f) throw new Error("Build the installers first."); return path.join(d, f); };
const exe = find("nsis", ".exe"), msi = find("msi", ".msi");
const tmp = mkdtempSync(path.join(tmpdir(), "relay-zip-")), dir = path.join(tmp, "Claude Relay"); mkdirSync(path.join(dir, "check"), { recursive: true });
try {
copyFileSync(path.join(target, "release/claude-relay.exe"), path.join(dir, "claude-relay.exe")); cpSync("apps/desktop/dist", path.join(dir, "ui"), { recursive: true }); cpSync("packages/agent-worker/bundle", path.join(dir, "worker"), { recursive: true });
copyFileSync("tools/portable/check.ps1", path.join(dir, "check/check.ps1")); copyFileSync("tools/portable/If it does not open.cmd", path.join(dir, "If it does not open.cmd"));
const zip = `ClaudeRelay-${name}-no-install.zip`;
const easy = `ClaudeRelay-${name}-Start-Relay.exe`;
execFileSync(process.execPath, ["tools/easy.mjs", dir, path.join(tmp, easy)], { stdio: "inherit" });
execFileSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "tools/portable-archive.ps1", "-Source", dir, "-Destination", path.join(tmp, zip)], { stdio: "inherit" });
// Replace only release artifacts, after the new archive has passed extraction checks.
mkdirSync(out, { recursive: true });
for (const f of readdirSync(out).filter((f) => /^ClaudeRelay-.*\.(exe|msi|zip)$/.test(f))) rmSync(path.join(out, f));
copyFileSync(exe, `${out}/ClaudeRelay-${name}-setup.exe`); copyFileSync(msi, `${out}/ClaudeRelay-${name}.msi`); copyFileSync(path.join(tmp, zip), path.join(out, zip));
copyFileSync(path.join(tmp, easy), path.join(out, easy));
const files = readdirSync(out).filter((f) => /^ClaudeRelay-.*\.(exe|msi|zip)$/.test(f));
writeFileSync(path.join(out, "SHA256SUMS.txt"), files.map((f) => `${createHash("sha256").update(readFileSync(path.join(out, f))).digest("hex")}  ${f}`).join("\n") + "\n");
copyFileSync("tools/portable/Install-with-log.cmd", path.join(out, "Install-with-log.cmd"));
console.log(out + "/ is ready for " + name);
} finally { rmSync(tmp, { recursive: true, force: true }); }
