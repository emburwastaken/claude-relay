# Architecture

| Part | Location | Responsibility |
| --- | --- | --- |
| Desktop shell | `apps/desktop/src-tauri` | Window, tray, single instance, sign-in launch, finds the installed Claude engine |
| Interface | `apps/desktop/src` | Chats, shared drafts, approvals, files, downloads, themes |
| Host | `crates/relay-host` | Identity, policy, ordering, persistence, artifacts. Runs inside the shell or standalone |
| Agent worker | `packages/agent-worker` | The only code that uses the Agent SDK. JSON lines over a private pipe |
| Claude app mod | `packages/claude-app-mod` | Shows people, pointers, the shared draft and discussion inside the Claude app's Code chats |

## Decisions

- **Local and remote clients use the same API.** The host's own window has no shortcut around policy.
- **The original chat keeps its single writer.** Sending from an existing chat forks it with the SDK's `forkSession` and labels the result a copy. Relay never resumes a transcript Desktop may still be writing.
- **Durable before visible.** Events are committed to SQLite and then published under one lock, so stream order equals stored order. Clients replay from their last position.
- **Commands have receipts.** A repeated operation ID returns the first result. Commands in flight when the host dies are marked unknown, never rerun.
- **Drafts are Yjs documents merged on the host** (`yrs`). Send freezes and clears the draft in one step, so simultaneous Sends produce one submission.
- **CodeMirror instead of Monaco** for shared drafts: an established Yjs binding at a fraction of the size. Files use the same editor and merging, with a revision check at save.
- **Artifacts are content-addressed copies.** Downloads support ranges, and `If-Range` prevents joining bytes from different versions.
- **Claude's engine is not bundled.** The installer includes Node and the SDK script, and uses the Claude Code CLI already installed.
- **The Claude app is extended through its own mod system.** The host copies the mod into the user's Claude skills folder, updates it, and removes only files it wrote. The mod talks to the host over loopback with a key that changes at each start. Drafts are placed in the message box; the host presses Send.

## Appearance

The default theme follows the layout and colours shown on Anthropic's public Claude Code page. It uses Relay's own name and icon and the openly licensed Hanken Grotesk and JetBrains Mono fonts (OFL-1.1), not Anthropic's typefaces or logo.
