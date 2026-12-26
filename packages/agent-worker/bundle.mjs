// Produces a self-contained worker folder for the installer: one script plus the Node runtime.
import { build } from "rolldown"; import { copyFileSync, mkdirSync, rmSync, existsSync } from "node:fs"; import path from "node:path";
const out = path.resolve(import.meta.dirname, "bundle"); rmSync(out, { recursive: true, force: true }); mkdirSync(out);
await build({ input: path.resolve(import.meta.dirname, "dist/main.js"), platform: "node", output: { file: path.join(out, "worker.mjs"), format: "esm", codeSplitting: false } });
copyFileSync(process.execPath, path.join(out, "node.exe"));
const lic = path.join(path.dirname(process.execPath), "LICENSE"); if (existsSync(lic)) copyFileSync(lic, path.join(out, "NODE-LICENSE.txt"));
