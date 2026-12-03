import "server-only";
import {
  CLIENT_TASK_ERRORS, CLIENT_TASK_LIMITS, clientEmailProblem, clientTaskRejectReason, clientTaskRejectionMessage, clientTaskRisk,
  clientTaskSignals, isClientTaskGig, normalizeClientEmail, parseTaskRate, summarizeClientTasks,
  type ClientTask, type ClientTaskSignal, type ClientTaskStatus,
} from "@/lib/clientTasks";
import { findGigHref } from "@/lib/routes";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { emailBaseUrl } from "@/lib/email/send";
import { ApiError, databaseError } from "./errors";
import { loadApplication, notify } from "./accountSetup";
import { decodeWorkerName, type DbRecord, type MailStatus } from "./gigApplications";

/** Where the creator's client list lives on their gig page. */
export const CLIENT_TASKS_ANCHOR = "client-tasks";

const COLUMNS = "id,application_id,gig_id,worker_id,client_email,client_name,proof_url,note,status,reason,review_note,reward_inr,submitted_at,reviewed_at";
type Row = {
  id: string; application_id: string; gig_id: string; worker_id: string; client_email: string; client_name: string | null; proof_url: string | null;
  note: string | null; status: ClientTaskStatus; reason: string | null; review_note: string | null; reward_inr: number | string | null;
  submitted_at: string; reviewed_at: string | null;
};

function toTask(row: Row, { forCreator }: { forCreator: boolean }): ClientTask {
  return {
    id: row.id,
    clientEmail: row.client_email,
    clientName: row.client_name ?? undefined,
    proofUrl: row.proof_url ?? undefined,
    note: row.note ?? undefined,
    status: row.status,
    // The creator reads the reason in words; the team sees the reason id and its own note.
    reason: row.status === "Rejected" ? (forCreator ? clientTaskRejectionMessage(row.reason, row.review_note) || "Not accepted." : row.reason ?? undefined) : undefined,
    reviewNote: forCreator ? undefined : row.review_note ?? undefined,
    rewardINR: row.reward_inr === null ? undefined : Number(row.reward_inr),
    submittedAt: row.submitted_at,
    reviewedAt: row.reviewed_at ?? undefined,
  };
}

/** A database rule broken (duplicate, limit, not approved…) as the message the person should read. */
function ruleError(error: { message?: string } | null): ApiError | null {
  const message = String(error?.message ?? "");
  const code = Object.keys(CLIENT_TASK_ERRORS).find((key) => message.includes(key));
  if (!code) return null;
  return new ApiError(CLIENT_TASK_ERRORS[code].status, CLIENT_TASK_ERRORS[code].message, code);
}

async function ownTaskApplication(actor: { aliases: string[] }, applicationId: string) {
  const loaded = await loadApplication(applicationId);
  if (!actor.aliases.includes(String(loaded.row.worker_code))) throw new ApiError(404, "Application not found.");
  if (!isClientTaskGig(loaded.gig)) throw new ApiError(409, CLIENT_TASK_ERRORS.not_task_gig.message, "not_task_gig");
  return loaded;
}

/** Creator: their clients on this gig, the per-task rate and what's left today. */
export async function listOwnClientTasks(actor: { aliases: string[] }, applicationId: string) {
  const { sb, row, gig } = await ownTaskApplication(actor, applicationId);
  const { data, error } = await sb.from("gig_task_submissions").select(COLUMNS).eq("application_id", String(row.id)).order("submitted_at", { ascending: false }).limit(1000);
  databaseError(error);
  const tasks = ((data ?? []) as Row[]).map((r) => toTask(r, { forCreator: true }));
  const rateINR = parseTaskRate(gig.payout);
  const dayAgo = Date.now() - 86_400_000;
  const sentToday = tasks.filter((t) => Date.parse(t.submittedAt) > dayAgo).length;
  return {
    approved: String(row.status) === "Accepted",
    rateINR,
    tasks,
    summary: summarizeClientTasks(tasks, rateINR),
    limits: { ...CLIENT_TASK_LIMITS, remainingToday: Math.max(0, CLIENT_TASK_LIMITS.perDay - sentToday) },
  };
}

export type ClientTaskEntry = { email: string; name?: string; proofUrl?: string; note?: string };
export type ClientTaskResult = { email: string; ok: boolean; error?: string; code?: string };

