import { z } from "zod";
import { withGigLogo } from "./gigLogo";
import { MAX_GIG_SAMPLES, encodeGigSample, sanitizeGigSample, type GigSample } from "./gigSamples";

/*
 * Brand Studio: campaigns brands launch themselves.
 *
 * Pure rules shared by the API, the brand dashboard and tests: what a campaign may contain, what the brand's
 * budget buys (the live calculator), how a campaign becomes a creator gig, and how its tracked reels turn into
 * spend, views and leaderboards. Brand prices are what the brand pays; creators see them minus the platform fee.
 */

export const PLATFORM_FEE_RATE = 0.2;
export const MIN_BUDGET_INR = 5_000;
export const MAX_BUDGET_INR = 5_00_00_000;
export const MIN_CPM_INR = 10;
export const MAX_CPM_INR = 2_000;
export const MIN_PER_POST_INR = 100;
/** Planning assumption for a typical creator reel, used only by the forecast. */
export const DEFAULT_VIEWS_PER_POST = 8_000;
/**
 * The platform's standard creator rate per 1,000 views: what creators earn on Reelencer's Content Posting gigs today.
 * Campaigns default to the brand price that pays creators exactly this after the platform fee.
 */
export const STANDARD_CREATOR_CPM_INR = 49;
/** The standard base-pay plan ("Premium Creators"): a base per approved reel covering its first views. */
export const STANDARD_PLAN = { baseINR: 200, thresholdViews: 10_000 } as const;

/** The brand price that pays creators `creatorAmount` after the fee (inverse of creatorRate, to the paisa). */
export function brandPriceFor(creatorAmount: number, feeRate = PLATFORM_FEE_RATE) {
  return Math.round((creatorAmount / (1 - feeRate)) * 100) / 100;
}
export const DEFAULT_BRAND_CPM_INR = brandPriceFor(STANDARD_CREATOR_CPM_INR);

export const CADENCES = [
  { id: "week", label: "a week" },
  { id: "month", label: "a month" },
  { id: "campaign", label: "in total" },
] as const;
export type Cadence = (typeof CADENCES)[number]["id"];

export const OBJECTIVES = [
  { id: "awareness", label: "Brand awareness", hint: "Maximise reach and views across many creators." },
  { id: "launch", label: "Product launch", hint: "A burst of reels in the first weeks of a launch." },
  { id: "sales", label: "Drive sales", hint: "Reels that push a product page, code or offer." },
  { id: "app_installs", label: "App installs", hint: "Creators walk viewers through downloading your app." },
  { id: "ugc", label: "UGC library", hint: "Authentic videos you can also reuse in your own ads." },
] as const;
export type CampaignObjective = (typeof OBJECTIVES)[number]["id"];

/** Platforms a gig can run on (one per gig, as in the gig form). */
export const PLATFORMS = ["Instagram", "YouTube", "TikTok", "X", "LinkedIn"] as const;
export type CampaignPlatform = (typeof PLATFORMS)[number];

/**
 * How creators are paid, matching the payout methods the platform credits for gigs: per 1,000 verified views,
 * per approved reel, or a base-pay plan (a base per reel covering its first views, then the view rate on all views).
 */
export const PAY_MODELS = [
  { id: "cpm", label: "Pay per 1K views", hint: "Creators earn for every verified view. The standard for content posting gigs." },
  { id: "per_post", label: "Pay per approved reel", hint: "A fixed amount for each reel that's approved, whatever its views." },
  { id: "hybrid", label: "Base + views", hint: "A base per reel, then the view rate." },
] as const;
/** The payout types the builder offers: the two a Content Posting gig is set up with (Per 1k Views, Per post). */
export const OFFERED_PAY_MODELS = PAY_MODELS.filter((m) => m.id !== "hybrid");
export type PayModel = (typeof PAY_MODELS)[number]["id"];

export const NICHES = [
  "Beauty", "Fashion", "Fitness", "Food", "Tech", "Finance", "Gaming", "Travel", "Lifestyle",
  "Education", "Comedy", "Parenting", "Health", "Automotive", "Home", "Pets",
] as const;

export const LANGUAGES = ["Hindi", "English", "Hinglish", "Tamil", "Telugu", "Bengali", "Marathi", "Kannada", "Malayalam", "Gujarati", "Punjabi"] as const;

