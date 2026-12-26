// Gathers the finished installers in release/, plus the signed description installed copies would read if updates were ever turned on.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
const { version } = JSON.parse(readFileSync("package.json", "utf8")), find = (kind, end) => { const d = "target/release/bundle/" + kind + "/"; const f = existsSync(d) && readdirSync(d).find((x) => x.includes("_" + version + "_") && x.endsWith(end)); return f && d + f; };
const exe = find("nsis", ".exe"), msi = find("msi", ".msi");
if (!exe) throw new Error("Build the installer first: npm run build:exe");
mkdirSync("release", { recursive: true });
for (const f of readdirSync("release")) rmSync("release/" + f, { force: true }); // the folder may be open in File Explorer
copyFileSync(exe, `release/ClaudeRelay-${version}-setup.exe`); if (msi) copyFileSync(msi, `release/ClaudeRelay-${version}-x64.msi`);
writeFileSync("release/latest.json", JSON.stringify({ version, pub_date: new Date().toISOString(), platforms: { "windows-x86_64": { signature: readFileSync(exe + ".sig", "utf8"), url: `https://github.com/emburwastaken/claude-relay/releases/download/v${version}/ClaudeRelay-${version}-setup.exe` } } }, null, 2));
console.log("release/ is ready for " + version);
