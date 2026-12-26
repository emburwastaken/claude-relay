// Gathers what a release needs: the installer under two names, and the signed description installed copies read.
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
const { version } = JSON.parse(readFileSync("package.json", "utf8")), dir = "target/release/bundle/msi/", msi = readdirSync(dir).find((f) => f.includes("_" + version + "_") && f.endsWith(".msi"));
if (!msi) throw new Error("Build the installer first: npm run build:msi");
mkdirSync("release", { recursive: true });
for (const f of readdirSync("release")) rmSync("release/" + f, { force: true }); // the folder may be open in File Explorer
copyFileSync(dir + msi, `release/ClaudeRelay-${version}-x64.msi`); copyFileSync(dir + msi, "release/ClaudeRelay.msi");
writeFileSync("release/latest.json", JSON.stringify({ version, pub_date: new Date().toISOString(), platforms: { "windows-x86_64": { signature: readFileSync(dir + msi + ".sig", "utf8"), url: `https://github.com/emburwastaken/claude-relay/releases/download/v${version}/ClaudeRelay-${version}-x64.msi` } } }, null, 2));
console.log("release/ is ready for " + version);
