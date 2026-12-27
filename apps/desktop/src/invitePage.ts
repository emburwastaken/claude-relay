/** Tailscale's own installer link. It is always the newest version, straight from Tailscale. */
export const TAILSCALE = "https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe";
/** Only a link to Tailscale's own site is ever passed on to a friend. */
export const shareLink = (t: string) => { const m = /https:\/\/(?:login|console)\.tailscale\.com\/[\w./?=&%-]+/.exec(t); return m ? m[0] : ""; };
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export const inviteText = (link: string, share: string) => [
  "Join me in Claude Relay! It takes about 5 minutes the first time.", "",
  "1. Install Tailscale and sign in (free): https://tailscale.com/download", "   Why: it makes a private link between our two PCs, so nobody else can get in.",
  ...(share ? [`2. Open this and accept my PC: ${share}`, "   Why: it lets your Tailscale see my PC. You only do this once."] : []),
  `${share ? 3 : 2}. Open this in your browser: ${link}`, "   Type your name and click Join. Then tell me the number you see, so I know it's you.", "",
  "That last link works once, for one hour. If it runs out, ask me for a new one.", "If you have the Relay app, you can paste this whole message there instead."].join("\n");

// The repository is private: a friend must be invited to it and signed in to GitHub, so their browser downloads this, not Claude.
const ADDON = "https://github.com/emburwastaken/claude-relay/raw/main/addon/relay-share.zip";
/** For a friend whose own Claude will be used from here. They install nothing but Tailscale and a small add-on. */
export function showText(link: string, share: string) {
  const n = share ? 1 : 0;
  return ["Let me use your Claude Code with you! It takes about 5 minutes, once.", "",
    "1. Install Tailscale and sign in (free): https://tailscale.com/download", "   Why: it makes a private link between our two PCs.",
    ...(share ? [`2. Open this and accept my PC: ${share}`] : []),
    `${2 + n}. Accept my GitHub invite (check your email), then open this in the same browser to download the add-on: ${ADDON}`,
    `${3 + n}. In the Claude app, open the Code tab, start a chat and paste this:`, "",
    `Please install a Claude Code add-on from my friend. It's relay-share.zip in my Downloads folder. Show me what's in it, and put its relay-share folder in the .claude\\skills folder in my user folder.`, "",
    `${4 + n}. Start a new chat in the Code tab and paste this:`, "", `/relay-share ${link}`, "",
    `${5 + n}. Click "Allow everything", then tell me the number you see.`, "",
    "What you're allowing: I can see your Claude Code chats, send messages, and approve what Claude does. So I can approve commands while you're away. You can turn it off any time with the buttons above your message box.", "",
    "If step " + (4 + n) + " says it doesn't know that command, update Claude, quit it from its icon near the clock, and open it again.", `To add it by hand instead: open relay-share.zip and drag the relay-share folder into %USERPROFILE%\\.claude\\skills (make the skills folder if it isn't there).`, "The link works once, for one hour."].join("\n");
}

/** One file a friend can open before they have Tailscale. It holds the whole way in and checks the connection by itself. */
export function invitePage(name: string, link: string, share: string) {
  const who = esc(name || "your friend"), step = (title: string, body: string) => `<li><h2>${title}</h2>${body}</li>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Join ${who}</title>
<style>body{font:18px/1.55 system-ui,sans-serif;max-width:38rem;margin:3rem auto;padding:0 1.2rem;background:#fff;color:#1d1d1b}h1{font-size:1.9rem;line-height:1.2}h2{font-size:1.2rem;margin:0}ol{padding-left:1.6rem}li{margin:2.2rem 0}li::marker{font-weight:700;font-size:1.2rem}p{margin:.5rem 0}a.go{display:inline-block;margin:.5rem 0;padding:.7rem 1.3rem;border-radius:10px;background:#1d1d1b;color:#fff;text-decoration:none;font-weight:600}a:focus-visible{outline:3px solid #2f7f86;outline-offset:3px}#on{font-weight:600}@media(prefers-color-scheme:dark){body{background:#1b1b1a;color:#eee}a.go{background:#eee;color:#1b1b1a}a{color:#8fc7cc}}</style>
<h1>Join ${who} in Claude Relay</h1><p>Relay lets you use Claude together. You don't need Claude or a Claude account. The first time takes about 5 minutes.</p><ol>
${step("Install Tailscale", `<p><strong>Why:</strong> your PC and ${who}'s PC can't normally reach each other, because home internet blocks strangers. Tailscale makes a private, encrypted link between just the two of you. It's free for personal use.</p><p><a class="go" href="${TAILSCALE}">Download Tailscale</a></p><p>Open the file you downloaded, click Install, then sign in with any account it offers, such as Google. Leave Tailscale running. It sits near the clock.</p><p>Not on Windows? <a href="https://tailscale.com/download">Get it for your device</a>.</p>`)}
${share ? step(`Accept ${who}'s PC`, `<p><strong>Why:</strong> Tailscale hides everyone's PCs until they're shared. This lets you see ${who}'s PC. You only do it once.</p><p><a class="go" href="${esc(share)}" target="_blank" rel="noreferrer">Accept the PC</a></p><p>Sign in with the same account you just used, then accept.</p>`) : ""}
${step("Open Relay", `<p id="on" role="status">Checking the connection</p><p><a class="go" href="${esc(link)}">Join ${who}</a></p><p>Type your name and click Join. You'll see a number. Tell it to ${who}, so they know it's really you, and they'll let you in.</p><p>This works once, for one hour. If it runs out, ask ${who} for a new invite.</p>`)}
</ol><h2>It isn't working</h2><ul style="padding-left:1.2rem"><li style="margin:.5rem 0">Check that Tailscale says Connected. Click its icon near the clock.</li><li style="margin:.5rem 0">Ask ${who} to check that Relay is open and sharing, and that their PC is awake.</li>${share ? "" : `<li style="margin:.5rem 0">If you use different Tailscale accounts, ask ${who} to share their PC with you in Tailscale.</li>`}</ul>
<script>var o=document.getElementById("on");function c(){var i=new Image();i.onload=function(){o.textContent="Connected. You're ready to join."};i.onerror=function(){o.textContent="Not connected yet. Finish the steps above. This updates by itself.";setTimeout(c,4000)};i.src=${JSON.stringify(new URL(link).origin + "/icon.svg?")}+Date.now()}c()</script></html>`;
}
