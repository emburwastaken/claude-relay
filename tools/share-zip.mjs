// Packs the add-on both friends use as addon/relay-share.zip, and a GitHub-free, double-click
// installer bundle as addon/Claude-Relay-offline.zip. The small program inside is built from crates/relay-host.
import { execFileSync } from "node:child_process"; import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import path from "node:path"; import { crc32, deflateRawSync } from "node:zlib";
const from = "packages/claude-share-mod/", target = process.env.CARGO_TARGET_DIR ?? "target", exe = path.join(target, "addon", "release", "relay-host.exe");
if (!process.argv.includes("--no-build") || !existsSync(exe)) {
  // Rust writes source paths into programs. These leave the builder's name and folders out.
  const flags = [[homedir(), "~"], [process.cwd(), "relay"]].map(([a, b]) => `--remap-path-prefix=${a}=${b}`);
  execFileSync("cargo", ["build", "--release", "-p", "relay-host", "--target-dir", path.join(target, "addon")], { stdio: "inherit", env: { ...process.env, CARGO_ENCODED_RUSTFLAGS: flags.join("\x1f") } });
}
// Build one .zip (deflate, no external tools) from [name, data] entries.
function zip(entries) {
  const parts = [], dir = []; let at = 0;
  for (const [f, data] of entries) {
    const name = Buffer.from(f), z = deflateRawSync(data, { level: 9 }), h = Buffer.alloc(26);
    h.writeUInt16LE(20, 0); h.writeUInt16LE(8, 4); h.writeUInt16LE(0x21, 8); h.writeUInt32LE(crc32(data), 10); h.writeUInt32LE(z.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), h, name, z]), tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10);
    dir.push(Buffer.concat([Buffer.from("PK\x01\x02", "latin1"), Buffer.from([20, 0]), h, tail, name])); parts.push(local); at += local.length;
  }
  const d = Buffer.concat(dir), end = Buffer.alloc(18); end.writeUInt16LE(entries.length, 4); end.writeUInt16LE(entries.length, 6); end.writeUInt32LE(d.length, 8); end.writeUInt32LE(at, 12);
  return Buffer.concat([...parts, d, Buffer.from("PK\x05\x06", "latin1"), end]);
}
const plugin = [".claude-plugin/plugin.json", "hooks/hooks.json", "hooks/register.tsx", "hooks/friend.tsx", "hooks/answers.ts", "hooks/common.ts", "hooks/cursor.tsx", "hooks/track.tsx", "hooks/net.ts", "hooks/share.ts", "types/index.d.ts", "README.md", "icon.svg"].map((f) => [f, readFileSync(from + f)]);
plugin.push(["bin/relay-host.exe", readFileSync(exe)]);
// 1) The add-on itself (installed via the marketplace / install.ps1).
const shareZip = zip(plugin.map(([f, data]) => ["relay-share/" + f, data]));
for (const to of ["apps/desktop/public", "addon"]) { mkdirSync(to, { recursive: true }); writeFileSync(to + "/relay-share.zip", shareZip); }
// 2) The offline bundle: same add-on + a local marketplace + a double-click installer + a READ ME.
// Send it to someone whose GitHub is blocked; they extract it and double-click, no download needed.
const offline = [
  ...plugin.map(([f, data]) => ["Claude Relay/relay-share/" + f, data]),
  ["Claude Relay/.claude-plugin/marketplace.json", readFileSync(from + "offline/marketplace.json")],
  ["Claude Relay/INSTALL - double-click me.bat", readFileSync(from + "offline/INSTALL - double-click me.bat")],
  ["Claude Relay/READ ME FIRST.txt", readFileSync(from + "offline/READ ME FIRST.txt")],
];
mkdirSync("addon", { recursive: true }); writeFileSync("addon/Claude-Relay-offline.zip", zip(offline));
