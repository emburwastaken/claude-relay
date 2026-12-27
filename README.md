# Claude Relay

**Use Claude Code together with a friend — from two different PCs.**

One of you hosts. The other sees every Claude chat live and can type into it, approve what Claude does, change the model, and browse files — all inside the Claude app, as if it were your own.

It's built for real pair-programming and for keeping work moving when one of you steps away: you can approve what Claude is waiting on so your friend doesn't lose their place, and they can do the same for you. Your two PCs talk directly over a private link — no shared accounts, no middle-man server — and the host stays in control the whole time.

It feels like a built-in Claude feature, not a separate app.

---

## Install (one command)

You need the **Claude app** first — get it from [claude.ai/code](https://claude.ai/code).

Right-click the **Start button** → **Terminal** (or **Windows PowerShell**), then paste this and press Enter:

```powershell
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; irm 'https://raw.githubusercontent.com/emburwastaken/claude-relay/main/install.ps1' | iex
```

That's it. The installer does the rest automatically:

- Installs the Relay add-on
- Installs **Tailscale** (the free, private link between your two PCs) if you don't have it
- Fixes common connection problems (outdated security settings, blocked DNS)
- Asks for Administrator so it can fix things for you

When it's done, **fully quit and reopen Claude** (right-click its icon near the clock → Quit), then open a Code chat and type:

```
/friend
```

A panel opens and walks you through connecting. Both friends install the same way.

> If anything can't finish automatically, the installer leaves a folder on your Desktop with simple step-by-step instructions. You're never left stuck.

---

## What you can do

- See all of your friend's Claude chats, live
- Type messages, approve or deny what Claude does, change model and effort
- Browse and read files in their project
- Live cursors, emoji reactions, "is typing" indicators
- Notifications with sounds, Do Not Disturb, per-chat mute
- Weekly and hourly usage limits at a glance
- Works even when your friend is away

You stay in control: the person hosting chooses whether a friend gets full control or can only watch, and can pause or disconnect at any time with the buttons above their message box.

---

## Troubleshooting

**`/friend` isn't a command** — You need to *fully* quit and reopen Claude (right-click its icon near the clock → Quit), not just open a new chat.

**Can't reach GitHub / sites won't load** — Your internet provider may be blocking them. Open **Terminal (Admin)** and run the install command again; it can switch you to a reliable public DNS, which also fixes other blocked sites.

**Antivirus flagged something** — The small connection program (`relay-host.exe`) is sometimes flagged by mistake. It isn't a virus. The add-on tries to clear this automatically; if not, the install command (run as Administrator) adds an exclusion for it.

**Your friend can't see your PC** — Both of you need Tailscale installed and signed in, both PCs on, and Claude open on both. The `/friend` panel's **More → Check the connection** tells you exactly what's wrong.

---

## For developers

This repo holds the add-on (`packages/claude-share-mod`), the local connection program (`crates/relay-host`), and the installer (`install.ps1`). To rebuild the add-on bundle: `node tools/share-zip.mjs`.

The add-on installs through Claude's plugin marketplace:

```
/plugin install relay-share --marketplace emburwastaken/claude-relay
```
