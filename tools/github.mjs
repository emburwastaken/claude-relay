// Builds the versions for GitHub, which leave out anything personal: npm run build:github
import { execSync } from "node:child_process"; import { readFileSync, readdirSync, existsSync } from "node:fs"; import path from "node:path";
process.env.RELAY_EDITION = "github"; const run = (c) => execSync(c, { stdio: "inherit" });
run("npm run build:installers");
// Stop if anything personal slipped in.
const own = "apps/desktop/src/local/mascot.tsx", words = existsSync(own) ? [...readFileSync(own, "utf8").matchAll(/(?:name|says|title): "([^"]+)"/g)].map((m) => m[1]) : [];
const js = readdirSync("apps/desktop/dist/assets").filter((f) => /\.(js|css)$/.test(f)).map((f) => readFileSync(path.join("apps/desktop/dist/assets", f), "utf8")).join("\n"), hit = words.find((w) => js.includes(w));
if (hit) throw new Error("A personal part is in the GitHub build: " + hit);
run("node tools/package.mjs");
