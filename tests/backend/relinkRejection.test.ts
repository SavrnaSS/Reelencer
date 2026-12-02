import assert from "node:assert/strict";
import test from "node:test";
import { reasonsFor, rejectReason, rejectionMessage, RELINK_REJECT_REASONS } from "../../lib/relinkRejection";
import { readRejectedAccounts, rejectedHandle, rejectedHandleMessage } from "../../lib/accountSetup";
import { countApplicationQueueFilters, isReplacementReview, queueStatus } from "../../lib/adminApplicationQueue";

const removal = { removalId: "r1", handle: "old.handle", platform: "Instagram", reason: "off_brief", removedAt: "2026-12-01T10:00:00.000Z", blockRelink: false, primary: true };

test("each outcome offers its own reasons, and Other is always there", () => {
  const account = reasonsFor("account").map((r) => r.id);
  const gig = reasonsFor("gig").map((r) => r.id);
  assert.ok(account.includes("not_dedicated") && !account.includes("repeat_violations"));
  assert.ok(gig.includes("repeat_violations") && !gig.includes("ownership"));
  assert.equal(account.at(-1), "other");
  assert.equal(gig.at(-1), "other");
  assert.equal(new Set(RELINK_REJECT_REASONS.map((r) => r.id)).size, RELINK_REJECT_REASONS.length);
});

test("the creator reads the preset line and the note; Other alone says nothing", () => {
  assert.match(rejectionMessage("same_account"), /same account/);
  assert.equal(rejectionMessage("same_account", " Use a new one. "), `${rejectReason("same_account").creator} Use a new one.`);
  assert.equal(rejectionMessage("other"), "");
  assert.equal(rejectionMessage("other", "Bio doesn't match the brief."), "Bio doesn't match the brief.");
  assert.equal(rejectReason("unknown").id, "other");
});

test("a turned-down handle is refused for the gig on the same platform only", () => {
  const raw = [{ handle: "@Fresh.Reacts", platform: "Instagram", reason: "same_account", message: "x", rejectedAt: "2026-12-02T10:00:00.000Z" }, { handle: "", rejectedAt: "bad" }];
  assert.equal(readRejectedAccounts(raw).length, 1);
  assert.equal(rejectedHandle(raw, "fresh.reacts", "Instagram")?.handle, "Fresh.Reacts");
  assert.equal(rejectedHandle(raw, "@FRESH.REACTS", "Instagram")?.handle, "Fresh.Reacts");
  assert.equal(rejectedHandle(raw, "fresh.reacts", "YouTube"), null);
  assert.equal(rejectedHandle(raw, "other", "Instagram"), null);
  assert.match(rejectedHandleMessage("@fresh"), /^@fresh was turned down/);
});

test("a replacement under review is queued as a fresh, pending application", () => {
  const replacing = { status: "Accepted", proposal: { removedAccounts: [removal], accountSetup: { handle: "new.one", status: "Submitted" } } };
  const waiting = { status: "Accepted", proposal: { removedAccounts: [removal] } };
  const relinked = { status: "Accepted", proposal: { removedAccounts: [removal], accountSetup: { handle: "new.one", status: "Verified" } } };
  const approved = { status: "Accepted", proposal: {} };
  assert.equal(isReplacementReview(replacing), true);
  assert.equal(isReplacementReview(waiting), true);
  assert.equal(isReplacementReview(relinked), false);
  assert.equal(queueStatus(replacing), "Pending");
  assert.equal(queueStatus(relinked), "Accepted");
  assert.equal(queueStatus({ status: "Applied" }), "Pending");
  const counts = countApplicationQueueFilters([replacing, waiting, relinked, approved]);
  assert.equal(counts.Pending, 2);
  assert.equal(counts.Accepted, 2);
  assert.equal(counts["Account sent"], 2);
});
