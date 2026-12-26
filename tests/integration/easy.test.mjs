// Runs only preflight checks; never installs a runtime or opens Relay.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const exe = path.resolve(process.argv[2] ?? "release-github/ClaudeRelay-1.0-Start-Relay.exe");
const root = mkdtempSync(path.join(tmpdir(), "relay-easy-test-"));
const unpacked = path.join(root, "unpacked"), env = { ...process.env, LOCALAPPDATA: root };
const run = () => {
  const r = spawnSync(exe, ["/S", "/CHECKONLY", `/D=${unpacked}`], { env, timeout: 90000, windowsHide: true });
  assert.ifError(r.error); assert.equal(r.status, 0, "self-extraction and preflight succeeded");
};
try {
  run();
  assert.ok(existsSync(path.join(unpacked, "payload-sha256.json")));
  console.log("PASS single-file extraction and startup checks");
  const worker = path.join(unpacked, "worker/worker.mjs"), original = readFileSync(worker);
  writeFileSync(worker, "damaged worker");
  const checker = path.join(unpacked, "check/start.ps1");
  const result = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", checker, "-CheckOnly"], { env, encoding: "utf8", timeout: 30000, windowsHide: true });
  assert.ifError(result.error); assert.equal(result.status, 2); assert.match(result.stdout, /damaged: worker\/worker.mjs/);
  console.log("PASS damaged payload is detected with a saved report");
  run(); assert.deepEqual(readFileSync(worker), original);
  console.log("PASS launcher automatically restores a damaged file");
  rmSync(path.join(unpacked, "worker/node.exe"));
  run(); assert.ok(existsSync(path.join(unpacked, "worker/node.exe")));
  console.log("PASS launcher automatically restores a missing runtime");
  // Exercise the documented check-only behavior without touching WebView2.
  const ps = `. $env:RELAY_CHECKER -Root $env:RELAY_ROOT -CheckOnly -LogRoot $env:RELAY_LOGS; function Get-WebViewVersion { $null }; function Start-Process { throw 'Unexpected repair or app launch' }; exit (Invoke-RelayStart)`;
  const missing = spawnSync("powershell", ["-NoProfile", "-Command", ps], { env: { ...env, RELAY_CHECKER: checker, RELAY_ROOT: unpacked, RELAY_LOGS: path.join(root, "missing-webview-logs") }, encoding: "utf8", windowsHide: true, timeout: 30000 });
  assert.ifError(missing.error); assert.equal(missing.status, 1); assert.match(missing.stdout, /WebView2 is missing/);
  console.log("PASS missing WebView2 check does not install or launch anything");
} finally {
  // Only this test's own temporary directory can be removed.
  assert.equal(path.dirname(root), tmpdir());
  assert.ok(path.basename(root).startsWith("relay-easy-test-"));
  rmSync(root, { recursive: true, force: true });
}
