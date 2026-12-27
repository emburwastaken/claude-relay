# Status

Updated 2026-12-26, version 1.0.0. Labels: **Local** (tested on one PC), **Unverified** (built, not tested), **Partial**, **Blocked**, **Not built**. Nothing is verified across two PCs.

| Spec | Requirement | State | Evidence or gap |
| --- | --- | --- | --- |
| 2 | Stream, follow up, edit, approve, ask, stop, resume | Local | `npm run proof` against the real engine |
| 3 | Relay inside the real Claude app | Partial | A mod Relay installs itself. Loading, permission requests and Allow are proven with the real engine (`mod-proof.mjs`). The Relay row was seen in the real desktop app on the user's PC; the newer draft card and close button are tested only outside it |
| 3 | Friends' pointers inside the Claude app | Unverified | Host data and mod drawing are tested separately. Matching a drawn message to its stored ID is untested in the desktop app |
| 3 | Host's own pointer from the Claude app | Blocked | Mods aren't given the pointer's position over ordinary chat text. Relay's own window shares it |
| 3 | Plain Chat tab | Blocked | Claude's mods run in Code chats only |
| 4 | One writer per chat | Local | Relay's Send continues a labelled copy. A draft used in the Claude app stays in the original chat |
| 5 | No API keys, host sign-in only | Local | User decision, see compatibility.md |
| 7 | Pairing, revocation, replay prevention, encrypted credentials | Local | T01, T02. Windows DPAPI |
| 8 | Guest sends prompts to Claude alone | By choice | The owner of the Claude turns it on, for each chat or friend. Off otherwise, and the guest uses the shared draft. Anthropic's terms say an account isn't to be made available to others, so this is the owner's decision |
| 8 | Roles, custom permissions, approve, stop, files, Git, builds | Local | T02, T06, T12, T15 |
| 10 | Chat list, message search, rename, pin, archive, tabs, split, quick open | Local | Host and interface tests |
| 11 | Receipts, one decision per request, discussion | Local | T05, T06 |
| 12 | Shared and private drafts, carets, pointers, touch, follow, waves | Local | T08, T09, T25 in Relay's window. Input methods for other languages are untested |
| 13 | Live file editing, conflicts, diffs | Local | T10. Code in chats is coloured, files are not |
| 14, 15 | Downloads, uploads, archives, attachments, build cards | Local | T11, T15 |
| 16, 17 | Caching, replay, slow and lossy links | Partial | T20 on one PC. No real network measurements |
| 19 | Host restart and worker crash | Local | T07, T13 |
| 20 | Backup and restore | Local | T14, T23. Moving hosting to another PC has only backup and restore |
| 21, 22 | Daily interface, themes, custom theme | Local | Lowest text contrast 4.7:1. No screen-reader pass |
| 23 | Original icon | Local | The tray uses the colour icon; no monochrome version |
| 24 | MSI | Partial | Unsigned. An unpacked copy passes `packaged.mjs`. Installing worked on the host PC. Repair and in-place upgrade are untested |
| Setup | First run, resume, ready check | Local | T28 |
| Setup | Tray, start with Windows, notifications | Unverified | Built. Only single-instance handover is tested |
| Setup | Profile pictures | Not built | Names and colours only |
| 14 | Any file type, up to 2 GB, in drafts and Discussion | Local | Images, PDFs and text go to Claude directly; other files are handed over as a path. A real Claude read an attached text file |
| Setup | Tailscale install and sign-in from Relay, folder picker | Unverified | Built. The real installer download, sign-in page and picker have not been exercised |
| Setup | Updates from GitHub | Blocked | The user keeps Relay private, and installed copies can't download from a private repository without a sign-in. The code is there but finds nothing. Send new installers by hand |
| Setup | Join from a plain browser, nothing installed but Tailscale | Local | `ui.mjs` runs the friend's side in a browser with the limits of a plain address. Not yet tried from another PC |
| Setup | Invite as a page a friend can open before Tailscale, with the installer link and steps | Local | `invite.test.mjs`; opened in a browser. Not yet used by a friend |
| Setup | Stop sharing, join a friend, come back | Local | One "Share or join" button. Real Tailscale cut-off in `lib.rs`; switching between two hosts in `ui.mjs` |
| Friend | The add-on alone, on both sides, inside Claude (`/friend`) | Local | `share-proof.mjs`: two real Claude chats on one PC over its Tailscale address. Not yet tried from a second PC, and its panel has not been clicked in the Claude desktop app |
| Friend | Friend's Claude tab: chats, sending, approving, questions, model, effort, Stop, new chat | Local | `friends.test.mjs`, `friend-ui.mjs`, and `share-proof.mjs` with a real Claude engine on one PC. Not yet tried from a second PC or inside the Claude desktop app |
| Friend | Friend's earlier chats | Partial | Listed and readable. Writing in one needs it open in Claude on the friend's PC |
| Friend | Friends send into this PC's Claude ("Let friends send") | Local | `desk.test.mjs` for delivery and permissions. The switch is tested in the mod. Not yet tried with a real engine |

Last run: mods 9 and 6, integration 44, Rust 6, the two-person interface test (46) and the friend's Claude test (14), all passing. The packaged-app test was not repeated for this build.
