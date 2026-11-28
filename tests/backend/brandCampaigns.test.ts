import test from "node:test";
import assert from "node:assert/strict";
import { parseGigSamples } from "@/lib/gigSamples";
import {
  DEFAULT_BRAND_CPM_INR, STANDARD_CREATOR_CPM_INR, attentionItems, brandPriceFor, campaignGigRow, campaignInputSchema, creatorPayLine, creatorRate,
  dailyViews, emptyCampaignInput, forecastCampaign, plannedReels, portfolioSummary, postCost, summarizeCampaign, type CampaignInput, type CampaignRaw,
} from "@/lib/brandCampaigns";
import { cumulativePaise } from "@/lib/payoutPlans";
import { isValidViewPayoutRate } from "@/lib/socialAnalytics";

const base = (over: Partial<CampaignInput> = {}): CampaignInput => ({ ...emptyCampaignInput(), title: "Glow launch", ...over });

test("campaign input enforces pay-model prices, budget and dates", () => {
  assert.equal(campaignInputSchema.safeParse(base()).success, true);
  assert.equal(campaignInputSchema.safeParse(base({ cpmINR: 5 })).success, false);
  assert.equal(campaignInputSchema.safeParse(base({ payModel: "per_post", perPostINR: 50 })).success, false);
  assert.equal(campaignInputSchema.safeParse(base({ payModel: "hybrid", perPostINR: 500, cpmINR: 0 })).success, false);
  assert.equal(campaignInputSchema.safeParse(base({ payModel: "hybrid", perPostINR: 250, minViews: 500 })).success, false);
  assert.equal(campaignInputSchema.safeParse(base({ budgetINR: 1000 })).success, false);
  assert.equal(campaignInputSchema.safeParse(base({ startsOn: "2026-12-10", endsOn: "2026-12-01" })).success, false);
  assert.equal(campaignInputSchema.safeParse(base({ productUrl: "http://insecure.test" })).success, false);
  assert.equal(campaignInputSchema.safeParse(base({ reelsPerCreator: 0 })).success, false);
});

test("the default campaign pays creators the platform's standard ₹49 per 1K views", () => {
  assert.equal(STANDARD_CREATOR_CPM_INR, 49);
  assert.equal(DEFAULT_BRAND_CPM_INR, 61.25);
  assert.equal(creatorRate(emptyCampaignInput().cpmINR), 49);
  assert.equal(campaignGigRow(base(), { companyName: "Lumi" }).payout, "₹49");
  assert.equal(brandPriceFor(200), 250);
});

test("reel cost follows the payout engine: per view, per reel, or base then the view rate on all views", () => {
  const cpm = { payModel: "cpm" as const, cpmINR: 60, perPostINR: 0, minViews: 0 };
  assert.equal(postCost(999, cpm), 59.94);
  assert.equal(postCost(1_000_000, cpm), 60_000);
  assert.equal(postCost(5_000, { ...cpm, payModel: "per_post", perPostINR: 1500 }), 1500);
  // Mirrors lib/payoutPlans "all" mode (the Premium plan): base up to the threshold, then rate on all views, floored at the base.
  const plan = { payModel: "hybrid" as const, cpmINR: 49, perPostINR: 200, minViews: 10_000 };
  for (const views of [0, 5_000, 10_000, 10_001, 30_000, 250_000]) {
    assert.equal(postCost(views, plan), Number(cumulativePaise(views, { mode: "all", rateINR: 49, baseINR: 200, thresholdViews: 10_000 })) / 100, `at ${views} views`);
  }
  assert.equal(postCost(Number.NaN, cpm), 0);
});

