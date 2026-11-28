import "server-only";
import { randomUUID, timingSafeEqual, createHash } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { ApiError, databaseError } from "./errors";
import { siteUrl } from "./authEmails";
import { brandView, campaignView, type BrandAccountRow, type CampaignRow } from "./brandCampaigns";
import { notifyCampaignLive } from "./brandEmails";
import { campaignGigRow } from "@/lib/brandCampaigns";
import { createPaymentSession, getPaymentSession, payoneerConfig, providerAmount, type PayoneerConfig, type Redirect } from "@/lib/payments/payoneer";

/*
 * Paying for a campaign. A campaign the team has approved waits in `awaiting_payment`; the brand pays its full budget
 * through Payoneer's hosted page, and once Payoneer confirms the charge the campaign's gig is published.
 *
 * Every state change goes through syncPayment, which asks the provider for the session's status (never trusting a
 * notification body), records it idempotently (record_campaign_payment), and publishes the gig on first success
 * (publish_funded_campaign). The return redirect, the webhook and the brand's "check again" all call it, so whichever
 * arrives first publishes and the rest are no-ops.
 *
 * Without Payoneer credentials, development uses a simulated provider that succeeds on return; production refuses.
 */

export type PaymentRow = {
  id: string; campaign_id: string; brand_id: string; provider: "payoneer" | "simulated" | "offline"; status: "pending" | "succeeded" | "failed" | "cancelled" | "expired";
  amount_inr: number | string; currency: string; amount: number | string; transaction_id: string; provider_session_id: string | null;
  provider_status: string; provider_reason: string; created_at: string; updated_at: string; paid_at: string | null;
};

export type PaymentView = {
  id: string; status: PaymentRow["status"]; provider: PaymentRow["provider"]; amountINR: number; currency: string; amount: number;
  createdAt: string; paidAt: string | null; reason: string;
};

export function paymentView(row: PaymentRow): PaymentView {
  return {
    id: row.id, status: row.status, provider: row.provider, amountINR: Number(row.amount_inr), currency: row.currency, amount: Number(row.amount),
    createdAt: row.created_at, paidAt: row.paid_at, reason: row.provider_reason,
  };
}

const PENDING_TTL_MS = 30 * 60_000;

export const billingSchema = z.object({
  legalName: z.string().trim().min(2, "Enter the billing name.").max(120),
  street: z.string().trim().min(3, "Enter the street address.").max(160),
  city: z.string().trim().min(2, "Enter the city.").max(80),
  zip: z.string().trim().min(3, "Enter the postal code.").max(12).regex(/^[A-Za-z0-9 -]+$/, "Enter a valid postal code."),
  state: z.string().trim().max(80).default(""),
  country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Choose a country."),
  gstin: z.string().trim().toUpperCase().max(15).regex(/^$|^[0-9]{2}[A-Z0-9]{13}$/, "Enter a valid 15-character GSTIN, or leave it blank.").default(""),
}).strict();
export type BillingInput = z.output<typeof billingSchema>;

function provider(): { kind: "payoneer"; config: PayoneerConfig } | { kind: "simulated" } {
  const config = payoneerConfig();
  if (config) return { kind: "payoneer", config };
  if (process.env.NODE_ENV === "production") {
    throw new ApiError(503, "Online payments aren't set up yet. Contact the team to pay by invoice.", "payments_unavailable");
  }
  return { kind: "simulated" };
}

async function loadCampaign(campaignId: string) {
  const { data, error } = await supabaseAdmin().from("brand_campaigns").select("*").eq("id", campaignId).maybeSingle();
  databaseError(error);
  if (!data) throw new ApiError(404, "Campaign not found.", "not_found");
  return data as CampaignRow;
}

export async function latestPayments(campaignIds: string[]) {
  const map = new Map<string, PaymentView>();
  if (!campaignIds.length) return map;
  const { data, error } = await supabaseAdmin().from("campaign_payments").select("*").in("campaign_id", campaignIds).order("created_at", { ascending: false }).limit(500);
  // Before the payments migration the table is missing: no payments to show.
  if (error && ["42P01", "PGRST205"].includes(error.code ?? "")) return map;
  databaseError(error);
  for (const row of (data ?? []) as PaymentRow[]) if (!map.has(row.campaign_id)) map.set(row.campaign_id, paymentView(row));
  return map;
}

