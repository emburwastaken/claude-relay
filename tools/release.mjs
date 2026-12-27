// Publishes a version on the private GitHub Releases page: npm run release 1.1 "What changed". Uses the GitHub build, never the personal one.
import { execFileSync } from "node:child_process"; import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"; import path from "node:path";
const [arg, ...words] = process.argv.slice(2), git = (a, env = {}, input) => execFileSync("git", a, { encoding: "utf8", input, env: { ...process.env, ...env }, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"] }).trim(), now = JSON.parse(readFileSync("package.json", "utf8")).version;
if (!/^\d+\.\d+(\.\d+)?$/.test(arg ?? "")) { console.log(`This is ${now}. Give the version: npm run release 1.1 "What changed"`); process.exit(1); }
const next = arg.split(".").length === 2 ? arg + ".0" : arg, name = next.replace(/\.0$/, ""), tag = "v" + name, sort = (v) => v.split(".").map((n) => n.padStart(6, "0")).join();
if (sort(next) < sort(now)) { console.log(`${next} is older than ${now}.`); process.exit(1); }
const replace = process.env.RELAY_REPLACE === tag; // set only when the user asked to replace that exact version
if (!replace && git(["ls-remote", "--tags", "origin", tag])) { console.log(`${tag} is already on GitHub.`); process.exit(1); }
if (next !== now) {
  for (const f of ["package.json", "apps/desktop/package.json", "packages/agent-worker/package.json", "packages/claude-app-mod/.claude-plugin/plugin.json", "apps/desktop/src-tauri/tauri.conf.json"]) writeFileSync(f, readFileSync(f, "utf8").replace(`"version": "${now}"`, `"version": "${next}"`));
  for (const f of ["apps/desktop/src-tauri/Cargo.toml", "crates/relay-host/Cargo.toml"]) writeFileSync(f, readFileSync(f, "utf8").replace(`version = "${now}"`, `version = "${next}"`));
  const mod = "packages/claude-app-mod/hooks/register.tsx"; writeFileSync(mod, readFileSync(mod, "utf8").replace(`VERSION = '${now}'`, `VERSION = '${next}'`));
  execFileSync("npm", ["install", "--package-lock-only"], { stdio: "inherit", shell: true }); execFileSync("cargo", ["update", "--workspace"], { stdio: "inherit" });
}
const files = () => existsSync("release-github") ? readdirSync("release-github").filter((f) => f.startsWith("ClaudeRelay-" + name)) : [];
if (!process.env.RELAY_BUILT) execFileSync("npm", ["run", "build:github"], { stdio: "inherit", shell: true });
if (files().length !== 4) throw new Error("release-github/ should hold four files for " + name);
git(["add", "-A"]); if (git(["status", "--porcelain"])) git(["commit", "-m", words.join(" ") || "Claude Relay " + name]);
// The files travel on a temporary branch with no history. They never join the code.
const env = { GIT_INDEX_FILE: path.resolve(".git/index-release") }; rmSync(env.GIT_INDEX_FILE, { force: true });
for (const [from, to] of [["docs/release-notes.md", "README.md"], ...["SHA256SUMS.txt", "Install-with-log.cmd"].map((f) => ["release-github/" + f, f]), ...files().map((f) => ["release-github/" + f, f])]) git(["update-index", "--add", "--cacheinfo", `100644,${git(["hash-object", "-w", "--no-filters", from])},${to}`], env);
const commit = git(["commit-tree", git(["write-tree"], env), "-m", "Claude Relay " + name]); rmSync(env.GIT_INDEX_FILE, { force: true });
git(["push", "origin", "HEAD"]); git(["push", "--force", "origin", commit + ":refs/heads/release-files"]);
git(["tag", ...(replace ? ["-f"] : []), tag]); git(["push", ...(replace ? ["--force"] : []), "origin", "refs/tags/" + tag]);
console.log("Pushed. It shows up in a minute: https://github.com/emburwastaken/claude-relay/releases");
