# Handoff

- **Repository**: branch `main`. Nothing is on GitHub yet.
- **Installer**: `release/ClaudeRelay-1.0.0-setup.exe` (installs for one user, no admin rights) and an `.msi`. The `.msi` failed on the friend's PC for an unknown reason. Both unsigned and ignored by Git.
- **App data**: `%LOCALAPPDATA%\local.clauderelay.desktop`. Test data is in `.relay-data/` (ignored), including four test chats moved out of `~/.claude/projects`.
- **Written for Claude**: `~/.claude/skills/relay-link` (the mod) and `~/.clauderelay/link.json` (a local key that changes at each start). Neither exists until Relay first runs.

| Task | Command |
| --- | --- |
| Build for development | `npm run build` |
| Free tests | `npm test` |
| Two-person interface test, headless in the default browser | `node tests/live/ui.mjs <outDir>` |
| Mod checks | `claude plugin validate packages/claude-app-mod`, then `claude plugin test packages/claude-app-mod` |
| Real-engine proofs (use a little plan usage) | `npm run proof`, `node tests/live/mod-proof.mjs` with `RELAY_CLAUDE_PATH` set |
| Installer | `npm run build:exe` with `TAURI_SIGNING_PRIVATE_KEY` set to the update key, then `node tools/package.mjs` |
| Push an update | `npm run release 1.0.1 "What changed"`. GitHub Actions tests, builds, signs and publishes it |
| Check an unpacked installer | `node tests/live/packaged.mjs <claude-relay.exe> <out.png>` |

## Decisions to keep

- No API keys. Only the host submits to Claude. The mod fills the message box and never presses Send.
- Never patch Claude. The mod uses Claude Code's own mod system.
- Friends can answer the Claude app's permission requests only in chats where the host turns it on.
- Tests use the default browser, never Edge. New pieces should be open source where possible.

## Known loose ends

- Uninstalling Relay leaves the mod folder behind. It does nothing without Relay. Turning off "Show Relay in the Claude app" first removes it.
- Before publishing: Anthropic says third-party products must use API keys and may not route requests through people's plan sign-ins. Relay's own chats do that. The mod does not. The installer also bundles the Agent SDK script, which is "all rights reserved" under the Commercial Terms.

**Decision, 2026-12-26: Relay stays private.** Don't create a public repository or release.

## Setting up updates (only if that decision changes)

1. Create the public repository `emburwastaken/claude-relay` and add it as `origin`.
2. Add the contents of `%USERPROFILE%\.claude-relay-signing-key\update.key` as the Actions secret `TAURI_SIGNING_PRIVATE_KEY`. Back that file up: without it, installed copies can't be updated.
3. Run `npm run release 1.0.0`. This also makes the installer link in invites work.

## Next action

Install the MSI on the host, restart Claude, open a Code chat and check the Relay row, the draft and a friend's pointer. Then sign in to Tailscale on both PCs and repeat with the friend.
