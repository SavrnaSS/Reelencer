import { compactViews, cumulativePaise, formatINR, shortPlan } from "./payoutPlans";

export type ViewAuthenticity = "unreviewed" | "organic" | "mixed" | "suspected" | "insufficient";
export type ViewClaimItem = { id: string; post_id: string; url: string; from_views: number; to_views: number; amount_inr: number; source: string; captured_at: string; excluded_views?: number; reviewed_amount_inr?: number | null; deduction_reason?: string; evidence_url?: string;
  /** Frozen payout-plan terms; absent or 'cpm' on plain per-1K intervals. */
  payout_mode?: "cpm" | "beyond" | "all"; item_rate_inr?: number | null; standard_rate_inr?: number | null; cpm_after_views?: number | null; base_inr?: number; threshold_views?: number; plan_name?: string; opens_plan?: boolean };
export type ViewClaim = { id: string; worker_id: string; account_handle?: string | null; account_platform?: string | null; status: string; amount_inr: number; rate_inr: number; views: number; note: string; created_at: string; work_item_id?: string; authenticity_review?: ViewAuthenticity; approved_views?: number | null; deducted_views?: number | null; approved_amount_inr?: number | null; worker?: { worker_code: string; display_name: string }; account?: { handle: string; gig?: { title: string } }; view_payout_claim_items: ViewClaimItem[] };
export type ViewAdjustment = { itemId: string; excludedViews: number; reason: string; evidenceUrl?: string };
export type ViewReviewRequest = { action: "review"; claimId: string; decision: "Approved" | "Rejected" | "Hard rejected"; note: string; assessment: Exclude<ViewAuthenticity, "unreviewed">; adjustments: ViewAdjustment[] };
export type ViewObservation = { captured_at: string; views: number; likes: number | null; comments: number | null; source: string };
export type ViewReviewEvidence = { itemId: string; currentViews?: number; currentStatus?: string; capturedAt?: string; observations: ViewObservation[]; interactionRate?: number; flags: string[];
  /** The reel's other claim intervals (approval credits included), oldest first: what was already paid or claimed. */
  earlier?: EarlierClaimItem[] };

/** Same cumulative rounding as the database; excluded views retain their consumed range. Plan intervals use their frozen terms. */
export function adjustedViewAmount(item: Pick<ViewClaimItem, "from_views" | "to_views" | "payout_mode" | "item_rate_inr" | "base_inr" | "threshold_views" | "opens_plan"> & Partial<Pick<ViewClaimItem, "standard_rate_inr" | "cpm_after_views">>, rate: number, excluded: number) {
  const from = Number(item.from_views), to = Number(item.to_views);
  const opens = !!item.opens_plan;
  if (![from, to, excluded].every(Number.isSafeInteger) || from < 0 || (opens ? to < from : to <= from) || excluded < 0 || excluded > to - from || !Number.isFinite(rate) || rate <= 0) throw new Error("Invalid view adjustment.");
  const mode = item.payout_mode ?? "cpm";
  // A plain interval priced at an adjusted CPM carries its own rate (see 202611110001_reel_cpm_adjustments.sql).
  const terms = { mode, rateINR: Number(item.item_rate_inr ?? rate), baseINR: Number(item.base_inr ?? 0), thresholdViews: Number(item.threshold_views ?? 0),
    ...(item.standard_rate_inr && item.cpm_after_views != null ? { cpmAdjusted: true, standardRateINR: Number(item.standard_rate_inr), cpmAfterViews: Number(item.cpm_after_views) } : {}) };
  return Number(cumulativePaise(to - excluded, terms) - (opens ? BigInt(0) : cumulativePaise(from, terms))) / 100;
}

/** An earlier claim interval of the same reel (approval credits are claims too), for the money history. */
export type EarlierClaimItem = { claimId: string; status: string; createdAt: string; fromViews: number; toViews: number; amountINR: number; excludedViews: number; opensPlan: boolean };

type MoneyItem = Pick<ViewClaimItem, "from_views" | "to_views" | "payout_mode" | "item_rate_inr" | "base_inr" | "threshold_views" | "opens_plan"> & Partial<Pick<ViewClaimItem, "standard_rate_inr" | "cpm_after_views">>;
const termsOf = (item: MoneyItem, rate: number) => ({
  mode: item.payout_mode ?? "cpm", rateINR: Number(item.item_rate_inr ?? rate), baseINR: Number(item.base_inr ?? 0), thresholdViews: Number(item.threshold_views ?? 0),
  ...(item.standard_rate_inr && item.cpm_after_views != null ? { cpmAdjusted: true, standardRateINR: Number(item.standard_rate_inr), cpmAfterViews: Number(item.cpm_after_views) } : {}),
});
const inr = (paise: bigint) => Number(paise) / 100;
const n = (views: number) => views.toLocaleString("en-IN");