/** Creator: send one or more clients. Each is checked on its own, so one duplicate doesn't block the rest. */
export async function submitClientTasks(actor: { userId: string; email?: string | null; aliases: string[] }, applicationId: string, entries: ClientTaskEntry[]) {
  const { sb, row } = await ownTaskApplication(actor, applicationId);
  if (String(row.status) !== "Accepted") throw new ApiError(409, CLIENT_TASK_ERRORS.not_approved.message, "not_approved");
  if (!entries.length) throw new ApiError(400, "Add at least one client email.", "invalid_input");
  if (entries.length > CLIENT_TASK_LIMITS.batch) throw new ApiError(400, `Send up to ${CLIENT_TASK_LIMITS.batch} clients at a time.`, "invalid_input");
  const results: ClientTaskResult[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const email = normalizeClientEmail(entry.email);
    if (seen.has(email)) { results.push({ email, ok: false, code: "already_submitted", error: "Listed twice in this batch." }); continue; }
    seen.add(email);
    const problem = clientEmailProblem(email, actor.email);
    if (problem) { results.push({ email, ok: false, code: "invalid_email", error: problem }); continue; }
    const { error } = await sb.rpc("submit_gig_task", {
      p_worker: actor.userId, p_application: String(row.id), p_email: email,
      p_name: entry.name?.trim() || null, p_proof: entry.proofUrl?.trim() || null, p_note: entry.note?.trim() || null,
      p_daily_limit: CLIENT_TASK_LIMITS.perDay,
    });
    const rule = ruleError(error);
    if (rule) {
      results.push({ email, ok: false, code: rule.code, error: rule.message });
      // The daily limit applies to the rest of the batch too.
      if (rule.code === "daily_limit" || rule.code === "not_approved" || rule.code === "worker_inactive") {
        for (const rest of entries.slice(entries.indexOf(entry) + 1)) results.push({ email: normalizeClientEmail(rest.email), ok: false, code: rule.code, error: rule.message });
        break;
      }
      continue;
    }
    databaseError(error);
    results.push({ email, ok: true });
  }
  return { results, ...(await listOwnClientTasks(actor, applicationId)) };
}

/** Creator: take back a client that hasn't been reviewed yet (a typo, the wrong client). Reviewed ones stay. */
export async function withdrawClientTask(actor: { userId: string; aliases: string[] }, applicationId: string, taskId: string) {
  const { sb, row } = await ownTaskApplication(actor, applicationId);
  // One guarded statement: it only removes the creator's own client while it's still waiting for review.
  const { data, error } = await sb.from("gig_task_submissions").delete()
    .eq("id", taskId).eq("application_id", String(row.id)).eq("worker_id", actor.userId).eq("status", "Pending")
    .select("id");
  databaseError(error);
  if (!data?.length) throw new ApiError(409, CLIENT_TASK_ERRORS.already_reviewed.message, "already_reviewed");
  return listOwnClientTasks(actor, applicationId);
}

export type AdminClientTask = ClientTask & {
  applicationId: string; gigId: string; gigTitle: string; company: string; workerName: string; workerCode: string; creatorEmail?: string;
  signals: ClientTaskSignal[]; risk: "low" | "medium" | "high";
  /** The creator's totals on this gig, for context. */
  creator: { approved: number; rejected: number; pending: number };
};

const STATUS_FILTER = new Set<ClientTaskStatus>(["Pending", "Approved", "Rejected"]);