test("the forecast spends the budget on views for CPM and on whole reels otherwise, and counts planned reels", () => {
  const cpm = forecastCampaign({ ...base(), payModel: "cpm", cpmINR: 50, budgetINR: 50_000 }, 8_000);
  assert.equal(cpm.views, 1_000_000);
  assert.equal(cpm.effectiveCpm, 50);
  assert.equal(cpm.creatorCpm, 40);
  const perPost = forecastCampaign({ ...base(), payModel: "per_post", perPostINR: 2_000, cpmINR: 0, budgetINR: 50_000 }, 10_000);
  assert.equal(perPost.posts, 25);
  assert.equal(perPost.views, 250_000);
  assert.equal(plannedReels({ reelsPerCreator: 2, cadence: "campaign", targetCreators: 10, startsOn: null, endsOn: null }), 20);
  assert.equal(plannedReels({ reelsPerCreator: 7, cadence: "week", targetCreators: 10, startsOn: "2026-12-01", endsOn: "2026-12-14" }), 140);
  assert.equal(plannedReels({ reelsPerCreator: 7, cadence: "week", targetCreators: 10, startsOn: null, endsOn: null }), null);
});

test("a campaign publishes as a gig with every gig setting, priced at the creator's share", () => {
  assert.equal(creatorRate(62.5), 50);
  const gig = campaignGigRow(base({ cpmINR: 61, hooks: ["Hook one"], dos: ["Show it"], minFollowers: 2000 }), { companyName: "Lumi", logoUrl: "https://cdn.test/l.png" });
  assert.equal(gig.payout, "₹48.80");
  assert.equal(gig.payout_type, "Per 1k Views");
  assert.equal(gig.gig_type, "Content Posting");
  assert.equal(gig.workload, "7 reels a week");
  assert.equal(gig.new_creator_hold, false);
  assert.equal(isValidViewPayoutRate(gig.payout), true);
  assert.ok(gig.requirements[0].startsWith("Brief::") && gig.requirements[0].includes("• Hook one"));
  assert.ok(gig.requirements.includes("Meta::application_mode=apply"));
  assert.ok(gig.requirements.includes("Show it"));
  assert.equal(gig.location, "Remote");
  assert.ok(!gig.requirements.some((line) => /followers/i.test(line)), "campaigns have no follower minimum");
  assert.ok(gig.requirements.includes("Meta::company_logo=https://cdn.test/l.png"));
  assert.ok(!gig.requirements.some((line) => /up to .* per reel|views count once/i.test(line)), "no promises the payout engine doesn't keep");
  assert.equal("plan" in gig, false);

  const curated = campaignGigRow(base({ establishedOnly: true, askForPitch: true, accountInstructions: "Keep your profile public", reelsPerCreator: 1, cadence: "campaign" }), { companyName: "Lumi" });
  assert.equal(curated.new_creator_hold, true);
  assert.equal(curated.application_mode, "proposal");
  assert.equal(curated.workload, "1 reel in total");
  assert.ok(curated.requirements.includes("Meta::application_mode=proposal"));
  assert.ok(curated.requirements.includes(`Meta::account_setup=${encodeURIComponent("Keep your profile public")}`));

  // Requirements and sample videos publish in the gig form's own line format.
  const withWork = campaignGigRow(base({
    requirements: ["Ensure clear audio and stable video", "  "],
    samples: [{ url: "https://cdn.test/s.mp4", poster: "https://cdn.test/s.jpg", duration: 14, caption: "Morning routine" }],
  }), { companyName: "Lumi" });
  assert.ok(withWork.requirements.includes("Ensure clear audio and stable video"));
  assert.ok(!withWork.requirements.includes("  ") && !withWork.requirements.includes(""));
  const sampleLine = withWork.requirements.find((line) => line.startsWith("Sample::"));
  assert.ok(sampleLine);
  assert.deepEqual(parseGigSamples(withWork.requirements).map((s) => s.url), ["https://cdn.test/s.mp4"]);

  const perPost = campaignGigRow(base({ payModel: "per_post", perPostINR: 1500, cpmINR: 0 }), { companyName: "Lumi" });
  assert.equal(perPost.payout, "₹1200");
  assert.equal(perPost.payout_type, "Per post");

  const premium = campaignGigRow(base({ payModel: "hybrid", perPostINR: 250, minViews: 10_000 }), { companyName: "Lumi" });
  assert.equal(premium.payout, "₹49");
  assert.deepEqual(premium.plan && { base: premium.plan.base_inr, threshold: premium.plan.threshold_views, mode: premium.plan.mode }, { base: 200, threshold: 10_000, mode: "all" });
  assert.equal(creatorPayLine(base({ payModel: "hybrid", perPostINR: 250, minViews: 10_000 })), "₹200 per approved reel up to 10K views, then ₹49 per 1K on all views");
});

