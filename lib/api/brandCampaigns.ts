import "server-only";
import { sanitizeGigSample, type GigSample } from "@/lib/gigSamples";
import { latestPayments, type PaymentView } from "./campaignPayments";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { ApiError, databaseError } from "./errors";
import type { Actor } from "./auth";
import {
  attentionItems, campaignGigRow, campaignPosts, portfolioSummary, summarizeCampaign,
  type CampaignInput, type CampaignRaw, type CampaignStatus, type CampaignSummary, type PostResult,
} from "@/lib/brandCampaigns";

export type BrandAccountRow = {
  id: string; user_id: string; company_name: string; website: string; category: string; contact_name: string;
  phone: string; logo_url: string; monthly_budget: string; status: string; created_at: string; billing?: Record<string, string> | null;
};

export type CampaignRow = {
  id: string; brand_id: string; title: string; product: string; product_url: string; objective: string; platforms: string[];
  pay_model: string; cpm_inr: number | string; per_post_inr: number | string; max_payout_per_post_inr: number | string | null;
  min_views: number; budget_inr: number | string; platform_fee_rate: number | string; target_creators: number; min_followers: number;
  niches: string[]; languages: string[]; regions: string; brief: string; hooks: string[]; dos: string[]; donts: string[];
  hashtags: string; reference_urls: string[]; review_mode: string; starts_on: string | null; ends_on: string | null;
  status: CampaignStatus; funding_status: string; gig_id: string | null; review_note: string; submitted_at: string | null;
  approved_at?: string | null; funded_at?: string | null;
  reels_per_creator?: number | null; cadence?: string | null; established_only?: boolean | null; ask_for_pitch?: boolean | null;
  account_instructions?: string | null; payout_plan_id?: string | null; requirements?: string[] | null; samples?: unknown[] | null;
  reviewed_at: string | null; launched_at: string | null; ended_at: string | null; created_at: string; updated_at: string;
};

const num = (value: unknown) => Number(value ?? 0) || 0;

/** The brand's campaign as the dashboard and builder read it (camelCase, numbers as numbers). */
export function campaignView(row: CampaignRow) {
  const input: CampaignInput = {
    title: row.title, product: row.product, productUrl: row.product_url, objective: row.objective as CampaignInput["objective"],
    platforms: row.platforms as CampaignInput["platforms"], payModel: row.pay_model as CampaignInput["payModel"],
    cpmINR: num(row.cpm_inr), perPostINR: num(row.per_post_inr),
    maxPayoutPerPostINR: row.max_payout_per_post_inr === null ? null : num(row.max_payout_per_post_inr),
    minViews: row.min_views, budgetINR: num(row.budget_inr), targetCreators: row.target_creators, minFollowers: row.min_followers,
    niches: row.niches ?? [], languages: row.languages ?? [], regions: row.regions, brief: row.brief,
    hooks: row.hooks ?? [], dos: row.dos ?? [], donts: row.donts ?? [], hashtags: row.hashtags, referenceUrls: row.reference_urls ?? [],
    reviewMode: row.review_mode as CampaignInput["reviewMode"], startsOn: row.starts_on, endsOn: row.ends_on,
    reelsPerCreator: row.reels_per_creator ?? 7, cadence: (row.cadence ?? "week") as CampaignInput["cadence"],
    establishedOnly: row.established_only ?? false, askForPitch: row.ask_for_pitch ?? false, accountInstructions: row.account_instructions ?? "",
    requirements: Array.isArray(row.requirements) ? row.requirements.filter((l): l is string => typeof l === "string") : [],
    samples: (Array.isArray(row.samples) ? row.samples : []).map(sanitizeGigSample).filter((s): s is GigSample => !!s),
  };
  return {
    id: row.id, status: row.status, fundingStatus: row.funding_status, gigId: row.gig_id, reviewNote: row.review_note,
    approvedAt: row.approved_at ?? null, fundedAt: row.funded_at ?? null, payoutPlanId: row.payout_plan_id ?? null,
    platformFeeRate: num(row.platform_fee_rate), submittedAt: row.submitted_at, launchedAt: row.launched_at, endedAt: row.ended_at,
    createdAt: row.created_at, updatedAt: row.updated_at, input,
  };
}
export type CampaignView = ReturnType<typeof campaignView> & { summary: CampaignSummary | null; payment?: PaymentView | null };

