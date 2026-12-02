import test from "node:test";
import assert from "node:assert/strict";
import {
  AutoInviteInputError,
  decideDelivery,
  formatDelay,
  normalizeWhatsAppLink,
  parseAutoInviteInput,
  retryDelayMs,
} from "../../lib/whatsappAutoInvite";

const GROUP = "https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv";

test("real WhatsApp group links are accepted and normalised to https", () => {
  assert.equal(normalizeWhatsAppLink(GROUP), GROUP);
  assert.equal(normalizeWhatsAppLink(` ${GROUP}/ `), GROUP);
  assert.equal(normalizeWhatsAppLink("chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv"), GROUP);
  assert.equal(normalizeWhatsAppLink("http://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv"), GROUP);
  assert.equal(normalizeWhatsAppLink(`${GROUP}?mode=ems_copy_t`), `${GROUP}?mode=ems_copy_t`);
  assert.equal(normalizeWhatsAppLink(`${GROUP}#frag`), GROUP);
  assert.equal(normalizeWhatsAppLink("https://wa.me/919876543210"), "https://wa.me/919876543210");
  assert.equal(normalizeWhatsAppLink("https://whatsapp.com/channel/0029VaAbCdEfGhIj"), "https://whatsapp.com/channel/0029VaAbCdEfGhIj");
});

test("look-alike, malformed or non-WhatsApp links are rejected", () => {
  for (const bad of [
    "",
    "not a link",
    "https://chat.whatsapp.com.evil.com/AbCdEfGhIjKlMnOpQrStUv",
    "https://evil.com/chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv",
    "https://user:pw@chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv",
    "https://chat.whatsapp.com:8443/AbCdEfGhIjKlMnOpQrStUv",
    "https://chat.whatsapp.com/",
    "https://chat.whatsapp.com/short",
    "javascript:alert(1)",
    "ftp://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv",
    `https://chat.whatsapp.com/${"a".repeat(600)}`,
    42,
  ]) {
    assert.equal(normalizeWhatsAppLink(bad), null, String(bad));
  }
});

test("admin input defaults to a 50 second delay and validates every field", () => {
  assert.deepEqual(parseAutoInviteInput({ whatsappLink: GROUP }), { whatsappLink: GROUP, enabled: true, delaySeconds: 50, note: "" });
  assert.equal(parseAutoInviteInput({ whatsappLink: GROUP, delaySeconds: "300", enabled: false }).delaySeconds, 300);
  assert.equal(parseAutoInviteInput({ whatsappLink: GROUP, enabled: false }).enabled, false);
  assert.throws(() => parseAutoInviteInput({ whatsappLink: "https://example.com" }), AutoInviteInputError);
  assert.throws(() => parseAutoInviteInput({ whatsappLink: GROUP, delaySeconds: -1 }), AutoInviteInputError);
  assert.throws(() => parseAutoInviteInput({ whatsappLink: GROUP, delaySeconds: 90_000 }), AutoInviteInputError);
  assert.throws(() => parseAutoInviteInput({ whatsappLink: GROUP, note: "x".repeat(1001) }), AutoInviteInputError);
});

test("a due invite is sent with the gig's current link", () => {
  assert.deepEqual(decideDelivery({ status: "Pending" }, { enabled: true, whatsappLink: GROUP }), { send: true, link: GROUP });
  assert.deepEqual(decideDelivery({ status: "Accepted", whatsappLink: "" }, { enabled: true, whatsappLink: GROUP }), { send: true, link: GROUP });
});

test("a due invite is skipped when things changed before it went out", () => {
  const on = { enabled: true, whatsappLink: GROUP };
  assert.deepEqual(decideDelivery(null, on), { send: false, reason: "application_removed" });
  assert.deepEqual(decideDelivery({ status: "Rejected" }, on), { send: false, reason: "application_closed" });
  assert.deepEqual(decideDelivery({ status: "Withdrawn" }, on), { send: false, reason: "application_closed" });
  assert.deepEqual(decideDelivery({ status: "Pending", whatsappLink: "https://chat.whatsapp.com/Manual1234567890" }, on), { send: false, reason: "already_invited" });
  assert.deepEqual(decideDelivery({ status: "Pending" }, { enabled: false, whatsappLink: GROUP }), { send: false, reason: "auto_invite_off" });
  assert.deepEqual(decideDelivery({ status: "Pending" }, null), { send: false, reason: "auto_invite_off" });
  assert.deepEqual(decideDelivery({ status: "Pending" }, { enabled: true, whatsappLink: "https://evil.com" }), { send: false, reason: "auto_invite_off" });
});

test("failed sends back off exponentially and stay bounded", () => {
  assert.equal(retryDelayMs(1), 30_000);
  assert.equal(retryDelayMs(2), 60_000);
  assert.equal(retryDelayMs(4), 240_000);
  assert.equal(retryDelayMs(99), 30_000 * 64);
});

test("delays read naturally", () => {
  assert.equal(formatDelay(0), "instantly");
  assert.equal(formatDelay(50), "50 sec");
  assert.equal(formatDelay(300), "5 min");
  assert.equal(formatDelay(3600), "1 hr");
  assert.equal(formatDelay(5400), "1.5 hr");
});
