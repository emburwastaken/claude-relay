# Compatibility and capability findings

Recorded 2026-12-26 on one Windows 10 LTSC 2021 (19044) x64 PC. Nothing here has been tested across two PCs.

## Versions observed

| Component | Version |
| --- | --- |
| Claude Desktop (MSIX) | 20.3155.1.0 |
| Code engine bundled with Desktop | 2.1.358 |
| Separate Claude Code CLI | 2.1.308 |
| Claude Agent SDK (pinned) | 0.3.358 |
| Node / Rust | 24.22.1 / 1.98.1 |
| WebView2 | 159.0.4402.78 |
| Tailscale | 1.102.4 |

## Capability matrix

Labels: **Documented** (official docs only), **Local** (observed on this PC), **Untested**, **Unsupported**.

| Operation | Relay-managed session | Existing local Code / Desktop session |
| --- | --- | --- |
| Discover | Local | Local: 27 of 27 Desktop session records matched a shared transcript |
| Read history | Local | Documented (`getSessionMessages`); see status.md for test evidence |
| Live stream | See status.md | Untested: transcript refresh only, no token stream |
| Send / stop / approve / answer | See status.md | Untested through the native window |
| Continue | See status.md | Documented as `resume` or `forkSession`; Relay uses a fork so there is never a second writer |
| Draft, caret, selection | Local | Untested; the prompt control exposes UIA Text and Value patterns |
| Attachments | Local with the test worker | Untested |

Ordinary cloud chats, cloud Code sessions, SSH and WSL sessions are not covered by local enumeration.

## Desktop surfaces inspected

- **Session records.** Desktop keeps `local_<uuid>.json` records whose `cliSessionId` names the shared transcript. This is an undocumented format. Only its key names and types were inspected.
- **UI Automation.** The first scan returned 15 elements and a second returned 352 in 55 ms, so Chromium appears to populate the tree lazily. `Send` exposes InvokePattern. The prompt box exposes TextPattern and ValuePattern. No control was invoked. The sidebar exposed 8 list items, so it cannot be treated as a complete catalog.
- **`claude://` links.** Registered by the package. The deep-link page read documents these for SSH sessions; a supported "open this local session" link was not found.
- **Cross-session messaging.** Documented between local sessions, but such a message cannot approve anything, so it does not provide co-ownership.
- **Channels.** Research preview, opt-in per CLI session. Desktop support was not established.
- **Shared session links.** Documented for reading. Not co-ownership.

## Authentication constraint

The [legal and compliance page](https://code.claude.com/docs/en/legal-and-compliance) says third-party developers may not route requests through Free, Pro, Max or Ultra plan credentials on behalf of their users, and directs Agent SDK products to API keys. It also bars using Anthropic's names in a product name without permission, which matters before any public release as "Claude Relay".

This PC is signed in with a personal Pro plan and has no API key configured.

**Decision (user, 2026-12-26):** no API key setup, and every other requested feature stays. The host enforces:

- Only the host submits input to Claude (new sessions, prompts, answers to Claude's questions), using the host's own sign-in.
- A trusted guest coedits the shared draft, which the host sends.
- A trusted guest can approve or deny tool requests and stop a run, and has chats, files, discussion and downloads. None of these submit a guest's request to Claude.

This narrows one default in the original brief: a guest cannot submit prompts independently. Requirement records mark that as unmet, not done. A UI Automation bridge would not remove the constraint.

## Changing the Claude app

Inspected read-only with REA on 2026-12-26. Claude 20.3155.1.0 is an Electron app that checks the integrity of its own code archive and loads only that archive; running it as Node, Node options and the Node inspector are all switched off. Changing its files would break it and was not tried.

Claude Code's own mod system is the supported way in, and Relay uses it. Tested with engine 2.1.358 from the desktop app:

- A new chat loads the mod from the personal skills folder with nothing to click.
- A chat that is already open does not. Claude needs a restart for those.
- A friend's Allow in Relay ran a real file write. With friends' answers off, the request stayed with the host.
- Not tested: how the mod draws inside the desktop app itself.