/** Columns written from the builder. */
export function campaignColumns(input: CampaignInput) {
  return {
    title: input.title, product: input.product, product_url: input.productUrl, objective: input.objective, platforms: input.platforms,
    pay_model: input.payModel,
    cpm_inr: input.payModel === "per_post" ? 0 : input.cpmINR,
    per_post_inr: input.payModel === "cpm" ? 0 : input.perPostINR,
    // No per-reel cap: creator payouts don't support one. The threshold only matters for base + views.
    max_payout_per_post_inr: null, min_views: input.payModel === "hybrid" ? input.minViews : 0, budget_inr: input.budgetINR,
    target_creators: input.targetCreators, min_followers: 0, niches: input.niches, languages: input.languages,
    regions: input.regions, brief: input.brief, hooks: input.hooks, dos: input.dos, donts: input.donts, hashtags: input.hashtags,
    reference_urls: input.referenceUrls, review_mode: input.reviewMode, starts_on: input.startsOn ?? null, ends_on: input.endsOn ?? null,
    reels_per_creator: input.reelsPerCreator, cadence: input.cadence, established_only: input.establishedOnly, ask_for_pitch: input.askForPitch,
    account_instructions: input.accountInstructions, requirements: input.requirements, samples: input.samples,
    updated_at: new Date().toISOString(),
  };
}

export function brandView(row: BrandAccountRow | null) {
  if (!row) return null;
  return {
    id: row.id, companyName: row.company_name, website: row.website, category: row.category, contactName: row.contact_name,
    phone: row.phone, logoUrl: row.logo_url, monthlyBudget: row.monthly_budget, status: row.status, createdAt: row.created_at,
    billing: (row.billing ?? {}) as Partial<Record<"legalName" | "street" | "city" | "zip" | "state" | "country" | "gstin", string>>,
  };
}
export type BrandView = NonNullable<ReturnType<typeof brandView>>;

export async function findBrand(userId: string) {
  const { data, error } = await supabaseAdmin().from("brand_accounts").select("*").eq("user_id", userId).maybeSingle();
  databaseError(error);
  return (data as BrandAccountRow | null) ?? null;
}

export async function requireBrand(actor: Actor) {
  const brand = await findBrand(actor.user.id);
  if (!brand) throw new ApiError(404, "Set up your brand profile first.", "brand_required");
  if (brand.status !== "active") throw new ApiError(403, "This brand account is suspended. Contact support.", "brand_suspended");
  return brand;
}

export async function ownedCampaign(brandId: string, campaignId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(campaignId)) throw new ApiError(404, "Campaign not found.", "not_found");
  const { data, error } = await supabaseAdmin().from("brand_campaigns").select("*").eq("id", campaignId).eq("brand_id", brandId).maybeSingle();
  databaseError(error);
  if (!data) throw new ApiError(404, "Campaign not found.", "not_found");
  return data as CampaignRow;
}

const EMPTY_RAW: CampaignRaw = { applications: [], accounts: [], posts: [], measurements: [] };

/** Applications, linked accounts, reels and view history for the given gigs, grouped by gig. */
export async function loadCampaignResults(gigIds: string[]): Promise<Map<string, CampaignRaw>> {
  const result = new Map<string, CampaignRaw>();
  const ids = [...new Set(gigIds.filter(Boolean))];
  if (!ids.length) return result;
  const sb = supabaseAdmin();
  const [applications, accounts] = await Promise.all([
    sb.from("gig_applications").select("gig_id,status,worker_code,applied_at").in("gig_id", ids).limit(20_000),
    sb.from("linked_social_accounts").select("id,gig_id,handle,platform,worker_code,status,linked_at,profile_url").in("gig_id", ids).limit(5_000),
  ]);
  databaseError(applications.error);
  databaseError(accounts.error);
  for (const id of ids) result.set(id, { applications: [], accounts: [], posts: [], measurements: [] });
  for (const row of applications.data ?? []) result.get(row.gig_id)?.applications.push(row);
  const gigOfAccount = new Map<string, string>();
  for (const row of accounts.data ?? []) {
    gigOfAccount.set(row.id, row.gig_id);
    result.get(row.gig_id)?.accounts.push(row);
  }
  const accountIds = [...gigOfAccount.keys()];
  if (!accountIds.length) return result;
  const posts = await sb.from("social_account_posts")
    .select("id,account_id,url,caption,posted_at,status,views,likes,comments,shares,saves")
    .in("account_id", accountIds).limit(20_000);
  databaseError(posts.error);
  const gigOfPost = new Map<string, string>();
  for (const row of posts.data ?? []) {
    const gig = gigOfAccount.get(row.account_id);
    if (!gig) continue;
    gigOfPost.set(row.id, gig);
    result.get(gig)?.posts.push(row);
  }
  const postIds = [...gigOfPost.keys()];
  // Whole history: readings before the window are each reel's baseline, so the first day isn't overcounted.
  // Chunked so a large campaign never builds an oversized request URL.
  for (let i = 0; i < postIds.length; i += 300) {
    const measurements = await sb.from("social_post_measurements").select("post_id,captured_at,views")
      .in("post_id", postIds.slice(i, i + 300)).order("captured_at").limit(50_000);
    // Older installations without view history still show totals; only the trend stays empty.
    if (measurements.error && ["42P01", "PGRST205"].includes(measurements.error.code ?? "")) break;
    databaseError(measurements.error);
    for (const row of measurements.data ?? []) result.get(gigOfPost.get(row.post_id) ?? "")?.measurements.push(row);
  }
  return result;
}