export const CAMPAIGN_STATUSES = ["draft", "in_review", "changes_requested", "awaiting_payment", "live", "paused", "completed", "rejected"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const STATUS_LABELS: Record<CampaignStatus, string> = {
  draft: "Draft",
  in_review: "In review",
  changes_requested: "Changes requested",
  awaiting_payment: "Payment due",
  live: "Live",
  paused: "Paused",
  completed: "Completed",
  rejected: "Rejected",
};

/** Which statuses a brand may still edit the campaign in. */
export const EDITABLE_STATUSES: ReadonlySet<CampaignStatus> = new Set(["draft", "changes_requested"]);

const shortText = (max: number) => z.string().trim().max(max);
const lines = (max: number, each = 240) => z.array(z.string().trim().min(1).max(each)).max(max);
const httpsUrl = z.string().trim().max(500).refine((value) => {
  if (!value) return true;
  try { return new URL(value).protocol === "https:"; } catch { return false; }
}, "Use an https:// link.");
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();

export const campaignInputSchema = z.object({
  title: z.string().trim().min(3, "Give the campaign a name.").max(120),
  product: shortText(200).default(""),
  productUrl: httpsUrl.default(""),
  objective: z.enum(OBJECTIVES.map((o) => o.id) as [CampaignObjective, ...CampaignObjective[]]).default("awareness"),
  platforms: z.array(z.enum(PLATFORMS)).min(1, "Pick a platform.").max(5),
  payModel: z.enum(["cpm", "per_post", "hybrid"]),
  cpmINR: z.number().min(0).max(MAX_CPM_INR).default(0),
  /** Per approved reel (per_post), or the base per reel (hybrid). */
  perPostINR: z.number().min(0).max(1_00_000).default(0),
  /** Kept for stored campaigns; not offered, because creator payouts have no per-reel cap. */
  maxPayoutPerPostINR: z.number().positive().max(10_00_000).nullable().default(null),
  /** Base + views only: the views the base covers before the view rate applies. */
  minViews: z.number().int().min(0).max(10_000_000).default(0),
  /** Posting volume asked of each creator, shown as the gig's workload ("7 reels a week"). */
  reelsPerCreator: z.number().int().min(1).max(100).default(7),
  cadence: z.enum(["week", "month", "campaign"]).default("week"),
  /** Hold the gig for established creators (the gig "new creator hold"). */
  establishedOnly: z.boolean().default(false),
  /** Creators send a short pitch with their application (proposal mode). */
  askForPitch: z.boolean().default(false),
  /** Extra account requirements shown to creators when they link the account they'll post from. */
  accountInstructions: shortText(2000).default(""),
  budgetINR: z.number().min(MIN_BUDGET_INR, `The minimum budget is ₹${MIN_BUDGET_INR.toLocaleString("en-IN")}.`).max(MAX_BUDGET_INR),
  targetCreators: z.number().int().min(1).max(5000).default(10),
  /** Kept for stored campaigns; campaigns have no follower minimum (always saved as 0). */
  minFollowers: z.number().int().min(0).max(100_000_000).default(0),
  niches: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
  languages: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
  regions: shortText(200).default(""),
  brief: shortText(6000).default(""),
  hooks: lines(12).default([]),
  dos: lines(12).default([]),
  donts: lines(12).default([]),
  hashtags: shortText(400).default(""),
  referenceUrls: z.array(httpsUrl.refine((v) => v.length > 0)).max(6).default([]),
  /** What creators must do, one line each: the gig's requirements list. */
  requirements: lines(20, 300).default([]),
  /** Sample videos shown on the gig ("See the work"), uploaded from Brand Studio. */
  samples: z.array(z.unknown()).max(MAX_GIG_SAMPLES).default([]).transform((list) => list.map(sanitizeGigSample).filter((s): s is GigSample => !!s)),
  reviewMode: z.enum(["draft_review", "post_live"]).default("draft_review"),
  startsOn: isoDate,
  endsOn: isoDate,
}).superRefine((value, ctx) => {
  const needsCpm = value.payModel === "cpm" || value.payModel === "hybrid";
  const needsFee = value.payModel === "per_post" || value.payModel === "hybrid";
  if (needsCpm && value.cpmINR < MIN_CPM_INR) ctx.addIssue({ code: "custom", path: ["cpmINR"], message: `Set a CPM of at least ₹${MIN_CPM_INR} per 1,000 views.` });
  if (needsFee && value.perPostINR < MIN_PER_POST_INR) ctx.addIssue({ code: "custom", path: ["perPostINR"], message: value.payModel === "hybrid" ? `Set a base of at least ₹${MIN_PER_POST_INR} per reel.` : `Set at least ₹${MIN_PER_POST_INR} per reel.` });
  if (value.payModel === "hybrid" && value.minViews < 1_000) ctx.addIssue({ code: "custom", path: ["minViews"], message: "The base should cover at least 1,000 views." });
  if (value.startsOn && value.endsOn && value.endsOn < value.startsOn) ctx.addIssue({ code: "custom", path: ["endsOn"], message: "The end date must be after the start date." });
  const unitCost = (value.payModel === "cpm" ? 0 : value.perPostINR);
  if (unitCost > value.budgetINR) ctx.addIssue({ code: "custom", path: ["budgetINR"], message: "The budget must cover at least one post." });
});
export type CampaignInput = z.output<typeof campaignInputSchema>;

/** A starting point for the builder. */
export function emptyCampaignInput(): CampaignInput {
  return {
    title: "", product: "", productUrl: "", objective: "awareness", platforms: ["Instagram"], payModel: "cpm", requirements: [], samples: [],
    cpmINR: DEFAULT_BRAND_CPM_INR, perPostINR: 0, maxPayoutPerPostINR: null, minViews: STANDARD_PLAN.thresholdViews, budgetINR: 20_000, targetCreators: 15,
    minFollowers: 0, niches: [], languages: [], regions: "Remote", brief: "", hooks: [], dos: [], donts: [],
    hashtags: "", referenceUrls: [], reviewMode: "post_live", startsOn: null, endsOn: null,
    reelsPerCreator: 7, cadence: "week", establishedOnly: false, askForPitch: false, accountInstructions: "",
  };
}

export const round2 = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

/** What a creator earns for a brand price, after the platform fee. */
export function creatorRate(brandRate: number, feeRate = PLATFORM_FEE_RATE) {
  return round2(Math.max(0, brandRate) * (1 - feeRate));
}

type Pricing = Pick<CampaignInput, "payModel" | "cpmINR" | "perPostINR" | "minViews">;

/**
 * What the brand pays for one approved reel at `views`, computed the way creator payouts are credited
 * (lib/payoutPlans, public.reel_payout_cumulative): per 1,000 views; a fixed amount per reel; or a base that covers
 * the first `minViews`, after which the view rate applies to all views (never less than the base).
 */
export function postCost(views: number, pricing: Pricing) {
  const v = Math.max(0, Number.isFinite(views) ? Math.trunc(views) : 0);
  if (pricing.payModel === "per_post") return round2(pricing.perPostINR);
  const byViews = (v * pricing.cpmINR) / 1000;
  if (pricing.payModel === "cpm") return round2(byViews);
  return round2(v <= pricing.minViews ? pricing.perPostINR : Math.max(pricing.perPostINR, byViews));
}

export type Forecast = {
  views: number;
  posts: number;
  creators: number;
  effectiveCpm: number;
  creatorCpm: number;
  creatorPerPost: number;
  costPerPost: number;
  viewsPerPost: number;
  /** Reels the brief asks for in total across the target creators (null for an open-ended cadence). */
  plannedReels: number | null;
};

/** Reels planned across the campaign, when the cadence makes that countable (per campaign, or over its dates). */
export function plannedReels(input: Pick<CampaignInput, "reelsPerCreator" | "cadence" | "targetCreators" | "startsOn" | "endsOn">) {
  const perCreator = input.reelsPerCreator;
  if (input.cadence === "campaign") return perCreator * input.targetCreators;
  if (!input.startsOn || !input.endsOn) return null;
  const days = Math.max(1, Math.round((Date.parse(input.endsOn) - Date.parse(input.startsOn)) / 86_400_000) + 1);
  const periods = input.cadence === "week" ? Math.max(1, Math.ceil(days / 7)) : Math.max(1, Math.ceil(days / 30));
  return perCreator * periods * input.targetCreators;
}

/** The live calculator: what the budget buys at a typical reel's views. */
export function forecastCampaign(input: Pricing & Partial<Pick<CampaignInput, "reelsPerCreator" | "cadence" | "startsOn" | "endsOn">> & Pick<CampaignInput, "budgetINR" | "targetCreators">, viewsPerPost = DEFAULT_VIEWS_PER_POST, feeRate = PLATFORM_FEE_RATE): Forecast {
  const budget = Math.max(0, input.budgetINR);
  const costPerPost = postCost(viewsPerPost, input);
  const posts = costPerPost > 0 ? Math.floor(budget / costPerPost) : 0;
  // Per-view pay spends the whole budget on views however they're spread; the others buy whole reels.
  const views = input.payModel === "cpm" && input.cpmINR > 0 ? Math.round((budget / input.cpmINR) * 1000) : posts * viewsPerPost;
  return {
    views,
    posts,
    creators: Math.min(input.targetCreators, Math.max(posts, 0)),
    effectiveCpm: views > 0 ? round2((budget / views) * 1000) : 0,
    creatorCpm: input.payModel === "per_post" ? 0 : creatorRate(input.cpmINR, feeRate),
    creatorPerPost: input.payModel === "cpm" ? 0 : creatorRate(input.perPostINR, feeRate),
    costPerPost,
    viewsPerPost,
    plannedReels: input.reelsPerCreator && input.cadence ? plannedReels({ reelsPerCreator: input.reelsPerCreator, cadence: input.cadence, targetCreators: input.targetCreators, startsOn: input.startsOn ?? null, endsOn: input.endsOn ?? null }) : null,
  };
}

/** "7 reels a week", "1 reel in total". */
export function workloadLabel(input: Pick<CampaignInput, "reelsPerCreator" | "cadence">) {
  const unit = input.reelsPerCreator === 1 ? "reel" : "reels";
  return `${input.reelsPerCreator} ${unit} ${CADENCES.find((c) => c.id === input.cadence)?.label ?? "a week"}`;
}

/* ------------------------------------------------------------------ */
/* Campaign → creator gig                                              */
/* ------------------------------------------------------------------ */

export type BrandProfile = { companyName: string; website?: string; logoUrl?: string; category?: string };

const inr = (value: number) => `₹${round2(value).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
/** Gig payouts are read by the view-claim functions, which accept "₹49" or "₹49.50" (no grouping needed). */
const gigAmount = (value: number) => `₹${round2(value).toFixed(2).replace(/\.00$/, "")}`;

/** Creator-facing description of the pay, in the same words as the gig payout terms. */
export function creatorPayLine(campaign: Pick<CampaignInput, "payModel" | "cpmINR" | "perPostINR" | "minViews">, feeRate = PLATFORM_FEE_RATE) {
  const cpm = creatorRate(campaign.cpmINR, feeRate);
  const fee = creatorRate(campaign.perPostINR, feeRate);
  if (campaign.payModel === "per_post") return `${inr(fee)} per approved reel`;
  if (campaign.payModel === "cpm") return `${inr(cpm)} per 1K views`;
  const threshold = campaign.minViews >= 1000 ? `${+(campaign.minViews / 1000).toFixed(campaign.minViews % 1000 ? 1 : 0)}K` : String(campaign.minViews);
  return `${inr(fee)} per approved reel up to ${threshold} views, then ${inr(cpm)} per 1K on all views`;
}

/**
 * The gig row a campaign publishes as, priced at the creator's share, carrying every gig setting creators rely on:
 * workload, the established-creator hold, application mode, account instructions and, for base + views, the payout
 * plan the platform credits from (created alongside the gig, scoped to it).
 */
export function campaignGigRow(campaign: CampaignInput, brand: BrandProfile, feeRate = PLATFORM_FEE_RATE) {
  const creatorCpm = creatorRate(campaign.cpmINR, feeRate);
  const creatorFee = creatorRate(campaign.perPostINR, feeRate);
  const viewsPaid = campaign.payModel !== "per_post";
  const mode = campaign.askForPitch ? "proposal" : "apply";

  // The gig's description. Older campaigns may also have a product line, hooks and do's/don'ts; they read as part of it.
  const briefParts = [
    campaign.brief.trim(),
    campaign.product ? `Product: ${campaign.product}${campaign.productUrl ? ` (${campaign.productUrl})` : ""}` : "",
    campaign.hooks.length ? `Hooks to try:\n${campaign.hooks.map((h) => `• ${h}`).join("\n")}` : "",
  ].filter(Boolean);
  const accountSetup = campaign.accountInstructions.replace(/\r\n/g, "\n").trim().slice(0, 2000);
  const requirementLines = [
    ...campaign.requirements,
    ...campaign.dos,
    ...campaign.donts.map((line) => `Don't: ${line}`),
    ...(campaign.hashtags.trim() ? [`Use ${campaign.hashtags.trim()}`] : []),
    ...(campaign.payModel === "hybrid" ? [`Pay: ${creatorPayLine(campaign, feeRate)}`] : []),
  ].map((line) => line.trim()).filter(Boolean);

  // Same line format the gig form writes (Brief::, Meta::, Media::, Sample::, then plain requirement lines).
  const requirements = [
    ...(briefParts.length ? [`Brief::${briefParts.join("\n\n")}`] : []),
    `Meta::application_mode=${mode}`,
    "Meta::onboarding_required=false",
    "Meta::kyc_required=false",
    "Meta::brand_campaign=true",
    ...(accountSetup ? [`Meta::account_setup=${encodeURIComponent(accountSetup)}`] : []),
    ...campaign.referenceUrls.map((url) => `Media::${url}`),
    ...campaign.samples.map(encodeGigSample).filter((line): line is string => !!line),
    ...requirementLines,
  ];

  return {
    title: campaign.title,
    company: brand.companyName,
    platform: campaign.platforms[0],
    // Like every Content Posting gig: creators post from wherever they are.
    location: "Remote",
    workload: workloadLabel(campaign),
    payout: gigAmount(viewsPaid ? creatorCpm : creatorFee),
    payout_type: viewsPaid ? "Per 1k Views" : "Per post",
    gig_type: "Content Posting",
    application_mode: mode,
    new_creator_hold: campaign.establishedOnly,
    requirements: withGigLogo(requirements, brand.logoUrl),
    // The base-pay plan the platform credits from (rate follows the gig's view rate).
    ...(campaign.payModel === "hybrid" ? {
      plan: {
        name: `${brand.companyName} · ${campaign.title}`.slice(0, 80),
        description: creatorPayLine(campaign, feeRate).slice(0, 300),
        base_inr: creatorFee,
        threshold_views: Math.max(1, campaign.minViews),
        mode: "all",
      },
    } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Tracked results → brand analytics                                   */
/* ------------------------------------------------------------------ */

export type RawApplication = { status: string; worker_code: string; applied_at?: string | null };
export type RawAccount = { id: string; handle: string; platform: string; worker_code: string; status: string; linked_at?: string | null; profile_url?: string | null };
export type RawPost = {
  id: string; account_id: string; url: string; caption?: string | null; posted_at?: string | null; status?: string | null;
  views?: number | null; likes?: number | null; comments?: number | null; shares?: number | null; saves?: number | null;
};
export type RawMeasurement = { post_id: string; captured_at: string; views: number };
export type CampaignRaw = { applications: RawApplication[]; accounts: RawAccount[]; posts: RawPost[]; measurements: RawMeasurement[] };

export type PostResult = {
  id: string; accountId: string; url: string; caption: string; handle: string; platform: string; postedAt: string | null; status: string;
  views: number; engagements: number; engagementRate: number; cost: number;
};
export type CreatorResult = { handle: string; platform: string; profileUrl: string; posts: number; views: number; cost: number; engagementRate: number; status: string };
export type DayPoint = { day: string; views: number; spend: number };

export type CampaignSummary = {
  spend: number;
  budget: number;
  remaining: number;
  budgetUsed: number;
  views: number;
  engagements: number;
  engagementRate: number;
  effectiveCpm: number;
  posts: { live: number; pending: number; rejected: number };
  creators: { applied: number; accepted: number; posting: number; target: number };
  topPosts: PostResult[];
  leaderboard: CreatorResult[];
  trend: DayPoint[];
  /** Days until the budget runs out at the last 7 days' pace, or null with no recent spend. */
  daysOfBudgetLeft: number | null;
  budgetExhausted: boolean;
};

const n = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);
const dayKey = (time: number) => new Date(time).toISOString().slice(0, 10);

export type CampaignPricing = Pricing & { budgetINR: number; targetCreators: number };

function toPostResult(p: RawPost, account: RawAccount | undefined, pricing: Pricing): PostResult {
  const views = n(p.views);
  const engagements = n(p.likes) + n(p.comments) + n(p.shares) + n(p.saves);
  const status = String(p.status ?? "approved");
  return {
    id: p.id, accountId: p.account_id, url: p.url, caption: String(p.caption ?? ""), handle: account?.handle ?? "creator",
    platform: account?.platform ?? "", postedAt: p.posted_at ?? null, status, views, engagements,
    engagementRate: views > 0 ? engagements / views : 0,
    cost: status === "approved" ? postCost(views, pricing) : 0,
  };
}

/**
 * Daily views gained across a campaign's reels, from their view measurements. Readings before the window set the
 * baseline, so pass a reel's full history; its very first reading counts in full on its day.
 */
export function dailyViews(posts: RawPost[], measurements: RawMeasurement[], days: number, now = Date.now()) {
  const tracked = new Set(posts.map((p) => p.id));
  const byPost = new Map<string, RawMeasurement[]>();
  for (const m of measurements) {
    if (!tracked.has(m.post_id)) continue;
    const list = byPost.get(m.post_id) ?? [];
    list.push(m);
    byPost.set(m.post_id, list);
  }
  const start = new Date(now);
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (days - 1));
  const buckets = new Map<string, number>();
  for (let i = 0; i < days; i += 1) buckets.set(dayKey(start.getTime() + i * 86_400_000), 0);
  for (const list of byPost.values()) {
    list.sort((a, b) => a.captured_at.localeCompare(b.captured_at));
    let previous = 0;
    for (const m of list) {
      const gained = Math.max(0, n(m.views) - previous);
      previous = Math.max(previous, n(m.views));
      const key = dayKey(new Date(m.captured_at).getTime());
      if (buckets.has(key)) buckets.set(key, (buckets.get(key) ?? 0) + gained);
    }
  }
  return [...buckets.entries()].map(([day, views]) => ({ day, views }));
}

