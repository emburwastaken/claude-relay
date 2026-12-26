// Pushes an update: npm run release 1.2.0 "What changed". GitHub builds it, and every installed Relay downloads it.
import { execFileSync } from "node:child_process"; import { readFileSync, writeFileSync } from "node:fs";
const [next, ...words] = process.argv.slice(2), git = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim(), now = JSON.parse(readFileSync("package.json", "utf8")).version;
if (!/^\d+\.\d+\.\d+$/.test(next ?? "")) { console.log(`This is ${now}. Give the next version: npm run release 1.2.0 "What changed"`); process.exit(1); }
if (next.split(".").map((n) => n.padStart(6, "0")).join() < now.split(".").map((n) => n.padStart(6, "0")).join()) { console.log(`${next} is older than ${now}.`); process.exit(1); }
if (next !== now) {
  for (const f of ["package.json", "apps/desktop/package.json", "packages/agent-worker/package.json", "packages/claude-app-mod/.claude-plugin/plugin.json", "apps/desktop/src-tauri/tauri.conf.json"]) writeFileSync(f, readFileSync(f, "utf8").replace(`"version": "${now}"`, `"version": "${next}"`));
  for (const f of ["apps/desktop/src-tauri/Cargo.toml", "crates/relay-host/Cargo.toml"]) writeFileSync(f, readFileSync(f, "utf8").replace(`version = "${now}"`, `version = "${next}"`));
  writeFileSync("packages/claude-app-mod/hooks/register.tsx", readFileSync("packages/claude-app-mod/hooks/register.tsx", "utf8").replace(`VERSION = '${now}'`, `VERSION = '${next}'`));
  execFileSync("npm", ["install", "--package-lock-only"], { stdio: "inherit", shell: true }); execFileSync("cargo", ["update", "--workspace"], { stdio: "inherit" });
}
git("add", "-A"); if (git("status", "--porcelain")) git("commit", "-m", words.join(" ") || "Claude Relay " + next);
git("tag", "v" + next); git("push", "origin", "HEAD", "v" + next);
console.log("Pushed. GitHub builds it now: https://github.com/emburwastaken/claude-relay/actions");