/**
 * A live campaign whose approved reels have used its whole budget completes and stops taking new creators.
 * Runs as part of reading the dashboard, so it needs no scheduler.
 */
async function completeExhausted(rows: CampaignRow[], summaries: Map<string, CampaignSummary>) {
  const done = rows.filter((row) => row.status === "live" && summaries.get(row.id)?.budgetExhausted);
  if (!done.length) return;
  const sb = supabaseAdmin();
  const now = new Date().toISOString();
  for (const row of done) {
    const { error } = await sb.from("brand_campaigns").update({ status: "completed", ended_at: now, updated_at: now }).eq("id", row.id).eq("status", "live");
    databaseError(error);
    if (row.gig_id) databaseError((await sb.from("gigs").update({ status: "Closed" }).eq("id", row.gig_id)).error);
    row.status = "completed";
    row.ended_at = now;
  }
}

export async function brandDashboard(brand: BrandAccountRow, days = 30) {
  const { data, error } = await supabaseAdmin().from("brand_campaigns").select("*").eq("brand_id", brand.id).order("created_at", { ascending: false }).limit(200);
  databaseError(error);
  const rows = (data ?? []) as CampaignRow[];
  const results = await loadCampaignResults(rows.map((r) => r.gig_id ?? ""));
  const summaries = new Map<string, CampaignSummary>();
  for (const row of rows) {
    if (!row.gig_id) continue;
    summaries.set(row.id, summarizeCampaign(campaignView(row).input, results.get(row.gig_id) ?? EMPTY_RAW, { days }));
  }
  await completeExhausted(rows, summaries);
  const payments = await latestPayments(rows.map((r) => r.id));
  const campaigns: CampaignView[] = rows.map((row) => ({ ...campaignView(row), summary: summaries.get(row.id) ?? null, payment: payments.get(row.id) ?? null }));
  const cards = campaigns.map((c) => ({ id: c.id, title: c.input.title, status: c.status, endsOn: c.input.endsOn, summary: c.summary }));
  return { brand: brandView(brand), campaigns, portfolio: portfolioSummary(cards), attention: attentionItems(cards) };
}

export async function campaignDetail(row: CampaignRow, days = 30): Promise<CampaignView & { posts: PostResult[] }> {
  const view = { ...campaignView(row), payment: (await latestPayments([row.id])).get(row.id) ?? null };
  if (!row.gig_id) return { ...view, summary: null, posts: [] };
  const raw = (await loadCampaignResults([row.gig_id])).get(row.gig_id) ?? EMPTY_RAW;
  return { ...view, summary: summarizeCampaign(view.input, raw, { days }), posts: campaignPosts(view.input, raw).slice(0, 500) };
}

/**
 * Approves a campaign that's in review and publishes its creator gig, priced at the creator's share. The database
 * function does both together, so a campaign is never live without its gig.
 */
export async function publishCampaign(actorId: string, campaignId: string, funding: "unfunded" | "invoiced" | "funded", note = "") {
  const sb = supabaseAdmin();
  const { data: row, error } = await sb.from("brand_campaigns").select("*").eq("id", campaignId).maybeSingle();
  databaseError(error);
  if (!row) throw new ApiError(404, "Campaign not found.", "not_found");
  const campaign = row as CampaignRow;
  if (campaign.status !== "in_review" && campaign.status !== "awaiting_payment") throw new ApiError(409, "This campaign is no longer waiting for review.", "invalid_transition");
  const { data: brandRow, error: brandError } = await sb.from("brand_accounts").select("*").eq("id", campaign.brand_id).single();
  databaseError(brandError);
  const view = campaignView(campaign);
  const gig = campaignGigRow(view.input, brandView(brandRow as BrandAccountRow)!, view.platformFeeRate);
  const published = await sb.rpc("publish_brand_campaign", { p_actor: actorId, p_campaign: campaign.id, p_gig: gig, p_funding: funding, p_note: note });
  databaseError(published.error);
  return published.data as { id: string; gigId: string; status: string };
}

/** The team approves a campaign's content; it then waits for the brand's payment before going live. */
export async function approveCampaignContent(actorId: string, campaignId: string, note = "") {
  const approved = await supabaseAdmin().rpc("approve_campaign_content", { p_actor: actorId, p_campaign: campaignId, p_note: note });
  databaseError(approved.error);
  return approved.data as { id: string; status: string };
}
