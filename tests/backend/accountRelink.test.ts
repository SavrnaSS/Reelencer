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

test("removals made before applications recorded them are repaired once, clearing only the removed gig account", async () => {
  const { planRemovalRecords } = await import("@/lib/accountSetup");
  const row = { id: "rm-1", handle: "AiMoneyGina", platform: "Instagram", reason: "off_brief", block_relink: true, removed_at: "2026-12-02T10:00:00Z" };
  const verified = { handle: "aimoneygina", submittedAt: "2026-10-08T09:00:00Z" };
  const plan = planRemovalRecords({ accountSetup: verified }, [row]);
  assert.equal(plan?.clearSetup, true);
  assert.equal(plan?.added[0].primary, true);
  // Already recorded: nothing to do.
  assert.equal(planRemovalRecords({ removedAccounts: plan?.added }, [row]), null);
  // An extra account was removed: recorded for the creator, the gig's own setup stays.
  const extra = planRemovalRecords({ accountSetup: { handle: "main.account", submittedAt: verified.submittedAt } }, [row]);
  assert.deepEqual([extra?.clearSetup, extra?.added[0].primary], [false, false]);
  // The same handle sent again after the removal (unblocked) is a new link and stays.
  const again = planRemovalRecords({ accountSetup: { handle: "aimoneygina", submittedAt: "2026-12-03T09:00:00Z" } }, [row]);
  assert.equal(again?.clearSetup, false);
});

test("the gig's account removed again after being linked back is still the gig's account, in order", () => {
  // Stored out of order, the later removal of the same handle recorded as an extra account (older repair).
  const records = readRemovedAccounts([
    removal({ removalId: "late", removedAt: "2026-12-02T10:00:00Z", primary: false }),
    removal({ removalId: "early", removedAt: "2026-11-30T10:00:00Z", primary: true }),
    removal({ removalId: "extra", handle: "side.account", removedAt: "2026-12-01T10:00:00Z", primary: false }),
  ]);
  assert.deepEqual(records.map((r) => [r.removalId, r.primary]), [["early", true], ["extra", false], ["late", true]]);
  assert.equal(latestPrimaryRemoval(records)?.removalId, "late");
});

test("repairing two removals of the same gig account marks both as the gig's account", async () => {
  const { planRemovalRecords } = await import("@/lib/accountSetup");
  const base = { handle: "aimoneygina", platform: "Instagram", reason: "off_brief", block_relink: false };
  const plan = planRemovalRecords({ accountSetup: { handle: "aimoneygina", submittedAt: "2026-10-08T09:00:00Z" } }, [
    { ...base, id: "b", removed_at: "2026-12-02T10:00:00Z" },
    { ...base, id: "a", removed_at: "2026-11-30T10:00:00Z" },
  ]);
  assert.deepEqual(plan?.added.map((r) => [r.removalId, r.primary]), [["a", true], ["b", true]]);
  assert.equal(plan?.clearSetup, true);
});

test("blocks follow the live state: an unblock lifts one, a block on any removal of the handle applies", async () => {
  const { handleBlocked, removalBlockKey, syncRemovalBlocks } = await import("@/lib/accountSetup");
  const records = readRemovedAccounts([removal({ removalId: "a", blockRelink: false }), removal({ removalId: "b", blockRelink: true, removedAt: "2026-12-03T10:00:00Z" })]);
  assert.equal(handleBlocked(records, "@AstuuAnimates"), true, "blocked on any removal of the handle");
  const blocked = syncRemovalBlocks(records, new Set([removalBlockKey("Instagram", "astuuanimates")]));
  assert.deepEqual([blocked.changed, blocked.records.every((r) => r.blockRelink)], [true, true]);
  const unblocked = syncRemovalBlocks(blocked.records, new Set());
  assert.deepEqual([unblocked.changed, unblocked.records.some((r) => r.blockRelink)], [true, false]);
  assert.equal(syncRemovalBlocks(unblocked.records, new Set()).changed, false);
});
