import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/api/route";
import { authenticate } from "@/lib/api/auth";
import { ApiError, databaseError } from "@/lib/api/errors";

function parseBody<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError(400, "Invalid request.", "invalid_input");
  return parsed.data;
}
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { approveCampaignContent, brandView, campaignView, publishCampaign, type BrandAccountRow, type CampaignRow } from "@/lib/api/brandCampaigns";
import { latestPayments } from "@/lib/api/campaignPayments";
import { campaignGigRow, forecastCampaign } from "@/lib/brandCampaigns";
import { notifyCampaignDecision } from "@/lib/api/brandEmails";

/** Brand campaigns for the team: the review queue first, then everything else. */
export const GET = withApi({ auth: "admin" }, async (req) => {
  const scope = new URL(req.url).searchParams.get("scope") === "all" ? "all" : "review";
  const sb = supabaseAdmin();
  let query = sb.from("brand_campaigns").select("*").order("submitted_at", { ascending: true, nullsFirst: false }).limit(200);
  if (scope === "review") query = query.eq("status", "in_review");
  else query = query.neq("status", "draft");
  const { data, error } = await query;
  databaseError(error);
  const rows = (data ?? []) as CampaignRow[];
  const brandIds = [...new Set(rows.map((r) => r.brand_id))];
  const brands = brandIds.length ? await sb.from("brand_accounts").select("*").in("id", brandIds) : { data: [], error: null };
  databaseError(brands.error);
  const byId = new Map(((brands.data ?? []) as BrandAccountRow[]).map((b) => [b.id, b]));
  const payments = await latestPayments(rows.map((r) => r.id));
  const pending = await sb.from("brand_campaigns").select("id", { count: "exact", head: true }).eq("status", "in_review");
  databaseError(pending.error);
  return NextResponse.json({
    pending: pending.count ?? 0,
    campaigns: rows.map((row) => {
      const view = campaignView(row);
      const brand = brandView(byId.get(row.brand_id) ?? null);
      return { ...view, brand, payment: payments.get(row.id) ?? null, forecast: forecastCampaign(view.input, undefined, view.platformFeeRate), gigPreview: brand ? campaignGigRow(view.input, brand, view.platformFeeRate) : null };
    }),
  });
});

const decisionInput = z.object({
  id: z.uuid(),
  // approve: content is fine, the brand pays to go live. publish_offline: paid by invoice/transfer, publish now.
  decision: z.enum(["approve", "publish_offline", "request_changes", "reject"]),
  note: z.string().trim().max(1000).default(""),
  funding: z.enum(["unfunded", "invoiced", "funded"]).default("invoiced"),
}).strict();

export const POST = withApi({ auth: "admin", rateLimit: 60 }, async (req) => {
  const actor = await authenticate(req);
  const body = parseBody(decisionInput, await req.json());
  const sb = supabaseAdmin();
  const { data: row, error } = await sb.from("brand_campaigns").select("*").eq("id", body.id).maybeSingle();
  databaseError(error);
  if (!row) throw new ApiError(404, "Campaign not found.", "not_found");
  const campaign = row as CampaignRow;
  if (body.decision === "publish_offline") {
    if (campaign.status !== "in_review" && campaign.status !== "awaiting_payment") throw new ApiError(409, "This campaign can't be published from its current state.", "invalid_transition");
    const published = await publishCampaign(actor.user.id, campaign.id, "funded", body.note || "Paid offline");
    const emailed = await notifyCampaignDecision(req, campaign.id, "live", body.note);
    return NextResponse.json({ ok: true, ...published, emailed });
  }
  if (campaign.status !== "in_review") throw new ApiError(409, "This campaign is no longer waiting for review.", "invalid_transition");

  if (body.decision === "approve") {
    const approved = await approveCampaignContent(actor.user.id, campaign.id, body.note);
    const emailed = await notifyCampaignDecision(req, campaign.id, "approve", body.note);
    return NextResponse.json({ ok: true, ...approved, emailed });
  }

  if (!body.note) throw new ApiError(400, "Tell the brand what to change.", "invalid_input");
  const now = new Date().toISOString();
  const update = await sb.from("brand_campaigns").update({
    status: body.decision === "reject" ? "rejected" : "changes_requested",
    review_note: body.note, reviewed_at: now, reviewed_by: actor.user.id, updated_at: now,
  }).eq("id", campaign.id).eq("status", "in_review").select("id,status").maybeSingle();
  databaseError(update.error);
  if (!update.data) throw new ApiError(409, "This campaign is no longer waiting for review.", "invalid_transition");
  databaseError((await sb.from("audit_events").insert({ actor_id: actor.user.id, action: `brand_campaign_${body.decision}`, resource_id: campaign.id, details: { note: body.note } })).error);
  const emailed = await notifyCampaignDecision(req, campaign.id, body.decision, body.note);
  return NextResponse.json({ ok: true, ...update.data, emailed });
});
