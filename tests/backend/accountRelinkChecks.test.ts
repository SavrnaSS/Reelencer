import test from "node:test";
import assert from "node:assert/strict";
import { relinkChecks, relinkRisk, similarRemovedHandle } from "@/lib/accountRelinkChecks";

const fresh = { handle: "reelencer.reacts", ownership: "found" as const, isPrivate: false, posts: 3, followers: 40, removedHandles: ["astuuanimates"], linkedElsewhere: false, blocked: false };
const status = (input: Parameters<typeof relinkChecks>[0], id: string) => relinkChecks(input).find((c) => c.id === id)?.status;

test("a fresh, public, owned, different account is ready", () => {
  assert.equal(relinkRisk(relinkChecks(fresh)), "low");
});

test("variants of the removed handle are caught; genuinely different ones aren't", () => {
  for (const variant of ["astuuanimates2", "astuu.animates", "astuu_animates_official", "astuanimates", "the.astuuanimates"]) {
    assert.equal(similarRemovedHandle(variant, ["astuuanimates"]), "astuuanimates", variant);
  }
  for (const different of ["reelencer.reacts", "animefan", "astro.daily"]) assert.equal(similarRemovedHandle(different, ["astuuanimates"]), null, different);
  assert.equal(status({ ...fresh, handle: "astuu.animates" }, "distinct"), "warn");
  assert.equal(relinkRisk(relinkChecks({ ...fresh, handle: "astuu.animates" })), "medium");
});

test("hard failures block approval: blocked, linked elsewhere, private, code missing", () => {
  assert.equal(status({ ...fresh, blocked: true }, "distinct"), "fail");
  assert.equal(status({ ...fresh, linkedElsewhere: true }, "unused"), "fail");
  assert.equal(status({ ...fresh, isPrivate: true }, "public"), "fail");
  assert.equal(status({ ...fresh, ownership: "missing" }, "ownership"), "fail");
  assert.equal(relinkRisk(relinkChecks({ ...fresh, linkedElsewhere: true })), "high");
});

test("older accounts and repeat removals are flagged for a closer look; unread data is pending", () => {
  assert.equal(status({ ...fresh, posts: 240 }, "dedicated"), "warn");
  assert.equal(status({ ...fresh, removedHandles: ["one.acc", "two.acc"] }, "history"), "warn");
  assert.equal(relinkRisk(relinkChecks({ ...fresh, ownership: "unreadable", isPrivate: undefined, posts: undefined })), "unknown");
});
