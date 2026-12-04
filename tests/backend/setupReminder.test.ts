import test from "node:test";
import assert from "node:assert/strict";
import { buildSetupReminderEmail, readSetupReminders, setupReminderState, sinceApplied } from "../../lib/setupReminder";

const now = Date.parse("2026-12-04T10:00:00Z");
const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();
const base = { status: "Pending", gigType: "Content Posting" };

test("only creators still missing an account can be reminded, once a day, three times in all", () => {
  assert.deepEqual(setupReminderState(base, now), { eligible: true, stage: 1, kind: "link" });
  assert.equal(setupReminderState({ ...base, gigType: "Project" }, now).eligible, false);
  assert.equal(setupReminderState({ ...base, status: "Accepted" }, now).eligible, false);
  assert.equal(setupReminderState({ ...base, setupStatus: "Submitted" }, now).eligible, false);
  assert.deepEqual(setupReminderState({ ...base, setupStatus: "ChangesRequested" }, now), { eligible: true, stage: 1, kind: "changes" });
  const cooling = setupReminderState({ ...base, reminders: { count: 1, lastAt: hoursAgo(5) } }, now);
  assert.equal(cooling.eligible, false);
  assert.match(cooling.eligible ? "" : cooling.reason, /19h/);
  assert.deepEqual(setupReminderState({ ...base, reminders: { count: 1, lastAt: hoursAgo(25) } }, now), { eligible: true, stage: 2, kind: "link" });
  assert.equal(setupReminderState({ ...base, reminders: { count: 3, lastAt: hoursAgo(100) } }, now).eligible, false);
  assert.deepEqual(readSetupReminders({ count: "x", lastAt: "nope" }), { count: 0, lastAt: null });
});

test("the email is written for the person, the gig and the reminder it is", () => {
  const gig = { title: "Record an indoor Reaction Video using Replotre", company: "Replotre", platform: "Instagram", payout: "₹49", payoutType: "Per 1k Views", requirements: ["Meta::account_setup=" + encodeURIComponent("Create a brand-new Instagram account only for this gig.\nKeep the account public.")] };
  const first = buildSetupReminderEmail({ firstName: "Krishna", gig, code: "RL-ABC123", appliedAt: hoursAgo(3), stage: 1, kind: "link", now });
  assert.equal(first.title, "Krishna, your Replotre spot is waiting");
  assert.match(first.intro, /3 hours ago/);
  assert.equal(first.code?.value, "RL-ABC123");
  assert.ok(first.sections.some((s) => s.label === "From Replotre's brief" && s.value.includes("brand-new Instagram account")));
  assert.ok(first.highlights.some((h) => h.label === "You'd earn" && h.value.includes("₹49")));

  const second = buildSetupReminderEmail({ gig, code: "RL-ABC123", appliedAt: hoursAgo(30), stage: 2, kind: "link", now });
  assert.match(second.subject, /Still interested/);
  assert.equal(second.tone, "neutral");
  const last = buildSetupReminderEmail({ gig, code: "RL-ABC123", appliedAt: hoursAgo(80), stage: 3, kind: "link", now });
  assert.match(last.subject, /^Last reminder/);
  assert.equal(last.tone, "warning");
  assert.ok(last.sections.some((s) => /last one/.test(s.value)));

  const changes = buildSetupReminderEmail({ firstName: "Krishna", gig, code: "RL-ABC123", appliedAt: hoursAgo(10), stage: 1, kind: "changes", handle: "edits.krishna", changeNote: "Make the profile public.", now });
  assert.equal(changes.title, "Krishna, one small change to @edits.krishna");
  assert.equal(changes.steps[0].body, "Make the profile public.");
});

test("time since applying reads naturally", () => {
  assert.equal(sinceApplied(hoursAgo(0.2), now), "less than an hour");
  assert.equal(sinceApplied(hoursAgo(1), now), "1 hour");
  assert.equal(sinceApplied(hoursAgo(26), now), "a day");
  assert.equal(sinceApplied(hoursAgo(24 * 5), now), "5 days");
  assert.equal(sinceApplied(hoursAgo(24 * 21), now), "3 weeks");
});