export function summarizeCampaign(pricing: CampaignPricing, raw: CampaignRaw, options: { days?: number; now?: number } = {}): CampaignSummary {
  const now = options.now ?? Date.now();
  const days = options.days ?? 30;
  const accounts = new Map(raw.accounts.map((a) => [a.id, a]));
  const posts = raw.posts.filter((p) => accounts.has(p.account_id)).map((p) => toPostResult(p, accounts.get(p.account_id), pricing));
  const live = posts.filter((p) => p.status === "approved");
  const rawSpend = live.reduce((sum, p) => sum + p.cost, 0);
  const spend = round2(Math.min(rawSpend, pricing.budgetINR));
  const views = live.reduce((sum, p) => sum + p.views, 0);
  const engagements = live.reduce((sum, p) => sum + p.engagements, 0);

  const creators = new Map<string, CreatorResult & { engagements: number }>();
  for (const account of raw.accounts) {
    creators.set(account.id, { handle: account.handle, platform: account.platform, profileUrl: account.profile_url ?? "", posts: 0, views: 0, cost: 0, engagementRate: 0, engagements: 0, status: account.status });
  }
  for (const post of live) {
    const c = creators.get(post.accountId);
    if (!c) continue;
    c.posts += 1; c.views += post.views; c.cost = round2(c.cost + post.cost); c.engagements += post.engagements;
  }
  const leaderboard = [...creators.values()]
    .map(({ engagements: e, ...c }) => ({ ...c, engagementRate: c.views > 0 ? e / c.views : 0 }))
    .sort((a, b) => b.views - a.views || b.posts - a.posts);

  // Spend per day follows views per day at the campaign's blended rate, so the two charts agree with the total.
  const blended = views > 0 ? spend / views : 0;
  const trend = dailyViews(raw.posts.filter((p) => String(p.status ?? "approved") === "approved"), raw.measurements, days, now)
    .map((d) => ({ ...d, spend: round2(d.views * blended) }));
  const lastWeekSpend = trend.slice(-7).reduce((sum, d) => sum + d.spend, 0);
  const remaining = round2(Math.max(0, pricing.budgetINR - spend));

  const applied = raw.applications.length;
  const accepted = raw.applications.filter((a) => /^(accepted|approved|assigned)$/i.test(a.status)).length;

  return {
    spend,
    budget: pricing.budgetINR,
    remaining,
    budgetUsed: pricing.budgetINR > 0 ? Math.min(1, spend / pricing.budgetINR) : 0,
    views,
    engagements,
    engagementRate: views > 0 ? engagements / views : 0,
    effectiveCpm: views > 0 ? round2((spend / views) * 1000) : 0,
    posts: { live: live.length, pending: posts.filter((p) => p.status === "submitted").length, rejected: posts.filter((p) => p.status === "rejected").length },
    creators: { applied, accepted, posting: leaderboard.filter((c) => c.posts > 0).length, target: pricing.targetCreators },
    topPosts: [...live].sort((a, b) => b.views - a.views).slice(0, 6),
    leaderboard: leaderboard.slice(0, 10),
    trend,
    daysOfBudgetLeft: lastWeekSpend > 0 ? Math.ceil(remaining / (lastWeekSpend / 7)) : null,
    budgetExhausted: spend >= pricing.budgetINR && pricing.budgetINR > 0,
  };
}

