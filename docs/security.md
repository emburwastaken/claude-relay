# Security model

## Who is trusted

- **Host**: the Windows user running Relay. Holds the only credential that can administer the workspace or submit input to Claude.
- **Trusted co-owner (guest)**: a person the host invited and approved. This is a broad grant. Approving a tool request can run a command on the host's PC, and editing project files can change what later builds run. Relay does not sandbox either.
- **Everyone else** on the private network: can reach the page, the health check and the pairing form. Nothing else.

## Enforced by the host

- Device tokens are 256-bit random values, stored only as SHA-256 hashes. A display name is never identity.
- Invitations are single use, expire after one hour, and give a pending device nothing until the host compares a six-digit number and approves it. Pairing is limited to 10 attempts a minute.
- `agent.submit` and `admin` cannot be granted to a guest, even by a modified request. A guest's decision never carries text or answers to Claude.
- Permission is re-read for each request and each live delivery. Revocation closes the socket and invalidates download links.
- Relay listens only on loopback and, if the host turns it on, a Tailscale address. It refuses other addresses because its own transport is plain HTTP and relies on Tailscale's encryption.
- File paths are resolved through links before the containment check. Traversal, alternate streams, device names and junction escapes are rejected.
- Guests cannot write files that configure Claude, Git, MCP or VS Code, and likely credential files are hidden from them. This is a name filter, not a guarantee.
- The host token and saved guest tokens are encrypted with Windows DPAPI.
- The mod's routes accept only loopback requests with its key, and that key opens nothing else. Any program running as the host's Windows user can read it.
- Friends can answer permission requests from the Claude app only in chats where the host turned that on. If Relay stops or errors, Claude's normal dialog appears.
- **Stop sharing** takes effect at once: Relay stops listening on Tailscale, closes friends' connections and refuses anything left open. It doesn't undo what friends already read or downloaded.
- Updates come from this project's GitHub releases and install only if signed with the project's update key. The private key is in `%USERPROFILE%\.claude-relay-signing-key` and, once releases are set up, in a GitHub secret. It must never be committed.
- Relay downloads Tailscale only from pkgs.tailscale.com and opens it only if Tailscale Inc. signed it.
- Chat content renders without raw HTML, remote images or scripts. The app window has no privileged IPC.

## A friend's Claude, used from here

The friend adds `relay-share` to their own Claude and clicks "Allow everything" or "Only let them watch this chat". Nothing is sent before that click.

- Full control means the Relay owner can run commands on the friend's PC through Claude, also while the friend is away. The add-on says so before the click. Hide chat, Only let them watch and Disconnect work at once.
- The friend's device can use only the `/api/friends` routes. It can't read this PC's chats, files or live feed, and approving it can't widen that.
- Other guests can't see or use the friend's Claude.
- Messages reach Claude marked with who sent them. They are never passed off as the friend's own words.
- No answer, a lost connection or an error never counts as Allow.
- The add-on connects only to Tailscale addresses. No sign-in, cookie or key leaves the friend's PC.
- Their chats are kept in memory here and never saved. The connection token is kept in the add-on's own storage on their PC.

## Known gaps

- A file could be swapped between the path check and the open by another process on the host.
- Chats are shared as stored. Secrets inside a transcript are not redacted. The host can hide a chat from guests.
- Copies a guest already received cannot be recalled.
- No independent security review has been done.
