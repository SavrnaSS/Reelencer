import "server-only";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { ApiError, databaseError } from "@/lib/api/errors";
import { applyApplicationUpdate, decodeWorkerName } from "@/lib/api/gigApplications";
import { decideDelivery, INLINE_DELIVERY_MAX_SECONDS, MAX_INVITE_ATTEMPTS, retryDelayMs } from "@/lib/whatsappAutoInvite";

type Sb = ReturnType<typeof supabaseAdmin>;
type Row = Record<string, unknown>;

export type AutoInviteConfigDto = {
  gigId: string;
  whatsappLink: string;
  enabled: boolean;
  delaySeconds: number;
  note: string;
  updatedAt: string;
};

export type AutoInviteStats = { queued: number; sent: number; skipped: number; failed: number; lastSentAt: string | null };

export const toConfigDto = (r: Row): AutoInviteConfigDto => ({
  gigId: String(r.gig_id),
  whatsappLink: String(r.whatsapp_link ?? ""),
  enabled: !!r.enabled,
  delaySeconds: Number(r.delay_seconds ?? 50),
  note: String(r.note ?? ""),
  updatedAt: String(r.updated_at),
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/**
 * Queues the gig's invite for a just-submitted application. Returns when it is due, or null when the gig has no
 * active auto-invite. A resubmission never queues a second invite (the queue is keyed by application).
 */
export async function enqueueAutoInvite(sb: Sb, application: { id: string; gigId: string }) {
  const { data: config, error } = await sb.from("gig_whatsapp_invites").select("enabled,delay_seconds").eq("gig_id", application.gigId).maybeSingle();
  databaseError(error);
  if (!config?.enabled) return null;
  const delaySeconds = Number(config.delay_seconds ?? 50);
  const dueAt = new Date(Date.now() + delaySeconds * 1000);
  const { error: insertError } = await sb
    .from("whatsapp_invite_deliveries")
    .upsert({ application_id: application.id, gig_id: application.gigId, due_at: dueAt.toISOString() }, { onConflict: "application_id", ignoreDuplicates: true });
  databaseError(insertError);
  return { dueAt, delaySeconds, inline: delaySeconds <= INLINE_DELIVERY_MAX_SECONDS };
}

async function sendOne(sb: Sb, delivery: Row) {
  const applicationId = String(delivery.application_id);
  const attempts = Number(delivery.attempts ?? 1);
  const finish = (patch: Row) =>
    sb.from("whatsapp_invite_deliveries").update({ locked_until: null, ...patch }).eq("application_id", applicationId).eq("status", "sending");

  try {
    const [{ data: app, error: appError }, { data: config, error: configError }] = await Promise.all([
      sb.from("current_gig_applications").select("*").eq("id", applicationId).maybeSingle(),
      sb.from("gig_whatsapp_invites").select("*").eq("gig_id", String(delivery.gig_id)).maybeSingle(),
    ]);
    databaseError(appError);
    databaseError(configError);
    const decoded = app ? decodeWorkerName(app.worker_name) : null;
    const decision = decideDelivery(
      app ? { status: String(app.status), whatsappLink: decoded?.proposal?.whatsappLink } : null,
      config ? { enabled: !!config.enabled, whatsappLink: String(config.whatsapp_link) } : null,
    );
    if (!decision.send) {
      await finish({ status: "skipped", reason: decision.reason });
      return "skipped" as const;
    }

    // Sends act as the admin who configured the invite; a former admin's setting must not keep acting.
    const owner = String(config!.owner_id);
    const permission = await sb.rpc("app_is_admin", { p_actor: owner });
    if (permission.error || permission.data !== true) throw new ApiError(403, "The admin who set up this invite no longer has access. Save the gig's invite again.", "owner_not_admin");

    const result = await applyApplicationUpdate({ userId: owner, isAdmin: true, aliases: [] }, applicationId, {
      status: String(app!.status),
      workerName: decoded!.workerName,
      proposal: { ...(decoded!.proposal ?? {}), whatsappLink: decision.link },
      notificationMode: "auto_whatsapp_invite",
      notificationNote: String(config!.note ?? ""),
    });
    const emailSent = !!(result.mailStatus && "sent" in result.mailStatus && result.mailStatus.sent);
    await finish({ status: "sent", sent_at: new Date().toISOString(), email_sent: emailSent, reason: emailSent ? null : "Saved on the application; the email could not be sent." });
    return "sent" as const;
  } catch (error) {
    const message = (error instanceof ApiError || error instanceof Error ? error.message : "Send failed.").slice(0, 500);
    const permanent = error instanceof ApiError && error.code === "owner_not_admin";
    if (!permanent && attempts < MAX_INVITE_ATTEMPTS) {
      await finish({ status: "queued", due_at: new Date(Date.now() + retryDelayMs(attempts)).toISOString(), reason: message });
      return "retry" as const;
    }
    await finish({ status: "failed", reason: message });
    console.error(JSON.stringify({ event: "whatsapp_invite_failed", applicationId, attempts, message }));
    return "failed" as const;
  }
}

export type DeliverySummary = { sent: number; skipped: number; retrying: number; failed: number };

/** Claims and sends due invites. Safe to run concurrently: each row is leased to exactly one sender. */
export async function deliverDueInvites(opts: { limit?: number; applicationId?: string } = {}): Promise<DeliverySummary> {
  const sb = supabaseAdmin();
  const { data, error } = await sb.rpc("claim_whatsapp_invites", { p_limit: opts.limit ?? 25, p_application: opts.applicationId ?? null });
  databaseError(error);
  const summary: DeliverySummary = { sent: 0, skipped: 0, retrying: 0, failed: 0 };
  for (const row of (data ?? []) as Row[]) {
    const outcome = await sendOne(sb, row);
    if (outcome === "sent") summary.sent += 1;
    else if (outcome === "skipped") summary.skipped += 1;
    else if (outcome === "retry") summary.retrying += 1;
    else summary.failed += 1;
  }
  return summary;
}

/** In-request timer: waits until the invite is due, then sends just that one. The minute job is the fallback. */
export async function deliverWhenDue(applicationId: string, dueAt: Date) {
  await sleep(dueAt.getTime() - Date.now() + 250);
  try {
    await deliverDueInvites({ applicationId, limit: 1 });
  } catch (error) {
    console.error(JSON.stringify({ event: "whatsapp_invite_inline_failed", applicationId, message: error instanceof Error ? error.message : "unknown" }));
  }
}

/**
 * Scheduled entry point (called every minute). Keeps draining for most of the minute, waking for the next due
 * invite, so invites land within seconds of their due time rather than up to a minute late.
 */
export async function runInviteWindow(windowMs = 45_000) {
  const sb = supabaseAdmin();
  const stopAt = Date.now() + windowMs;
  const total: DeliverySummary = { sent: 0, skipped: 0, retrying: 0, failed: 0 };
  let rounds = 0;
  while (Date.now() < stopAt && rounds < 60) {
    rounds += 1;
    const batch = await deliverDueInvites({ limit: 50 });
    total.sent += batch.sent;
    total.skipped += batch.skipped;
    total.retrying += batch.retrying;
    total.failed += batch.failed;
    if (batch.sent + batch.skipped + batch.retrying + batch.failed >= 50) continue;
    const { data: next, error } = await sb
      .from("whatsapp_invite_deliveries")
      .select("due_at")
      .eq("status", "queued")
      .order("due_at")
      .limit(1)
      .maybeSingle();
    databaseError(error);
    if (!next) break;
    const wait = Date.parse(String(next.due_at)) - Date.now();
    if (Date.now() + wait > stopAt) break;
    // Wake at the due time, but re-check at least every 5 s for invites queued meanwhile.
    await sleep(Math.min(Math.max(wait + 100, 250), 5_000));
  }
  return { ok: true, ...total };
}

/** Per-gig delivery counts for the admin panel. */
export async function inviteStats(sb: Sb): Promise<Record<string, AutoInviteStats>> {
  const out: Record<string, AutoInviteStats> = {};
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb
      .from("whatsapp_invite_deliveries")
      .select("gig_id,status,sent_at")
      .gte("created_at", since)
      .range(from, from + 999);
    databaseError(error);
    for (const row of data ?? []) {
      const stats = (out[String(row.gig_id)] ??= { queued: 0, sent: 0, skipped: 0, failed: 0, lastSentAt: null });
      const status = String(row.status);
      if (status === "queued" || status === "sending") stats.queued += 1;
      else if (status === "sent") {
        stats.sent += 1;
        if (row.sent_at && (!stats.lastSentAt || String(row.sent_at) > stats.lastSentAt)) stats.lastSentAt = String(row.sent_at);
      } else if (status === "skipped") stats.skipped += 1;
      else stats.failed += 1;
    }
    if (!data || data.length < 1000) break;
  }
  return out;
}