/** Every reel of a campaign for the detail view, newest first. */
export function campaignPosts(pricing: CampaignPricing, raw: CampaignRaw): PostResult[] {
  const accounts = new Map(raw.accounts.map((a) => [a.id, a]));
  return raw.posts
    .map((p) => toPostResult(p, accounts.get(p.account_id), pricing))
    .sort((a, b) => String(b.postedAt ?? "").localeCompare(String(a.postedAt ?? "")));
}

/* ------------------------------------------------------------------ */
/* Portfolio                                                           */
/* ------------------------------------------------------------------ */

export type CampaignCard = { id: string; title: string; status: CampaignStatus; endsOn?: string | null; summary: CampaignSummary | null };
export type AttentionItem = { campaignId: string; tone: "attention" | "critical" | "info"; title: string; detail: string };

export function attentionItems(campaigns: CampaignCard[], now = Date.now()): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const c of campaigns) {
    const s = c.summary;
    if (c.status === "changes_requested") items.push({ campaignId: c.id, tone: "critical", title: `${c.title}: changes requested`, detail: "Update the brief and resubmit to go live." });
    if (c.status === "draft") items.push({ campaignId: c.id, tone: "info", title: `${c.title} is still a draft`, detail: "Finish the brief and submit it for launch." });
    if (c.status === "awaiting_payment") items.push({ campaignId: c.id, tone: "critical", title: `${c.title} is approved: payment due`, detail: "Pay the budget to open it to creators." });
    if (!s || c.status !== "live") continue;
    if (s.posts.pending > 0) items.push({ campaignId: c.id, tone: "attention", title: `${s.posts.pending} reel${s.posts.pending === 1 ? "" : "s"} waiting for review`, detail: c.title });
    if (s.budgetUsed >= 0.8 && !s.budgetExhausted) items.push({ campaignId: c.id, tone: "attention", title: `${Math.round(s.budgetUsed * 100)}% of budget used`, detail: `${c.title}: top up to keep reels earning.` });
    if (s.daysOfBudgetLeft !== null && s.daysOfBudgetLeft <= 5 && !s.budgetExhausted) items.push({ campaignId: c.id, tone: "attention", title: `Budget runs out in ~${s.daysOfBudgetLeft} day${s.daysOfBudgetLeft === 1 ? "" : "s"}`, detail: c.title });
    if (s.creators.posting < Math.ceil(s.creators.target / 2) && s.creators.applied === 0) items.push({ campaignId: c.id, tone: "info", title: "No applications yet", detail: `${c.title}: a higher CPM or broader niches attract creators faster.` });
    if (c.endsOn) {
      const left = Math.floor((new Date(`${c.endsOn}T23:59:59Z`).getTime() - now) / 86_400_000);
      if (left >= 0 && left <= 3) items.push({ campaignId: c.id, tone: "info", title: left === 0 ? "Ends today" : `Ends in ${left} day${left === 1 ? "" : "s"}`, detail: c.title });
    }
  }
  const order = { critical: 0, attention: 1, info: 2 } as const;
  return items.sort((a, b) => order[a.tone] - order[b.tone]);
}

