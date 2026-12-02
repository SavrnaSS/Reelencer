import test from "node:test";
import assert from "node:assert/strict";
import { blockedRemovedHandle, latestPrimaryRemoval, needsRelink, readRemovedAccounts } from "@/lib/accountSetup";

const removal = (over: Record<string, unknown> = {}) => ({
  removalId: "r1", handle: "astuuanimates", platform: "Instagram", reason: "off_brief", removedAt: "2026-12-02T10:00:00Z", blockRelink: true, primary: true, ...over,
});

test("an approved application reopens its setup after the gig's own account is removed", () => {
  assert.equal(needsRelink({ status: "Accepted", proposal: { removedAccounts: [removal()] } }), true);
  // Once the fresh account is verified, or for an extra account, or before approval, nothing reopens.
  assert.equal(needsRelink({ status: "Accepted", proposal: { removedAccounts: [removal()], accountSetup: { status: "Verified" } } }), false);
  assert.equal(needsRelink({ status: "Accepted", proposal: { removedAccounts: [removal({ primary: false })] } }), false);
  assert.equal(needsRelink({ status: "Pending", proposal: { removedAccounts: [removal()] } }), false);
  assert.equal(needsRelink({ status: "Accepted", proposal: {} }), false);
});

test("a removed, blocked handle can't be reused; an unblocked one can", () => {
  const records = [removal(), removal({ removalId: "r2", handle: "other.one", blockRelink: false })];
  assert.equal(blockedRemovedHandle(records, "@AstuuAnimates", "Instagram")?.removalId, "r1");
  assert.equal(blockedRemovedHandle(records, "other.one", "Instagram"), null);
  assert.equal(blockedRemovedHandle(records, "astuuanimates", "YouTube"), null, "same name on another platform is a different account");
  assert.equal(blockedRemovedHandle(records, "fresh.account", "Instagram"), null);
});

test("removal records are read defensively and the latest gig account is the one explained", () => {
  const records = readRemovedAccounts([removal(), { handle: "" }, null, "x", removal({ removalId: "r3", handle: "@second", primary: true, removedAt: "2026-12-05T10:00:00Z" })]);
  assert.deepEqual(records.map((r) => r.removalId), ["r1", "r3"]);
  assert.equal(records[1].handle, "second");
  assert.equal(latestPrimaryRemoval(records)?.removalId, "r3");
  assert.deepEqual(readRemovedAccounts(undefined), []);
});