const now = Date.parse("2026-11-27T12:00:00Z");
const raw: CampaignRaw = {
  applications: [{ status: "Accepted", worker_code: "W1" }, { status: "Accepted", worker_code: "W2" }, { status: "Applied", worker_code: "W3" }],
  accounts: [
    { id: "a1", handle: "riya", platform: "Instagram", worker_code: "W1", status: "active" },
    { id: "a2", handle: "arjun", platform: "Instagram", worker_code: "W2", status: "active" },
  ],
  posts: [
    { id: "p1", account_id: "a1", url: "https://i.test/1", status: "approved", views: 20_000, likes: 1_000, comments: 100 },
    { id: "p2", account_id: "a2", url: "https://i.test/2", status: "approved", views: 5_000, likes: 100 },
    { id: "p3", account_id: "a2", url: "https://i.test/3", status: "submitted", views: 9_000 },
    { id: "p4", account_id: "zz", url: "https://i.test/4", status: "approved", views: 99_999 },
  ],
  measurements: [
    { post_id: "p1", captured_at: "2026-11-25T09:00:00Z", views: 8_000 },
    { post_id: "p1", captured_at: "2026-11-26T09:00:00Z", views: 15_000 },
    { post_id: "p1", captured_at: "2026-11-27T09:00:00Z", views: 20_000 },
    { post_id: "p2", captured_at: "2026-11-27T09:00:00Z", views: 5_000 },
  ],
};

test("results count approved reels only, at the brand's prices, capped at the budget", () => {
  const pricing = { ...base(), cpmINR: 50, budgetINR: 10_000, targetCreators: 5 };
  const s = summarizeCampaign(pricing, raw, { days: 7, now });
  assert.equal(s.views, 25_000);
  assert.equal(s.spend, 1_250);
  assert.equal(s.effectiveCpm, 50);
  assert.deepEqual(s.posts, { live: 2, pending: 1, rejected: 0 });
  assert.deepEqual(s.creators, { applied: 3, accepted: 2, posting: 2, target: 5 });
  assert.equal(s.leaderboard[0].handle, "riya");
  assert.equal(s.topPosts[0].id, "p1");
  assert.equal(s.trend.length, 7);
  assert.deepEqual(s.trend.slice(-3).map((d) => d.views), [8_000, 7_000, 10_000]);
  assert.equal(s.trend.reduce((sum, d) => sum + d.spend, 0), 1_250);
  const tight = summarizeCampaign({ ...pricing, budgetINR: 1_000 }, raw, { days: 7, now });
  assert.equal(tight.spend, 1_000);
  assert.equal(tight.budgetExhausted, true);
});

test("daily views ignore readings outside the window and never go negative", () => {
  const days = dailyViews(raw.posts, [...raw.measurements, { post_id: "p1", captured_at: "2026-11-27T10:00:00Z", views: 10 }], 2, now);
  assert.deepEqual(days, [{ day: "2026-11-26", views: 7_000 }, { day: "2026-11-27", views: 10_000 }]);
});

test("attention and portfolio roll campaigns up", () => {
  const pricing = { ...base(), cpmINR: 50, budgetINR: 1_400, targetCreators: 5 };
  const summary = summarizeCampaign(pricing, raw, { days: 7, now });
  const cards = [
    { id: "c1", title: "Live", status: "live" as const, endsOn: "2026-11-28", summary },
    { id: "c2", title: "Fix me", status: "changes_requested" as const, summary: null },
  ];
  const items = attentionItems(cards, now);
  assert.equal(items[0].tone, "critical");
  assert.ok(items.some((i) => i.title.includes("waiting for review")));
  assert.ok(items.some((i) => i.title.includes("of budget used")));
  assert.ok(items.some((i) => i.title.startsWith("Ends in 1 day")));
  const p = portfolioSummary(cards);
  assert.equal(p.live, 1);
  assert.equal(p.views, 25_000);
  assert.equal(p.committed, 1_400);
});
