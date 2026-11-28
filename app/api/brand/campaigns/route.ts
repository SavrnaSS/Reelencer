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
import { campaignColumns, campaignView, ownedCampaign, requireBrand, type CampaignRow } from "@/lib/api/brandCampaigns";
import { EDITABLE_STATUSES, PLATFORM_FEE_RATE, campaignInputSchema, type CampaignStatus } from "@/lib/brandCampaigns";

function parseCampaign(value: unknown) {
  const parsed = campaignInputSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ApiError(400, issue?.message ?? "Check the campaign details.", "invalid_input");
  }
  return parsed.data;
}

const createInput = z.object({ campaign: z.unknown(), submit: z.boolean().default(false) }).strict();
const actionInput = z.object({
  id: z.uuid(),
  action: z.enum(["save", "submit", "pause", "resume", "end", "duplicate", "delete"]),
  campaign: z.unknown().optional(),
}).strict();

/** Allowed status changes a brand can make, and the gig status each one implies. */
const TRANSITIONS: Record<string, { from: CampaignStatus[]; to: CampaignStatus; gig?: "Open" | "Paused" | "Closed" }> = {
  submit: { from: ["draft", "changes_requested"], to: "in_review" },
  pause: { from: ["live"], to: "paused", gig: "Paused" },
  resume: { from: ["paused"], to: "live", gig: "Open" },
  end: { from: ["live", "paused"], to: "completed", gig: "Closed" },
};

export const POST = withApi({ auth: "user", rateLimit: 20, maxBytes: 64 * 1024 }, async (req) => {
  const actor = await authenticate(req);
  const brand = await requireBrand(actor);
  const body = parseBody(createInput, await req.json());
  const input = parseCampaign(body.campaign);
  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin().from("brand_campaigns").insert({
    ...campaignColumns(input), brand_id: brand.id, platform_fee_rate: PLATFORM_FEE_RATE,
    status: body.submit ? "in_review" : "draft", submitted_at: body.submit ? now : null,
  }).select("*").single();
  databaseError(error);
  return NextResponse.json({ ok: true, campaign: { ...campaignView(data as CampaignRow), summary: null } });
});

export const PATCH = withApi({ auth: "user", rateLimit: 30, maxBytes: 64 * 1024 }, async (req) => {
  const actor = await authenticate(req);
  const brand = await requireBrand(actor);
  const body = parseBody(actionInput, await req.json());
  const row = await ownedCampaign(brand.id, body.id);
  const sb = supabaseAdmin();
  const now = new Date().toISOString();

  if (body.action === "duplicate") {
    const view = campaignView(row);
    const { data, error } = await sb.from("brand_campaigns").insert({
      ...campaignColumns({ ...view.input, title: `${view.input.title} (copy)`.slice(0, 120), startsOn: null, endsOn: null }),
      brand_id: brand.id, platform_fee_rate: PLATFORM_FEE_RATE, status: "draft",
    }).select("*").single();
    databaseError(error);
    return NextResponse.json({ ok: true, campaign: { ...campaignView(data as CampaignRow), summary: null } });
  }

  if (body.action === "delete") {
    if (!EDITABLE_STATUSES.has(row.status) && row.status !== "rejected") throw new ApiError(409, "Only drafts can be deleted. End a live campaign instead.", "invalid_transition");
    databaseError((await sb.from("brand_campaigns").delete().eq("id", row.id).eq("brand_id", brand.id)).error);
    return NextResponse.json({ ok: true, deleted: row.id });
  }

  const updates: Record<string, unknown> = { updated_at: now };
  if (body.action === "save" || (body.action === "submit" && body.campaign !== undefined)) {
    if (!EDITABLE_STATUSES.has(row.status)) throw new ApiError(409, "This campaign can no longer be edited. Duplicate it to make changes.", "invalid_transition");
    Object.assign(updates, campaignColumns(parseCampaign(body.campaign)));
  }
  if (body.action !== "save") {
    const transition = TRANSITIONS[body.action];
    if (!transition.from.includes(row.status)) throw new ApiError(409, "This action isn't available for the campaign right now.", "invalid_transition");
    updates.status = transition.to;
    if (transition.to === "in_review") { updates.submitted_at = now; updates.review_note = ""; }
    if (transition.to === "completed") updates.ended_at = now;
    if (transition.gig && row.gig_id) databaseError((await sb.from("gigs").update({ status: transition.gig }).eq("id", row.gig_id)).error);
  }
  const { data, error } = await sb.from("brand_campaigns").update(updates).eq("id", row.id).eq("status", row.status).select("*").maybeSingle();
  databaseError(error);
  if (!data) throw new ApiError(409, "The campaign changed while you were editing. Refresh and try again.", "invalid_transition");
  return NextResponse.json({ ok: true, campaign: { ...campaignView(data as CampaignRow), summary: null } });
});
