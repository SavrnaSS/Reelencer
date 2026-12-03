import test from "node:test";
import assert from "node:assert/strict";
import {
  CLIENT_TASK_REJECT_REASONS, clientEmailProblem, clientTaskRejectionMessage, clientTaskRisk, clientTaskSignals, isClientTaskGig,
  normalizeClientEmail, parseClientEmails, parseTaskRate, summarizeClientTasks,
} from "../../lib/clientTasks";

test("only Project gigs paid per task take client submissions", () => {
  assert.equal(isClientTaskGig({ gigType: "Project", payoutType: "Per task" }), true);
  assert.equal(isClientTaskGig({ gig_type: " project ", payout_type: "per task" }), true);
  assert.equal(isClientTaskGig({ gigType: "Project", payoutType: "Monthly" }), false);
  assert.equal(isClientTaskGig({ gigType: "Content Posting", payoutType: "Per task" }), false);
  assert.equal(isClientTaskGig(null), false);
});

test("emails are normalized and checked before they reach the server", () => {
  assert.equal(normalizeClientEmail("  <Riya.Store@Shop.IN> "), "riya.store@shop.in");
  assert.equal(normalizeClientEmail("mailto:A@b.co"), "a@b.co");
  assert.equal(clientEmailProblem(""), "Enter the client's email.");
  assert.match(clientEmailProblem("not-an-email") ?? "", /valid email/);
  assert.match(clientEmailProblem("x@mailinator.com") ?? "", /Temporary/);
  assert.match(clientEmailProblem("x@eu.mailinator.com") ?? "", /Temporary/);
  assert.match(clientEmailProblem("me@gmail.com", "ME@gmail.com") ?? "", /your own email/);
  assert.equal(clientEmailProblem("owner@riyastore.in", "me@gmail.com"), null);
});

test("a pasted list yields unique valid emails and keeps what isn't one", () => {
  const { emails, invalid } = parseClientEmails("a@shop.in, B@Shop.in;\nnot-one\n\ta@shop.in  c@store.com");
  assert.deepEqual(emails, ["a@shop.in", "b@shop.in", "c@store.com"]);
  assert.deepEqual(invalid, ["not-one"]);
});

test("rates and summaries follow the gig payout", () => {
  assert.equal(parseTaskRate("₹150"), 150);
  assert.equal(parseTaskRate("INR 1,200.50"), 1200.5);
  assert.equal(parseTaskRate("Negotiable"), null);
  assert.equal(parseTaskRate("₹0"), null);
  const summary = summarizeClientTasks([{ status: "Approved", rewardINR: 150 }, { status: "Approved" }, { status: "Pending" }, { status: "Rejected" }], 150);
  assert.deepEqual(summary, { total: 4, pending: 1, approved: 2, rejected: 1, earnedINR: 300, pendingINR: 150 });
});

test("rejection copy: preset line plus note; Other needs the note", () => {
  assert.equal(new Set(CLIENT_TASK_REJECT_REASONS.map((r) => r.id)).size, CLIENT_TASK_REJECT_REASONS.length);
  assert.match(clientTaskRejectionMessage("self_referral"), /Self-referrals/);
  assert.equal(clientTaskRejectionMessage("other", " Wrong country. "), "Wrong country.");
  assert.equal(clientTaskRejectionMessage("unknown"), "");
});

test("signals flag throwaway inboxes, self-referrals, look-alikes, bursts and history", () => {
  const at = "2026-12-03T10:00:00.000Z";
  const task = (id: string, clientEmail: string, extra: Record<string, unknown> = {}) => ({ id, clientEmail, submittedAt: at, status: "Pending" as const, ...extra });
  const ids = (signals: { id: string }[]) => signals.map((s) => s.id).sort();

  const clean = clientTaskSignals({ ...task("1", "owner@riyastore.in"), proofUrl: "https://x.test/p.png" }, { creatorEmail: "sumit@gmail.com", creatorTasks: [task("1", "owner@riyastore.in")] });
  assert.deepEqual(ids(clean), ["clear"]);
  assert.equal(clientTaskRisk(clean), "low");

  const fake = clientTaskSignals(task("2", "x@yopmail.com"), { creatorEmail: "sumit@gmail.com", creatorTasks: [] });
  assert.ok(ids(fake).includes("disposable"));
  assert.equal(clientTaskRisk(fake), "high");

  const self = clientTaskSignals(task("3", "sumit.k99@gmail.com"), { creatorEmail: "sumitk@gmail.com", creatorTasks: [], isReelencerAccount: true });
  assert.ok(ids(self).includes("self") && ids(self).includes("reelencer"));

  const siblings = ["shop1@biz.in", "shop2@biz.in", "shop3@biz.in", "shop4@biz.in"].map((e, i) => task(String(i + 10), e));
  const patterned = clientTaskSignals({ ...task("10", "shop1@biz.in"), proofUrl: "https://x" }, { creatorTasks: siblings });
  assert.ok(ids(patterned).includes("pattern") && ids(patterned).includes("domain"));
  assert.equal(clientTaskRisk(patterned), "medium");

  // Many clients on Gmail is normal: no domain signal.
  const gmail = ["a@gmail.com", "b@gmail.com", "c@gmail.com", "d@gmail.com"].map((e, i) => task(String(i + 20), e));
  assert.ok(!ids(clientTaskSignals(task("20", "a@gmail.com"), { creatorTasks: gmail })).includes("domain"));

  const burst = Array.from({ length: 9 }, (_, i) => task(String(i + 30), `c${i}x@site${i}.com`));
  assert.ok(ids(clientTaskSignals(task("30", "c0x@site0.com"), { creatorTasks: burst })).includes("burst"));

  const history = [...Array.from({ length: 3 }, (_, i) => task(`r${i}`, `r${i}@a${i}.com`, { status: "Rejected" })), ...Array.from({ length: 2 }, (_, i) => task(`p${i}`, `p${i}@b${i}.com`, { status: "Approved" }))];
  assert.ok(ids(clientTaskSignals(task("new", "new@c.com"), { creatorTasks: history })).includes("history"));
});

test("common domain typos get a suggestion; real business domains don't", async () => {
  const { suggestEmailFix } = await import("../../lib/clientTasks");
  assert.equal(suggestEmailFix("riya@gmial.com"), "riya@gmail.com");
  assert.equal(suggestEmailFix("riya@gmail.con"), "riya@gmail.com");
  assert.equal(suggestEmailFix("riya@gmai.com"), "riya@gmail.com");
  assert.equal(suggestEmailFix("riya@hotmial.com"), "riya@hotmail.com");
  assert.equal(suggestEmailFix("riya@yaho.com"), "riya@yahoo.com");
  assert.equal(suggestEmailFix("riya@gmail.com"), null);
  assert.equal(suggestEmailFix("owner@riyastore.in"), null);
  assert.equal(suggestEmailFix("sales@mail.com"), null);
  assert.equal(suggestEmailFix("hi@live.in"), null);
});