export function portfolioSummary(campaigns: CampaignCard[]) {
  const withSummary = campaigns.filter((c): c is CampaignCard & { summary: CampaignSummary } => !!c.summary);
  const spend = round2(withSummary.reduce((sum, c) => sum + c.summary.spend, 0));
  const views = withSummary.reduce((sum, c) => sum + c.summary.views, 0);
  const engagements = withSummary.reduce((sum, c) => sum + c.summary.engagements, 0);
  const trend = new Map<string, DayPoint>();
  for (const c of withSummary) {
    for (const d of c.summary.trend) {
      const cur = trend.get(d.day) ?? { day: d.day, views: 0, spend: 0 };
      cur.views += d.views; cur.spend = round2(cur.spend + d.spend);
      trend.set(d.day, cur);
    }
  }
  return {
    live: campaigns.filter((c) => c.status === "live").length,
    inReview: campaigns.filter((c) => c.status === "in_review").length,
    spend,
    committed: round2(withSummary.filter((c) => c.status === "live" || c.status === "paused").reduce((sum, c) => sum + c.summary.budget, 0)),
    views,
    effectiveCpm: views > 0 ? round2((spend / views) * 1000) : 0,
    engagementRate: views > 0 ? engagements / views : 0,
    postsLive: withSummary.reduce((sum, c) => sum + c.summary.posts.live, 0),
    creatorsPosting: withSummary.reduce((sum, c) => sum + c.summary.creators.posting, 0),
    trend: [...trend.values()].sort((a, b) => a.day.localeCompare(b.day)),
  };
}
export type PortfolioSummary = ReturnType<typeof portfolioSummary>;

