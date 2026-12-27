# Handoff

- **Repository**: branch `main` at `emburwastaken/claude-relay`. On 2026-12-27 the user asked for it to be public, for the add-on. Only they can switch that on, in its settings.
- **Main product now**: the add-on in `packages/claude-share-mod`, used by both friends inside Claude with `/friend`. No Relay app needed. `node tools/share-zip.mjs` rebuilds `addon/relay-share.zip`; commit it to publish.
- **Installer**: `release/ClaudeRelay-1.0.0-setup.exe` (installs for one user, no admin rights) and an `.msi`. The `.msi` failed on the friend's PC for an unknown reason. Both unsigned and ignored by Git.
- **Personal part**: `apps/desktop/src/local/` stays on the user's PC. Git ignores it and GitHub builds leave it out. Both build commands need `TAURI_SIGNING_PRIVATE_KEY` set to the update key.
- **App data**: `%LOCALAPPDATA%\local.clauderelay.desktop`. Test data is in `.relay-data/` (ignored), including four test chats moved out of `~/.claude/projects`.
- **Written for Claude**: `~/.claude/skills/relay-link` (the mod) and `~/.clauderelay/link.json` (a local key that changes at each start). Neither exists until Relay first runs.

| Task | Command |
| --- | --- |
| Build for development | `npm run build` |
| Free tests | `npm test` |
| Two-person interface test, headless in the default browser | `node tests/live/ui.mjs <outDir>` |
| Mod checks | `claude plugin validate packages/claude-app-mod`, then `claude plugin test packages/claude-app-mod` |
| Real-engine proofs (use a little plan usage) | `npm run proof`, `node tests/live/mod-proof.mjs` with `RELAY_CLAUDE_PATH` set |
| Installers for the user's own PC | `npm run build:mine`, into `release/` |
| Installers for GitHub, without personal parts | `npm run build:github`, into `release-github/` |
| Publish a version on the private Releases page | `npm run release 1.1 "What changed"`. Always uses the GitHub build |
| Check an unpacked installer | `node tests/live/packaged.mjs <claude-relay.exe> <out.png>` |

## Decisions to keep

- No API keys. A friend's messages go to Claude only after that Claude's owner turned it on, and they are marked as the friend's.
- Never patch Claude. The mod uses Claude Code's own mod system.
- Friends can answer the Claude app's permission requests only in chats where the host turns it on.
- Tests use the default browser, never Edge. New pieces should be open source where possible.

- The friend can host with only an add-on in their Claude (`packages/claude-share-mod`, code in `friends.rs` and `Friend.tsx`). Full control is one click by the friend, never a silent default. `tests/live/share-proof.mjs` checks it with a real engine.

## Known loose ends

- Uninstalling Relay leaves the mod folder behind. It does nothing without Relay. Turning off "Show Relay in the Claude app" first removes it.
- Before publishing: Anthropic says third-party products must use API keys and may not route requests through people's plan sign-ins. Relay's own chats do that. The mod does not. The installer also bundles the Agent SDK script, which is "all rights reserved" under the Commercial Terms.

**Decision, 2026-12-26: Relay stays private.** Never make the repository public.

## Setting up updates (only if that decision changes)

1. Create the public repository `emburwastaken/claude-relay` and add it as `origin`.
2. Add the contents of `%USERPROFILE%\.claude-relay-signing-key\update.key` as the Actions secret `TAURI_SIGNING_PRIVATE_KEY`. Back that file up: without it, installed copies can't be updated.
3. Run `npm run release 1.0.0`. This also makes the installer link in invites work.

## Next action

Install the MSI on the host, restart Claude, open a Code chat and check the Relay row, the draft and a friend's pointer. Then sign in to Tailscale on both PCs and repeat with the friend.

## Friend's installation report (2026-12-26)

Friend reportedly cannot run either installer or extract the ZIP. Exact errors and Windows version are still unknown; the cause is not established. Both pre-existing ZIPs were fully readable locally, and Windows Installer opened both MSI databases successfully. This is not proof of a successful installation on the friend's PC.

Packaging now creates ZIP entries with forward slashes, extracts the result and compares every file's SHA-256 before replacing release files. `SHA256SUMS.txt` accompanies the three downloads and is included by the release workflow. The portable checker saves a TEMP report, checks the bundled Node runtime, and verifies the local health endpoint instead of assuming a surviving process means startup succeeded. See release notes for MSI logging and download checks. No remote-PC installation test has been performed.

Rebuilt GitHub-edition EXE and MSI successfully, then ran `tools/package.mjs` with `RELAY_EDITION=github`; verified portable extraction and every file hash. Tauri's overall build command returned an error after creating both installers because the updater private key was not loaded. These are manual downloads; no fresh updater signatures were generated. Existing `release/` personal artifacts were left untouched. Nothing was pushed or published.

Follow-up: source was pushed as `82a84b2` and v1.0 was published. The single-file `ClaudeRelay-1.0-Start-Relay.exe` is now the recommended download. It uses NSIS to extract directly to a content-specific folder under local app data, verifies its payload manifest, restores damaged/missing files once, checks Node, verifies Microsoft's WebView2 setup signature before installing that prerequisite when absent, and waits for Relay's health endpoint. Failures show a persistent dialog and save logs under `%LOCALAPPDATA%\ClaudeRelay\logs`. `node tests/integration/easy.test.mjs` tests extraction, preflight, damage detection, repair of damaged/missing files, and the missing-WebView2 check-only path. It does not prove startup on the friend's PC or exercise a real WebView2 install; existing Relay was left running during these checks. Packaging now produces four app downloads plus checksums and the MSI diagnostic helper.