/** How a reel's total at `views` is made up under `terms`, in words: "₹200 base + 21,309 views past 10K × ₹19/1K". */
function formula(views: number, t: ReturnType<typeof termsOf>) {
  const rate = (r: number) => `${formatINR(r)}/1K`;
  const split = t.cpmAdjusted && t.standardRateINR && (t.cpmAfterViews ?? 0) > 0;
  const priced = (count: number, from = 0) => {
    if (!split || count <= 0) return `${n(count)} views × ${rate(t.rateINR)}`;
    const head = Math.max(0, Math.min(count, t.cpmAfterViews! - from));
    return head >= count ? `${n(count)} views × ${rate(t.standardRateINR!)}` : head > 0 ? `${n(head)} × ${rate(t.standardRateINR!)} + ${n(count - head)} × ${rate(t.rateINR)}` : `${n(count)} views × ${rate(t.rateINR)}`;
  };
  if (t.mode === "beyond") return views > t.thresholdViews ? `${formatINR(t.baseINR)} base + ${priced(views - t.thresholdViews, t.thresholdViews).replace(" views", ` views past ${compactViews(t.thresholdViews)}`)}` : `${formatINR(t.baseINR)} base (under ${compactViews(t.thresholdViews)} views)`;
  if (t.mode === "all") {
    if (views <= t.thresholdViews || cumulativePaise(views, t) <= BigInt(Math.round(t.baseINR * 100))) return `${formatINR(t.baseINR)} base${views <= t.thresholdViews ? ` (under ${compactViews(t.thresholdViews)} views)` : ""}`;
    return priced(views);
  }
  return priced(views);
}

/**
 * The money behind one claim interval, from the reel's whole history: what the reel earns at the claimed views, what
 * its earlier views are worth under the same terms (what the claim assumes was already paid or claimed), what earlier
 * claims actually paid, and this claim's amount. Mirrors view_claim_item_amount, so `thisINR` is what approval credits.
 */
export function claimItemMoney(item: MoneyItem, rate: number, excluded: number, earlier: EarlierClaimItem[]) {
  const t = termsOf(item, rate);
  const from = Number(item.from_views), to = Number(item.to_views);
  const counted = Math.max(from, to - excluded);
  const reelTotal = cumulativePaise(counted, t);
  const before = item.opens_plan ? BigInt(0) : cumulativePaise(from, t);
  const live = earlier.filter(e => e.status === "Approved" || e.status === "Pending" || e.status === "Hard rejected");
  const sum = (status: string) => live.filter(e => e.status === status).reduce((total, e) => total + Math.round(e.amountINR * 100), 0) / 100;
  const paidINR = sum("Approved"), pendingINR = sum("Pending");
  const hardRejectedViews = live.filter(e => e.status === "Hard rejected").reduce((total, e) => total + e.toViews - e.fromViews, 0);
  const excludedBefore = live.filter(e => e.status === "Approved").reduce((total, e) => total + e.excludedViews, 0);
  const beforeINR = inr(before);
  // Exclusions and hard rejections leave consumed views unpaid on purpose; only otherwise must the two agree.
  const explained = hardRejectedViews > 0 || excludedBefore > 0;
  const gapINR = Math.round((beforeINR - paidINR - pendingINR) * 100) / 100;
  const standard = t.cpmAdjusted && t.standardRateINR ? { ...t, rateINR: t.standardRateINR, cpmAdjusted: false } : undefined;
  return {
    countedViews: counted,
    reelTotalINR: inr(reelTotal),
    formula: formula(counted, t),
    beforeINR,
    thisINR: inr(reelTotal - before),
    paidINR, pendingINR, hardRejectedViews, excludedBefore,
    earlier: [...live].sort((a, b) => a.toViews - b.toViews || Date.parse(a.createdAt) - Date.parse(b.createdAt)),
    /** Set when earlier claims don't add up to what this claim assumes was paid (positive: less was paid). */
    ...(!explained && Math.abs(gapINR) >= 0.01 ? { gapINR } : {}),
    ...(standard ? { standardTotalINR: inr(cumulativePaise(counted, standard)), standardThisINR: inr(cumulativePaise(counted, standard) - (item.opens_plan ? BigInt(0) : cumulativePaise(from, standard))) } : {}),
  };
}