/** Starts (or resumes) a checkout for a campaign that's approved and waiting for payment. */
export async function startCheckout(req: NextRequest, brand: BrandAccountRow, campaignId: string, billingInput: unknown, email: string | null | undefined) {
  const parsed = billingSchema.safeParse(billingInput);
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? "Check the billing details.", "invalid_input");
  const billing = parsed.data;
  if (!email) throw new ApiError(400, "Your account needs a verified email to pay.", "invalid_input");

  const campaign = await loadCampaign(campaignId);
  if (campaign.brand_id !== brand.id) throw new ApiError(404, "Campaign not found.", "not_found");
  if (campaign.funding_status === "funded") throw new ApiError(409, "This campaign is already paid.", "already_paid");
  if (campaign.status !== "awaiting_payment") throw new ApiError(409, "This campaign isn't ready for payment yet. It needs our team's approval first.", "invalid_transition");

  const sb = supabaseAdmin();
  databaseError((await sb.from("brand_accounts").update({ billing, updated_at: new Date().toISOString() }).eq("id", brand.id)).error);

  const chosen = provider();
  const amountINR = Number(campaign.budget_inr);
  const currency = chosen.kind === "payoneer" ? chosen.config.currency : "INR";
  const amount = chosen.kind === "payoneer" ? providerAmount(amountINR, chosen.config) : amountINR;

  // Supersede any earlier open checkout (a new session replaces it; the old one can no longer be paid by us).
  databaseError((await sb.from("campaign_payments").update({ status: "cancelled", provider_reason: "superseded", updated_at: new Date().toISOString() })
    .eq("campaign_id", campaign.id).eq("status", "pending")).error);

  const transactionId = `rc_${randomUUID().replace(/-/g, "").slice(0, 24)}`;
  const { data: inserted, error: insertError } = await sb.from("campaign_payments").insert({
    campaign_id: campaign.id, brand_id: brand.id, provider: chosen.kind, amount_inr: amountINR, currency, amount, transaction_id: transactionId,
    details: { billing },
  }).select("*").single();
  databaseError(insertError);
  const payment = inserted as PaymentRow;

  const site = siteUrl(req);
  const back = `${site}/brand?campaign=${encodeURIComponent(campaign.id)}`;
  let redirect: Redirect;
  try {
    if (chosen.kind === "payoneer") {
      const secret = chosen.config.notificationSecret;
      const notificationUrl = site.startsWith("https://") && secret ? `${site}/api/webhooks/payoneer?token=${encodeURIComponent(secret)}` : null;
      const session = await createPaymentSession(chosen.config, {
        transactionId, amount, reference: `Reelencer campaign ${campaign.title}`, productName: `Creator campaign: ${campaign.title}`,
        customerNumber: brand.id, billing: { ...billing, email }, returnUrl: `${back}&payment=return`, cancelUrl: `${back}&payment=cancelled`, notificationUrl,
      });
      databaseError((await sb.from("campaign_payments").update({ provider_session_id: session.sessionId, updated_at: new Date().toISOString() }).eq("id", payment.id)).error);
      redirect = session.redirect;
    } else {
      redirect = { url: `${back}&payment=return`, method: "GET", parameters: [] };
    }
  } catch (error) {
    await sb.from("campaign_payments").update({ status: "failed", provider_reason: "session_failed", updated_at: new Date().toISOString() }).eq("id", payment.id);
    throw error;
  }
  return { payment: paymentView(payment), redirect, simulated: chosen.kind === "simulated" };
}

/** Publishes the gig for a campaign that's just been paid. */
async function publishFunded(campaignId: string) {
  const sb = supabaseAdmin();
  const campaign = await loadCampaign(campaignId);
  const { data: brandRow, error } = await sb.from("brand_accounts").select("*").eq("id", campaign.brand_id).single();
  databaseError(error);
  const view = campaignView(campaign);
  const gig = campaignGigRow(view.input, brandView(brandRow as BrandAccountRow)!, view.platformFeeRate);
  const published = await sb.rpc("publish_funded_campaign", { p_campaign: campaign.id, p_gig: gig });
  databaseError(published.error);
  return published.data as { gigId: string; status: string; idempotent?: boolean };
}

