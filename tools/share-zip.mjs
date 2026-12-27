// Packs the add-on for a friend's Claude as a zip. addon/ is the copy friends download from GitHub; Relay also serves one at /relay-share.zip.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"; import { crc32 } from "node:zlib";
const from = "packages/claude-share-mod/", files = [".claude-plugin/plugin.json", "hooks/hooks.json", "hooks/register.tsx", "types/index.d.ts"], parts = [], dir = []; let at = 0;
for (const f of files) {
  const name = Buffer.from("relay-share/" + f), data = readFileSync(from + f), h = Buffer.alloc(26); // stored as they are, no compression
  h.writeUInt16LE(20, 0); h.writeUInt16LE(0x21, 8); h.writeUInt32LE(crc32(data), 10); h.writeUInt32LE(data.length, 14); h.writeUInt32LE(data.length, 18); h.writeUInt16LE(name.length, 22);
  const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), h, name, data]), tail = Buffer.alloc(14); tail.writeUInt32LE(at, 10);
  dir.push(Buffer.concat([Buffer.from("PK\x01\x02", "latin1"), Buffer.from([20, 0]), h, tail, name])); parts.push(local); at += local.length;
}
const d = Buffer.concat(dir), end = Buffer.alloc(18); end.writeUInt16LE(files.length, 4); end.writeUInt16LE(files.length, 6); end.writeUInt32LE(d.length, 8); end.writeUInt32LE(at, 12);
for (const to of ["apps/desktop/public", "addon"]) { mkdirSync(to, { recursive: true }); writeFileSync(to + "/relay-share.zip", Buffer.concat([...parts, d, Buffer.from("PK\x05\x06", "latin1"), end])); }
