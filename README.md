# Claude Relay: use Claude together with a friend

This add-on lets you and a friend work in the same Claude Code chats, from two PCs. You see your friend's chats beside your own, send messages, and approve things when they're away. They can do the same with yours.

It all happens inside the Claude app on Windows. There's no other app to learn.

## What you both need

- **The Claude app**, up to date, on Windows.
- **Tailscale**, a free app that makes a private link between your two PCs. Without it, the PCs can't find each other. Get it at https://tailscale.com/download and sign in.

## Step 1: Add it to Claude (both of you)

1. Open the Claude app and click **Code**.
2. Start a new chat and paste this:

   > Please install a Claude Code add-on for me. Download https://github.com/emburwastaken/claude-relay/raw/main/addon/relay-share.zip, show me what's in it, and put its relay-share folder in the .claude\skills folder in my user folder.

3. When Claude is done, start **another new chat** and type `/friend`.

A panel opens beside the chat. If Claude doesn't know `/friend`, quit Claude from its icon near the clock, open it again and try once more.

## Step 2: Connect

**If you want to use your friend's Claude**

1. In the panel, click **Use my friend's Claude**.
2. Follow the steps in the panel. They end with a message to send to your friend.
3. Your friend reads you a number. If it matches the one in your panel, click **Yes, it matches**.

**If your friend wants to use yours**

1. They send you a message. Copy the line in it that starts with `/friend` and paste it into a Claude Code chat.
2. Choose what they can do: **Allow everything**, or **Only let them watch this chat**.
3. Read them the number you see.

That's it. Next time it connects by itself.

## Good to know

- **"Allow everything" means a lot.** Your friend can see all your Claude Code chats, send messages, and approve commands. That lets them change files and run programs on your PC through Claude, even while you're away. It uses your Claude plan. Only allow someone you really trust.
- **You can stop any time.** Use the buttons above your message box: hide a chat, only let them watch, or disconnect.
- **The PC being used has to be on**, with the Claude app open and at least one Code chat open. The other person needs a chat open too.
- **Older chats can be read, not written in.** To write in one, the person whose PC it's on opens it first.
- **It's private.** Everything goes straight between your two PCs. No passwords or sign-ins are shared.

## If something doesn't work

- **"First, get Tailscale" keeps showing:** click the Tailscale icon near the clock and check that it says Connected. Turn off other VPNs, such as Cloudflare WARP, then restart the PC.
- **Windows asks about relay-host:** click **Allow**. That's the small program in this add-on that lets your friend's PC reach yours.
- **Your friend's PC doesn't answer:** check that they accepted your Tailscale share, and that both of you have Claude open.
- **The link ran out:** each one works once, for one hour. Click **Copy the steps for my friend** again.

## Remove it

Disconnect in the panel, then delete the `relay-share` folder from `.claude\skills` in your user folder.

This is a hobby project. It isn't made by or connected to Anthropic.

## What's in this repository

- `addon/relay-share.zip`: the add-on, ready to use.
- `packages/claude-share-mod`: its code. The small program inside it (`relay-host.exe`) is built from `crates/relay-host` with `node tools/share-zip.mjs`.
- Everything else belongs to an older, separate Relay app. You don't need it.