/** Confirms a payment's state with the provider, records it, and publishes on first success. Safe to call repeatedly. */
export async function syncPayment(req: NextRequest | null, paymentId: string) {
  const sb = supabaseAdmin();
  const { data, error } = await sb.from("campaign_payments").select("*").eq("id", paymentId).maybeSingle();
  databaseError(error);
  if (!data) throw new ApiError(404, "Payment not found.", "not_found");
  const payment = data as PaymentRow;

  if (payment.status === "pending") {
    let next: { status: PaymentRow["status"]; code: string; reason: string } | null = null;
    if (payment.provider === "simulated") {
      next = { status: "succeeded", code: "charged", reason: "simulated" };
    } else if (payment.provider === "payoneer" && payment.provider_session_id) {
      const config = payoneerConfig();
      if (!config) throw new ApiError(503, "Payments aren't configured on this server.", "payments_unavailable");
      const remote = await getPaymentSession(config, payment.provider_session_id);
      next = { status: remote.status, code: remote.code, reason: remote.reason };
    }
    // A checkout that was never completed eventually expires (the provider session lasts ~30 minutes).
    if (next?.status === "pending" && Date.now() - new Date(payment.created_at).getTime() > PENDING_TTL_MS * 4) {
      next = { ...next, status: "expired" };
    }
    if (next && next.status !== "pending") {
      const recorded = await sb.rpc("record_campaign_payment", { p_payment: payment.id, p_status: next.status, p_provider_status: next.code, p_reason: next.reason, p_details: {} });
      databaseError(recorded.error);
    } else if (next) {
      await sb.from("campaign_payments").update({ provider_status: next.code.slice(0, 80), provider_reason: next.reason.slice(0, 120), updated_at: new Date().toISOString() }).eq("id", payment.id);
    }
  }

  // Publish whenever the campaign is paid but not live yet (also recovers from a publish that failed earlier).
  const campaign = await loadCampaign(payment.campaign_id);
  let published = false;
  if (campaign.funding_status === "funded" && campaign.status === "awaiting_payment") {
    const result = await publishFunded(campaign.id);
    published = !result.idempotent;
    if (published && req) await notifyCampaignLive(req, campaign.id);
  }
  const { data: fresh } = await sb.from("campaign_payments").select("*").eq("id", payment.id).single();
  const after = await loadCampaign(payment.campaign_id);
  return { payment: paymentView(fresh as PaymentRow), campaignStatus: after.status, published };
}

/** The brand checks their latest payment (after returning from Payoneer, or "check again"). */
export async function syncLatestForCampaign(req: NextRequest, brand: BrandAccountRow, campaignId: string) {
  const campaign = await loadCampaign(campaignId);
  if (campaign.brand_id !== brand.id) throw new ApiError(404, "Campaign not found.", "not_found");
  const { data, error } = await supabaseAdmin().from("campaign_payments").select("id").eq("campaign_id", campaignId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  databaseError(error);
  if (!data) return { payment: null, campaignStatus: campaign.status, published: false };
  return syncPayment(req, data.id);
}

/** Checks the secret on a provider notification in constant time. */
export function notificationAuthorized(token: string | null) {
  const secret = String(process.env.PAYONEER_NOTIFICATION_SECRET ?? "");
  if (secret.length < 24 || !token) return false;
  const a = createHash("sha256").update(token).digest();
  const b = createHash("sha256").update(secret).digest();
  return timingSafeEqual(a, b);
}

/** Finds the payment a provider notification is about (by session id or our transaction id) and re-checks it. */
export async function handleProviderNotification(req: NextRequest, ids: { sessionId?: string | null; transactionId?: string | null }) {
  const sb = supabaseAdmin();
  let query = sb.from("campaign_payments").select("id").limit(1);
  if (ids.sessionId && /^[A-Za-z0-9_-]{6,80}$/.test(ids.sessionId)) query = query.eq("provider_session_id", ids.sessionId);
  else if (ids.transactionId && /^rc_[a-f0-9]{24}$/.test(ids.transactionId)) query = query.eq("transaction_id", ids.transactionId);
  else return { handled: false };
  const { data, error } = await query.maybeSingle();
  databaseError(error);
  if (!data) return { handled: false };
  const result = await syncPayment(req, data.id);
  return { handled: true, status: result.payment.status, published: result.published };
}
