import test from "node:test"; import assert from "node:assert/strict";
import { invitePage, inviteText, shareLink } from "../../apps/desktop/src/invitePage.ts";
const link = "http://100.64.0.1:47820/#0123456789abcdef0123";
test("only Tailscale's own share links are passed on", () => {
  assert.equal(shareLink("here: https://login.tailscale.com/admin/invite/abc123 ok"), "https://login.tailscale.com/admin/invite/abc123");
  for (const bad of ["https://login.tailscale.com.evil.test/x", "http://login.tailscale.com/x", "javascript:alert(1)", "https://evil.test/?https"]) assert.equal(shareLink(bad), "");
});
test("the invite page explains each step and can't be broken by a name", () => {
  const p = invitePage("<script>x</script>", link, "https://login.tailscale.com/admin/invite/abc");
  assert.ok(!p.includes("<script>x")); for (const w of ["https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe", link, "/admin/invite/abc", "Why:"]) assert.ok(p.includes(w), w);
});
test("the message still holds an invite the app can find", () => assert.match(inviteText(link, ""), /100\.64\.0\.1:47820\/#0123456789abcdef0123/));