/** "Plan base ₹200 + ₹49/1K after 10K" for plan intervals; undefined for plain ones. */
export function claimItemPlanLabel(item: Pick<ViewClaimItem, "payout_mode" | "item_rate_inr" | "standard_rate_inr" | "base_inr" | "threshold_views" | "plan_name" | "opens_plan"> & Partial<Pick<ViewClaimItem, "cpm_after_views">>) {
  const after = Number(item.cpm_after_views ?? 0);
  const adjusted = item.standard_rate_inr && item.item_rate_inr ? ` · CPM adjusted ${formatINR(Number(item.item_rate_inr))}/1K${after > 0 ? ` after ${compactViews(after)} views` : ""} (standard ${formatINR(Number(item.standard_rate_inr))})` : "";
  if (!item.payout_mode || item.payout_mode === "cpm") return adjusted ? adjusted.slice(3) : undefined;
  const terms = { mode: item.payout_mode, rateINR: Number(item.item_rate_inr ?? 0), baseINR: Number(item.base_inr ?? 0), thresholdViews: Number(item.threshold_views ?? 0) };
  return `${item.plan_name || "Payout plan"} · ${shortPlan(terms)}${item.opens_plan ? " · includes base" : ""}${adjusted}`;
}

/** Signals describe the available evidence, never a verdict about individual viewers. */
export function viewReviewEvidence(item: ViewClaimItem, current: { views?: number | null; status?: string; views_captured_at?: string | null } | undefined, observations: ViewObservation[], now = Date.now()): ViewReviewEvidence {
  const flags: string[] = [];
  const points = observations.filter(p => Number.isSafeInteger(Number(p.views)) && Number(p.views) >= 0 && Number.isFinite(Date.parse(p.captured_at))).sort((a, b) => Date.parse(a.captured_at) - Date.parse(b.captured_at)).slice(-30);
  const latest = points.at(-1);
  const previous = points.at(-2);
  const rates = points.slice(1, -1).map((p, index) => {
    const hours = (Date.parse(p.captured_at) - Date.parse(points[index].captured_at)) / 3_600_000;
    return hours > 0 && p.source === points[index].source && Number(p.views) >= Number(points[index].views) ? (Number(p.views) - Number(points[index].views)) / hours : undefined;
  }).filter((n): n is number => n !== undefined).sort((a, b) => a - b);
  if (rates.length >= 3 && latest && previous) {
    const median = rates[Math.floor(rates.length / 2)];
    const hours = (Date.parse(latest.captured_at) - Date.parse(previous.captured_at)) / 3_600_000;
    const delta = Number(latest.views) - Number(previous.views);
    if (hours > 0 && latest.source === previous.source && delta >= 1000 && median > 0 && delta / hours >= median * 5) flags.push("Latest measured view growth exceeds five times the earlier median pace. Inspect supporting insights.");
  }
  if (current?.status !== "approved") flags.push("Reel is no longer approved, or its current evidence is unavailable.");
  if (current?.views == null) flags.push("Current view count is unavailable.");
  else if (Number(current.views) < Number(item.to_views)) flags.push("Current view count is below this claim’s frozen evidence. Approval is blocked.");
  if (now - Date.parse(item.captured_at) > 24 * 3_600_000) flags.push("The claimed measurement is older than 24 hours.");
  if (points.length < 5) flags.push("Limited measurement history; use creator insights or other supporting evidence.");
  if (new Set(points.map(p => p.source)).size > 1) flags.push("History combines different measurement sources. Compare matching sources and supporting insights.");
  if (points.some((p, index) => index > 0 && Number(p.views) < Number(points[index - 1].views))) flags.push("Observed view counts decreased. Check for platform corrections or cached readings.");
  const interactionRate = latest && Number(latest.views) > 0 && latest.likes !== null && latest.comments !== null ? (Number(latest.likes) + Number(latest.comments)) / Number(latest.views) * 100 : undefined;
  if (interactionRate !== undefined && latest && Number(latest.views) >= 10_000 && interactionRate < 0.1) flags.push("Fewer than one like or comment per 1,000 views in the latest observation. This can also occur with organic traffic.");
  return { itemId: item.id, currentViews: current?.views == null ? undefined : Number(current.views), currentStatus: current?.status, capturedAt: current?.views_captured_at ?? undefined, observations: points, interactionRate, flags };
}