/* ------------------------------------------------------------------ */
/* Starting points                                                     */
/* ------------------------------------------------------------------ */

export type CampaignTemplate = {
  id: "launch" | "ugc" | "sales";
  name: string;
  meta: string;
  pitch: string;
  points: string[];
  input: Partial<CampaignInput>;
};

/** Templates for a brand's first campaign. Each only pre-fills the builder; every value stays editable. */
export const CAMPAIGN_TEMPLATES: CampaignTemplate[] = [
  {
    id: "launch",
    name: "Product reels",
    meta: "Per 1K views · 3 reels a week",
    pitch: "Creators show your product in everyday use and get paid for every verified view.",
    points: ["Creators earn the standard ₹49 per 1K views", "Open to all creators", "Spend stops at your budget"],
    input: {
      title: "Product reels", objective: "launch", payModel: "cpm", cpmINR: DEFAULT_BRAND_CPM_INR, perPostINR: 0,
      budgetINR: 20_000, targetCreators: 15, reelsPerCreator: 3, cadence: "week",
      requirements: ["Show the product clearly in the first 3 seconds", "Use it naturally, the way you would every day", "Keep your face visible and the audio clear"],
    },
  },
  {
    id: "ugc",
    name: "Reaction videos",
    meta: "Per approved reel · 2 reels each",
    pitch: "Authentic reactions to your app or service, paid per approved reel.",
    points: ["A fixed price for each approved reel", "Real creators, real reactions", "Reuse them in your own ads"],
    input: {
      title: "Reaction videos", objective: "ugc", payModel: "per_post", cpmINR: 0, perPostINR: 600,
      budgetINR: 12_000, targetCreators: 10, reelsPerCreator: 2, cadence: "campaign",
      requirements: ["Record indoors in good light", "Show yourself using the service and react naturally", "Share your honest opinion at the end"],
    },
  },
  {
    id: "sales",
    name: "Daily posting",
    meta: "Per 1K views · 7 reels a week",
    pitch: "Established creators post every day for steady reach, like our own content posting gigs.",
    points: ["₹49 per 1K views for creators", "Established creators only", "7 reels a week per creator"],
    input: {
      title: "Daily posting", objective: "awareness", payModel: "cpm", cpmINR: DEFAULT_BRAND_CPM_INR, perPostINR: 0,
      budgetINR: 30_000, targetCreators: 10, reelsPerCreator: 7, cadence: "week", establishedOnly: true,
      requirements: ["Post one reel a day", "Keep the content casual, engaging and realistic", "Ensure clear audio and stable video"],
    },
  },
];

export function templateInput(id: string | null | undefined): CampaignInput | null {
  const template = CAMPAIGN_TEMPLATES.find((t) => t.id === id);
  return template ? { ...emptyCampaignInput(), ...template.input } : null;
}
