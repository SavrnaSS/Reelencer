import test from 'node:test';
import assert from 'node:assert/strict';
import { adjustedViewAmount, viewReviewEvidence, type ViewClaimItem, type ViewObservation } from '../../lib/viewPayoutReview';
const now = Date.parse('2026-10-08T08:00:00Z');
const item: ViewClaimItem = { id: 'item', post_id: 'post', url: 'https://www.instagram.com/reel/ABC/', from_views: 0, to_views: 1500, amount_inr: 73.5, source: 'profile', captured_at: new Date(now).toISOString() };
const point = (i: number, views: number, likes: number | null = 20, comments: number | null = 10): ViewObservation => ({ captured_at: new Date(now - (5 - i) * 3_600_000).toISOString(), views, likes, comments, source: 'profile' });
test('deduction previews match frozen cumulative rounding and reject invalid counts', () => {
  assert.equal(adjustedViewAmount(item,49,500),49);
  assert.equal(adjustedViewAmount(item,49,1500),0);
  assert.equal(adjustedViewAmount({...item,from_views: 1012,to_views:1066},49,10),2.15);
  assert.equal(adjustedViewAmount({...item,from_views:1,to_views:2},49,0),0.05);
  for(const invalid of [-1,0.5,1501,NaN,Infinity]) assert.throws(()=>adjustedViewAmount(item,49,invalid));
});
test('growth and engagement signals are descriptive and missing data is never labelled organic', () => {
  const history=[100,200,300,400,500,10500].map((views,i)=>point(i,views,0,0));
  const review=viewReviewEvidence(item,{views:10500,status:'approved'},history,now);
  assert.ok(review.flags.some(flag=>flag.includes('median pace')));
  assert.ok(review.flags.some(flag=>flag.includes('organic traffic')));
  assert.equal(review.interactionRate,0);
  assert.equal('organic' in review,false);
  const empty=viewReviewEvidence(item,undefined,[],now);
  assert.equal(empty.interactionRate,undefined);
  assert.ok(empty.flags.some(flag=>flag.includes('Limited measurement history')));
  assert.ok(empty.flags.some(flag=>flag.includes('Current view count is unavailable')));
  assert.equal(viewReviewEvidence(item,{views:2000,status:'approved'},[point(0,2000,null,3)],now).interactionRate,undefined);
});
test('review flags account for stale evidence, lower counters, out-of-order history and corrections', () => {
  const review=viewReviewEvidence({...item,captured_at:new Date(now-25*3_600_000).toISOString()},{views:1000,status:'approved'},[point(2,1000),point(0,2000),point(1,1500)],now);
  assert.ok(review.flags.some(flag=>flag.includes('Approval is blocked')));
  assert.ok(review.flags.some(flag=>flag.includes('older than 24 hours')));
  assert.ok(review.flags.some(flag=>flag.includes('platform corrections')));
  assert.equal(review.observations[0].views,2000);
});

test("claimItemMoney explains a claim from the reel's history: total, already paid, and what it adds", async () => {
  const { claimItemMoney } = await import("../../lib/viewPayoutReview");
  // The live case: Premium Creators (₹200 base, ₹19/1K past 10K after a CPM adjustment from ₹49), base paid at approval.
  const item = { from_views: 0, to_views: 31_309, payout_mode: "beyond" as const, item_rate_inr: 19, standard_rate_inr: 49, cpm_after_views: 0, base_inr: 200, threshold_views: 10_000, opens_plan: false };
  const base = { claimId: "c1", status: "Approved", createdAt: "2026-11-05T16:33:56Z", fromViews: 0, toViews: 0, amountINR: 200, excludedViews: 0, opensPlan: true };
  const m = claimItemMoney(item, 49, 0, [base]);
  assert.equal(m.reelTotalINR, 604.87);
  assert.equal(m.formula, "₹200 base + 21,309 views past 10K × ₹19/1K");
  assert.equal(m.beforeINR, 200, "the base the claim assumes was paid");
  assert.equal(m.paidINR, 200);
  assert.equal(m.thisINR, 404.87, "what approval credits");
  assert.equal(m.gapINR, undefined, "earlier payouts line up");
  assert.equal(m.standardThisINR, 1_044.14, "at ₹49 it would have been 21,309 × ₹49");
  assert.equal(m.standardTotalINR, 1_244.14);

  // Excluding views lowers this claim, never what was paid.
  assert.equal(claimItemMoney(item, 49, 1_309, [base]).thisINR, 380);

  // If the base was never actually paid, the gap is reported.
  assert.equal(claimItemMoney(item, 49, 0, []).gapINR, 200);
  // Hard rejections and exclusions explain unpaid consumed views, so they aren't a gap.
  const plain = { from_views: 5_000, to_views: 8_000, payout_mode: "cpm" as const, item_rate_inr: 49, base_inr: 0, threshold_views: 0, opens_plan: false };
  const rejected = claimItemMoney(plain, 49, 0, [{ ...base, opensPlan: false, status: "Hard rejected", fromViews: 0, toViews: 5_000, amountINR: 0 }]);
  assert.equal(rejected.gapINR, undefined);
  assert.equal(rejected.hardRejectedViews, 5_000);
  assert.equal(rejected.thisINR, 147);
  // Rejected (released) claims are left out of the history.
  assert.equal(claimItemMoney(plain, 49, 0, [{ ...base, status: "Rejected", opensPlan: false, fromViews: 0, toViews: 5_000, amountINR: 245 }]).earlier.length, 0);

  // A plan reel's interval that opens the plan pays the base itself; nothing was paid before.
  const opening = claimItemMoney({ ...item, to_views: 4_000, opens_plan: true, standard_rate_inr: null, cpm_after_views: null }, 49, 0, []);
  assert.deepEqual([opening.beforeINR, opening.thisINR, opening.formula], [0, 200, "₹200 base (under 10K views)"]);
  // CPM lowered after 10K views: the split shows both rates.
  const split = claimItemMoney({ ...plain, from_views: 0, to_views: 15_000, item_rate_inr: 20, standard_rate_inr: 49, cpm_after_views: 10_000 }, 49, 0, []);
  assert.equal(split.formula, "10,000 × ₹49/1K + 5,000 × ₹20/1K");
  assert.equal(split.thisINR, 590);
});