/** Team: the review queue with authenticity signals, newest first within a status. */
export async function listClientTaskQueue(options: { status?: string | null; gigId?: string | null; limit?: number } = {}) {
  const sb = supabaseAdmin();
  const status = STATUS_FILTER.has(options.status as ClientTaskStatus) ? (options.status as ClientTaskStatus) : "Pending";
  const counts = Object.fromEntries(await Promise.all([...STATUS_FILTER].map(async (s) => {
    let query = sb.from("gig_task_submissions").select("id", { count: "exact", head: true }).eq("status", s);
    if (options.gigId) query = query.eq("gig_id", options.gigId);
    const { count, error } = await query;
    databaseError(error);
    return [s, count ?? 0] as const;
  }))) as Record<ClientTaskStatus, number>;

  let query = sb.from("gig_task_submissions").select(COLUMNS).eq("status", status)
    .order(status === "Pending" ? "submitted_at" : "reviewed_at", { ascending: status === "Pending" }).limit(Math.min(options.limit ?? 300, 500));
  if (options.gigId) query = query.eq("gig_id", options.gigId);
  const { data, error } = await query;
  databaseError(error);
  const rows = (data ?? []) as Row[];

  const applicationIds = [...new Set(rows.map((r) => r.application_id))];
  const gigIds = [...new Set(rows.map((r) => r.gig_id))];
  const workerIds = [...new Set(rows.map((r) => r.worker_id))];
  const clientEmails = [...new Set(rows.map((r) => r.client_email))];
  const none = ["00000000-0000-0000-0000-000000000000"];
  const [apps, gigs, profiles, history, accounts] = await Promise.all([
    sb.from("gig_applications").select("id,worker_code,worker_name").in("id", applicationIds.length ? applicationIds : none),
    sb.from("gigs").select("id,title,company").in("id", gigIds.length ? gigIds : ["__none__"]),
    sb.from("profiles").select("id,email,display_name,worker_code").in("id", workerIds.length ? workerIds : none),
    // Every submission by the same creators on the same gigs: the signals compare a client with its siblings.
    sb.from("gig_task_submissions").select("id,application_id,client_email,status,submitted_at").in("application_id", applicationIds.length ? applicationIds : none).limit(5000),
    sb.from("profiles").select("email").in("email", clientEmails.length ? clientEmails : ["__none__"]),
  ]);
  for (const result of [apps, gigs, profiles, history, accounts]) databaseError(result.error);
  const appById = new Map((apps.data ?? []).map((a) => [String(a.id), a as DbRecord]));
  const gigById = new Map((gigs.data ?? []).map((g) => [String(g.id), g as DbRecord]));
  const profileById = new Map((profiles.data ?? []).map((p) => [String(p.id), p as DbRecord]));
  const reelencerEmails = new Set((accounts.data ?? []).map((p) => String(p.email ?? "").toLowerCase()));
  const siblings = new Map<string, Array<{ id: string; clientEmail: string; status: ClientTaskStatus; submittedAt: string }>>();
  for (const t of (history.data ?? []) as Array<{ id: string; application_id: string; client_email: string; status: ClientTaskStatus; submitted_at: string }>) {
    const list = siblings.get(t.application_id) ?? [];
    list.push({ id: t.id, clientEmail: t.client_email, status: t.status, submittedAt: t.submitted_at });
    siblings.set(t.application_id, list);
  }

  const items: AdminClientTask[] = rows.map((r) => {
    const app = appById.get(r.application_id);
    const gig = gigById.get(r.gig_id);
    const profile = profileById.get(r.worker_id);
    const decoded = decodeWorkerName(app?.worker_name);
    const creatorTasks = siblings.get(r.application_id) ?? [];
    const task = toTask(r, { forCreator: false });
    const creatorEmail = String(profile?.email ?? decoded.workerEmail ?? "") || undefined;
    const signals = clientTaskSignals(task, { creatorEmail, creatorTasks, isReelencerAccount: reelencerEmails.has(r.client_email) });
    return {
      ...task,
      applicationId: r.application_id,
      gigId: r.gig_id,
      gigTitle: String(gig?.title ?? "Gig"),
      company: String(gig?.company ?? ""),
      workerName: String(decoded.workerName ?? profile?.display_name ?? app?.worker_code ?? "Creator"),
      workerCode: String(profile?.worker_code ?? app?.worker_code ?? ""),
      creatorEmail,
      signals,
      risk: clientTaskRisk(signals),
      creator: {
        approved: creatorTasks.filter((t) => t.status === "Approved").length,
        rejected: creatorTasks.filter((t) => t.status === "Rejected").length,
        pending: creatorTasks.filter((t) => t.status === "Pending").length,
      },
    };
  });

  const { data: taskGigs, error: gigError } = await sb.from("gigs").select("id,title,company,gig_type,payout,payout_type").ilike("gig_type", "project").ilike("payout_type", "per task");
  databaseError(gigError);
  return {
    status,
    counts,
    items,
    gigs: (taskGigs ?? []).map((g) => ({ id: String(g.id), title: String(g.title ?? ""), company: String(g.company ?? ""), rateINR: parseTaskRate(g.payout) })),
  };
}

export async function clientTaskSummary() {
  const { count, error } = await supabaseAdmin().from("gig_task_submissions").select("id", { count: "exact", head: true }).eq("status", "Pending");
  databaseError(error);
  return { pending: count ?? 0 };
}

export type ClientTaskReviewResult = { id: string; ok: boolean; status?: ClientTaskStatus; amountINR?: number; error?: string };

