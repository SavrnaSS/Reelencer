import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/route";
import { authenticate } from "@/lib/api/auth";
import { ApiError, databaseError } from "@/lib/api/errors";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { decodeWorkerName } from "@/lib/api/gigApplications";
import { inviteStats, toConfigDto } from "@/lib/api/whatsappInvites";
import { AutoInviteInputError, parseAutoInviteInput } from "@/lib/whatsappAutoInvite";

function requireGigId(value: unknown) {
  const id = typeof value === "string" ? value.trim() : "";
  if (!id || id.length > 100) throw new ApiError(400, "Choose a gig.", "invalid_gig");
  return id;
}

/** Every gig's invite setting, 30-day delivery counts per gig, and the latest deliveries with creator names. */
export const GET = withApi({ auth: "admin" }, async () => {
  const sb = supabaseAdmin();
  const [{ data: configs, error }, stats, { data: recent, error: recentError }] = await Promise.all([
    sb.from("gig_whatsapp_invites").select("*").order("updated_at", { ascending: false }),
    inviteStats(sb),
    sb.from("whatsapp_invite_deliveries").select("*").order("created_at", { ascending: false }).limit(20),
  ]);
  databaseError(error);
  databaseError(recentError);
  const ids = (recent ?? []).map((row) => String(row.application_id));
  const names = new Map<string, string>();
  if (ids.length) {
    const { data: apps, error: appsError } = await sb.from("current_gig_applications").select("id,worker_name,worker_code").in("id", ids);
    databaseError(appsError);
    for (const app of apps ?? []) names.set(String(app.id), decodeWorkerName(app.worker_name).workerName || String(app.worker_code));
  }
  return NextResponse.json({
    ok: true,
    configs: (configs ?? []).map(toConfigDto),
    stats,
    recent: (recent ?? []).map((row) => ({
      applicationId: String(row.application_id),
      gigId: String(row.gig_id),
      workerName: names.get(String(row.application_id)) ?? "Creator",
      status: String(row.status),
      dueAt: String(row.due_at),
      sentAt: row.sent_at ? String(row.sent_at) : null,
      emailSent: !!row.email_sent,
      attempts: Number(row.attempts ?? 0),
      reason: row.reason ? String(row.reason) : null,
    })),
    now: new Date().toISOString(),
  });
});

/** Create or replace a gig's invite. The saving admin becomes the sender. */
export const PUT = withApi({ auth: "admin", maxBytes: 8 * 1024 }, async (req) => {
  const actor = await authenticate(req);
  const body = await req.json();
  const gigId = requireGigId(body.gigId);
  let input;
  try {
    input = parseAutoInviteInput(body);
  } catch (error) {
    if (error instanceof AutoInviteInputError) throw new ApiError(400, error.message, "invalid_input");
    throw error;
  }
  const { data, error } = await supabaseAdmin()
    .from("gig_whatsapp_invites")
    .upsert(
      { gig_id: gigId, whatsapp_link: input.whatsappLink, enabled: input.enabled, delay_seconds: input.delaySeconds, note: input.note, owner_id: actor.user.id, updated_at: new Date().toISOString() },
      { onConflict: "gig_id" },
    )
    .select("*")
    .single();
  databaseError(error);
  return NextResponse.json({ ok: true, config: toConfigDto(data) });
});

/** Pause or resume without touching the link. Queued invites for a paused gig are skipped, not sent later. */
export const PATCH = withApi({ auth: "admin" }, async (req) => {
  const actor = await authenticate(req);
  const body = await req.json();
  const gigId = requireGigId(body.gigId);
  if (typeof body.enabled !== "boolean") throw new ApiError(400, "enabled must be true or false.", "invalid_input");
  const { data, error } = await supabaseAdmin()
    .from("gig_whatsapp_invites")
    .update({ enabled: body.enabled, owner_id: actor.user.id, updated_at: new Date().toISOString() })
    .eq("gig_id", gigId)
    .select("*")
    .maybeSingle();
  databaseError(error);
  if (!data) throw new ApiError(404, "This gig has no WhatsApp invite yet.", "not_found");
  return NextResponse.json({ ok: true, config: toConfigDto(data) });
});

export const DELETE = withApi({ auth: "admin" }, async (req) => {
  const gigId = requireGigId(new URL(req.url).searchParams.get("gigId"));
  const { error } = await supabaseAdmin().from("gig_whatsapp_invites").delete().eq("gig_id", gigId);
  databaseError(error);
  return NextResponse.json({ ok: true });
});
