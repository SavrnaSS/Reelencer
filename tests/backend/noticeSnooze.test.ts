import test from "node:test";
import assert from "node:assert/strict";
import { applyPendingNoticeOps, clampDismissedAt, isNoticeId, noticeSnoozeRemaining, restoreNotice, sanitizeNoticeSnoozes, sanitizePendingNoticeOps, snoozeNotice } from "../../lib/noticeSnooze";

const DAY = 24 * 60 * 60 * 1000;
const start = Date.parse("2026-12-02T08:00:00.000Z");

test("closing the views notice hides it for exactly 7 days, then it shows again", () => {
  const state = snoozeNotice({}, "views-verification", start);
  assert.equal(noticeSnoozeRemaining(state, "views-verification", start), 7 * DAY);
  assert.equal(noticeSnoozeRemaining(state, "views-verification", start + 7 * DAY - 1), 1);
  assert.equal(noticeSnoozeRemaining(state, "views-verification", start + 7 * DAY), 0);
});

test("each close starts a fresh week and counts the repeat", () => {
  const first = snoozeNotice({}, "views-verification", start);
  const second = snoozeNotice(first, "views-verification", start + 8 * DAY);
  assert.equal(second["views-verification"]?.count, 2);
  assert.equal(noticeSnoozeRemaining(second, "views-verification", start + 8 * DAY), 7 * DAY);
});

test("undo shows the notice again immediately", () => {
  const state = restoreNotice(snoozeNotice({}, "views-verification", start), "views-verification");
  assert.equal(noticeSnoozeRemaining(state, "views-verification", start), 0);
});

test("stored values are sanitised: unknown notices, bad dates and over-long snoozes are dropped", () => {
  const cleaned = sanitizeNoticeSnoozes({
    "views-verification": { dismissedAt: "2026-12-02T08:00:00.000Z", until: "2027-06-01T00:00:00.000Z", count: 1 },
    "made-up": { dismissedAt: "2026-12-02T08:00:00.000Z", until: "2026-12-09T08:00:00.000Z" },
  });
  assert.deepEqual(cleaned, {});
  assert.deepEqual(sanitizeNoticeSnoozes(["x"]), {});
  assert.deepEqual(sanitizeNoticeSnoozes({ "views-verification": { dismissedAt: "nope", until: "nope" } }), {});
  assert.equal(isNoticeId("__proto__"), false);
  assert.equal(isNoticeId("views-verification"), true);
});

test("a valid stored snooze survives sanitising with a bounded count", () => {
  const cleaned = sanitizeNoticeSnoozes({
    "views-verification": { dismissedAt: "2026-12-02T08:00:00.000Z", until: "2026-12-09T08:00:00.000Z", count: -4 },
  });
  assert.deepEqual(cleaned, { "views-verification": { dismissedAt: "2026-12-02T08:00:00.000Z", until: "2026-12-09T08:00:00.000Z", count: 1 } });
});

const iso = (ms: number) => new Date(ms).toISOString();

test("a client-sent close time is honoured but can never push the snooze past one week from now", () => {
  const now = start + 3 * DAY;
  assert.equal(clampDismissedAt("views-verification", iso(start), now), start);
  assert.equal(clampDismissedAt("views-verification", iso(now + 30 * DAY), now), now, "future time is clamped to now");
  assert.equal(clampDismissedAt("views-verification", iso(now - 90 * DAY), now), now - 7 * DAY, "ancient time is clamped to one window ago");
  assert.equal(clampDismissedAt("views-verification", "garbage", now), now);
});

test("retrying the same close does not count it twice", () => {
  const once = snoozeNotice({}, "views-verification", start);
  assert.equal(snoozeNotice(once, "views-verification", start)["views-verification"]?.count, 1);
});

test("an offline close is replayed over the account copy and stays queued until saved", () => {
  const pending = { "views-verification": { action: "dismiss" as const, at: iso(start) } };
  const { notices, pending: live } = applyPendingNoticeOps({}, pending, start + DAY);
  assert.equal(noticeSnoozeRemaining(notices, "views-verification", start + DAY), 6 * DAY);
  assert.deepEqual(live, pending);
});

test("a queued close that the account already saved is cleared", () => {
  const saved = snoozeNotice({}, "views-verification", start);
  const { pending } = applyPendingNoticeOps(saved, { "views-verification": { action: "dismiss", at: iso(start) } }, start + 1);
  assert.deepEqual(pending, {});
});

test("an offline close older than a week is dropped instead of hiding the notice for a fresh week", () => {
  const { notices, pending } = applyPendingNoticeOps({}, { "views-verification": { action: "dismiss", at: iso(start) } }, start + 8 * DAY);
  assert.deepEqual(notices, {});
  assert.deepEqual(pending, {});
});

test("a queued undo cannot override a newer close made on another device", () => {
  const newer = snoozeNotice({}, "views-verification", start + 2 * DAY);
  const { notices, pending } = applyPendingNoticeOps(newer, { "views-verification": { action: "restore", at: iso(start + DAY) } }, start + 2 * DAY);
  assert.equal(noticeSnoozeRemaining(notices, "views-verification", start + 2 * DAY), 7 * DAY);
  assert.deepEqual(pending, {});
});

test("a queued undo made after the saved close shows the notice again", () => {
  const saved = snoozeNotice({}, "views-verification", start);
  const { notices } = applyPendingNoticeOps(saved, { "views-verification": { action: "restore", at: iso(start + 5_000) } }, start + 6_000);
  assert.equal(noticeSnoozeRemaining(notices, "views-verification", start + 6_000), 0);
});

test("queued ops from storage are sanitised", () => {
  assert.deepEqual(sanitizePendingNoticeOps({ "views-verification": { action: "explode", at: iso(start) }, other: { action: "dismiss", at: iso(start) } }), {});
  assert.deepEqual(sanitizePendingNoticeOps("x"), {});
});