/** Team: approve or reject several clients. Each is its own transaction; the creator gets one email per batch. */
export async function reviewClientTasks(actor: { userId: string }, input: { ids: string[]; decision: "Approved" | "Rejected"; reason?: string; note?: string }) {
  const sb = supabaseAdmin();
  const { data, error } = await sb.from("gig_task_submissions").select(COLUMNS).in("id", input.ids);
  databaseError(error);
  const byId = new Map(((data ?? []) as Row[]).map((r) => [r.id, r]));
  const results: ClientTaskReviewResult[] = [];
  for (const id of input.ids) {
    const row = byId.get(id);
    if (!row) { results.push({ id, ok: false, error: "Not found." }); continue; }
    const { data: outcome, error: rpcError } = await sb.rpc("review_gig_task", {
      p_actor: actor.userId, p_id: id, p_decision: input.decision,
      p_reason: input.decision === "Rejected" ? clientTaskRejectReason(input.reason).id : null,
      p_note: input.note?.trim() || null,
    });
    const rule = ruleError(rpcError);
    if (rule) { results.push({ id, ok: false, error: rule.message }); continue; }
    databaseError(rpcError);
    const result = (outcome ?? {}) as { status?: ClientTaskStatus; amountINR?: number | string | null; idempotent?: boolean };
    results.push({ id, ok: true, status: result.status ?? input.decision, amountINR: result.amountINR == null ? undefined : Number(result.amountINR) });
  }

  // One email per creator and gig for the clients that changed in this batch.
  const changed = results.filter((r) => r.ok).map((r) => byId.get(r.id)!).filter((r) => r.status !== input.decision);
  const byApplication = new Map<string, Row[]>();
  for (const row of changed) byApplication.set(row.application_id, [...(byApplication.get(row.application_id) ?? []), row]);
  const mail: MailStatus[] = [];
  for (const [applicationId, list] of byApplication) mail.push(await emailCreator(applicationId, list, input, results));
  return { results, mailStatus: mail };
}

async function emailCreator(applicationId: string, rows: Row[], input: { decision: "Approved" | "Rejected"; reason?: string; note?: string }, results: ClientTaskReviewResult[]): Promise<MailStatus> {
  try {
    const { sb, row, gig } = await loadApplication(applicationId);
    const title = String(gig.title ?? "").trim() || "your gig";
    const href = `${emailBaseUrl()}${findGigHref(String(row.gig_id))}#${CLIENT_TASKS_ANCHOR}`;
    const count = rows.length;
    const list = rows.slice(0, 8).map((r) => r.client_email).join(", ") + (count > 8 ? ` and ${count - 8} more` : "");
    if (input.decision === "Approved") {
      const total = rows.reduce((sum, r) => sum + (results.find((x) => x.id === r.id)?.amountINR ?? 0), 0);
      const amount = `₹${total.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
      return await notify(sb, row as DbRecord, {
        eyebrow: count === 1 ? "Client Approved" : "Clients Approved",
        tone: "success",
        title: `${count} client${count === 1 ? "" : "s"} approved · ${amount} earned`,
        preheader: `${amount} was added to your Reelencer wallet for ${title}.`,
        intro: `The team verified ${count === 1 ? "the client" : `${count} clients`} you sent for ${title}. ${amount} was added to your wallet.`,
        highlights: [{ label: "Approved", value: String(count) }, { label: "Earned", value: amount }],
        sections: [{ label: count === 1 ? "Client" : "Clients", value: list }],
        ctaLabel: "See your clients",
        ctaHref: href,
      });
    }
    const message = clientTaskRejectionMessage(input.reason, input.note);
    return await notify(sb, row as DbRecord, {
      eyebrow: count === 1 ? "Client Not Accepted" : "Clients Not Accepted",
      tone: "warning",
      title: `${count} client${count === 1 ? "" : "s"} not accepted`,
      preheader: `The team couldn't accept ${count === 1 ? "a client" : `${count} clients`} you sent for ${title}.`,
      intro: `The team reviewed ${count === 1 ? "a client" : `${count} clients`} you sent for ${title} and couldn't accept ${count === 1 ? "it" : "them"}, so ${count === 1 ? "it isn't" : "they aren't"} paid.`,
      sections: [{ label: count === 1 ? "Client" : "Clients", value: list }, ...(message ? [{ label: "Why", value: message }] : [])],
      stepsTitle: "Keep earning",
      steps: [
        { title: "Send real sign-ups only", body: "Each client must sign up and onboard with their own email. Fake, temporary and self-referred emails aren't paid." },
        { title: "Attach proof", body: "A screenshot link of the sign-up helps the team approve faster." },
      ],
      ctaLabel: "See your clients",
      ctaHref: href,
    });
  } catch (error) {
    return { sent: false, reason: error instanceof Error ? error.message : "Notification failed." };
  }
}
