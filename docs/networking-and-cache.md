# Networking and cache

- One WebSocket per window carries events, drafts and presence. Events have sequence numbers, so a reconnecting window replays what it missed. A repeated command returns its first receipt.
- Presence and pointers are temporary. They are never stored or replayed.
- Downloads use separate HTTP range requests tied to a content hash, so an interrupted file resumes only against the same version.
- Friends connect over a Tailscale address, which encrypts the traffic. Relay refuses other network addresses.
- The mod uses `127.0.0.1` only, with its own key. It waits on a request that returns when something changes.

| Cached | Where | Refreshed |
| --- | --- | --- |
| Chat list | Host memory | Every few seconds |
| Message search | SQLite full-text index on the host | When a transcript changes; can be rebuilt in Settings |
| Events, receipts, drafts | SQLite on the host | Written before anyone sees them |
| Downloads | Content-addressed files on the host | Never change; removed by the user |

T20 covers a slow, lossy simulated link. Real two-PC latency has not been measured.
