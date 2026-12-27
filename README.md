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

### Don't want to use a terminal?

Download **[install.bat](https://github.com/emburwastaken/claude-relay/raw/main/install.bat)** (right-click the link → *Save link as…*), then **double-click it**. It asks for Administrator — click **Yes** — and does everything above for you. If Windows shows a blue "Windows protected your PC" box, click **More info → Run anyway** (it's just a new file, not a known one yet).

### Can't reach GitHub at all? (offline bundle)

If the person you're inviting has GitHub blocked on their network, grab **[Claude-Relay-offline.zip](https://github.com/emburwastaken/claude-relay/releases/latest)** from the latest release and send it to them any other way (chat, email, USB). It contains the whole add-on, a double-click installer, and a plain-English READ ME — they never touch GitHub. They still need the free Claude app (claude.ai/code) and Tailscale (tailscale.com), neither of which is GitHub.

---

## What you can do

- See all of your friend's Claude chats, live — read along as Claude works
- Type messages, approve or deny what Claude does, change model and effort
- Let safe, read-only steps (Read, Grep, Glob) approve automatically if you want
- Browse, **search inside** and read files in their project; save a file to your own PC
- See what your friend is typing, live, as they type it (with "show more" for long messages)
- See pictures shared in a chat — or turn them off to save data
- Live cursors (on by default), emoji reactions, and a friend avatar
- Works even when your friend is away

**Finding your way around:**

- Unread dots, an "only the chats that need me" filter, and find-a-chat-by-name
- "Show more" on long replies, a "~N min read" estimate, and a "new since you looked" line
- A shared to-do list and a shared notepad you both edit
- "Catch me up" to summarise a chat you've been away from, and "edited here" to see what changed

**Settings that keep it comfortable:**

- Notifications with sounds and Do Not Disturb; per-chat level (everything / only approvals / nothing)
- Data saver and an adjustable refresh rate for slower connections; reduce-motion and compact views
- Weekly and hourly usage limits at a glance

You stay in control: the person hosting chooses whether a friend gets full control or can only watch, can keep pictures private, set time and message limits, hide a project, and pause or disconnect at any time with the buttons above their message box.

---

## Staying up to date

When a new version is out, Relay shows an **Update ready** notice with a one-click **Update now** button (there's also a "copy the command" option). Click it, then fully restart Claude. You can always reinstall with the one command above, too.

---

## How it works (and what actually gets installed)

There's **no separate "Relay app" to learn** — everything you do happens **inside Claude**, in the `/friend` panel. That's the whole product.

The one command installs two things, and here's why each is needed:

- **The Relay add-on** — this *is* Relay. It lives inside Claude and adds the `/friend` panel, the live view, approvals, and everything else. This is the only part you ever actually use.
- **Tailscale** — a small, free background app that creates a private, direct link between your two PCs (so you don't need to open ports, run a server, or trust some company's cloud in the middle). You sign into it once and then forget it — it just sits quietly in the background. You never open it again; Relay uses it for you.

That's it. There's also a tiny helper program the add-on runs on the host's PC to answer the other person — it comes bundled with the add-on, so it's not a separate download or something you manage.

**Will my experience be worse?** No. You use Claude exactly like normal — same app, same chats. Relay just adds the ability to share them. When you're not connected, nothing changes. Tailscale running in the background doesn't slow anything down, and the connection is direct between your two PCs, so it's fast.

---

## Troubleshooting

**`/friend` isn't a command** — You need to *fully* quit and reopen Claude (right-click its icon near the clock → Quit), not just open a new chat.

**Can't reach GitHub / sites won't load** — Your internet provider may be blocking them. Open **Terminal (Admin)** and run the install command again; it can switch you to a reliable public DNS, which also fixes other blocked sites.

**`install.bat` won't open / Windows blocks it** — A brand-new batch file can trip SmartScreen or antivirus. Click **More info → Run anyway** on the blue box. If it's blocked completely, skip the `.bat` and use the one-line command at the top of this page instead (in **Terminal (Admin)**) — it does exactly the same thing.

**Antivirus flagged something** — The small connection program (`relay-host.exe`) is sometimes flagged by mistake. It isn't a virus. The add-on tries to clear this automatically; if not, the install command (run as Administrator) adds an exclusion for it.

**Your friend can't see your PC** — Both of you need Tailscale installed and signed in, both PCs on, and Claude open on both. The `/friend` panel's **More → Check the connection** tells you exactly what's wrong.

---

## For developers

This repo holds the add-on (`packages/claude-share-mod`), the local connection program (`crates/relay-host`), and the installer (`install.ps1`). To rebuild the add-on bundle: `node tools/share-zip.mjs`.

The add-on installs through Claude's plugin marketplace:

```
/plugin install relay-share --marketplace emburwastaken/claude-relay
```
