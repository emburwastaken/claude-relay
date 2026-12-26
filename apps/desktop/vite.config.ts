import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json" with { type: "json" };
// Personal builds can add a companion. GitHub builds never do, even on a PC that has the file.
const at = (p: string) => fileURLToPath(new URL(p, import.meta.url)), own = at("./src/local/mascot.tsx"), mine = process.env.RELAY_EDITION !== "github" && existsSync(own);
console.log(mine ? "Personal build" : "GitHub build");
export default defineConfig({ plugins: [react()], resolve: { alias: { "#mascot": mine ? own : at("./src/no-mascot.ts") } }, define: { __VERSION__: JSON.stringify(pkg.version) }, build: { target: "es2023", assetsInlineLimit: 0, chunkSizeWarningLimit: 1500 } });
