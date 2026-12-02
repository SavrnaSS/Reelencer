import "server-only";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { renderBrandEmail, firstName } from "@/lib/email/brandEmail";
import { sendEmail } from "@/lib/email/send";
import { REMOVAL_REASON_IDS, pickFindings, removalNotice } from "@/lib/linkedAccountRemovalCopy";
import { databaseError } from "./errors";
import { recordAccountRemoval } from "./accountSetup";
import { appBaseUrl, resolveNotificationContext } from "./gigApplications";
import { ACCOUNT_SETUP_ANCHOR } from "@/lib/accountSetup";

// Permanent removal of a linked social account (see 202611280005_linked_account_removal.sql). The database does the
// work in one transaction: it refuses while a claim is pending, keeps payout history and wallet credits, and records
// the removal (blocking the handle from being linked again unless the team says otherwise).

export const REMOVAL_REASONS = REMOVAL_REASON_IDS;
export type RemovalReason = (typeof REMOVAL_REASONS)[number];

export type RemovalPreview = {
  accountId: string; handle: string; platform: string; status: string; workerCode: string; gigId: string; gigTitle: string; linkedAt: string;
  reels: number; measurements: number; checkIns: number; claims: number; pendingClaims: number;
  claimsCreditedINR: number; reelCreditsINR: number; otherAccounts: number; previouslyRemoved: number;
  approvedReels: number; rejectedReels: number; waitingReels: number; lastReelAt: string | null;
};

export type RemovedAccount = {
  id: string; accountId: string; handle: string; platform: string; workerCode: string; gigId: string | null; reason: RemovalReason; note: string;
  blockRelink: boolean; reels: number; claims: number; creditedINR: number; removedAt: string; removedBy: string | null; unblockedAt: string | null;
};

export async function removalPreview(actorId: string, accountId: string): Promise<RemovalPreview> {
  const { data, error } = await supabaseAdmin().rpc("linked_account_removal_preview", { p_actor: actorId, p_account: accountId });
  databaseError(error);
  const v = data as Record<string, unknown>;
  const n = (key: string) => Number(v[key] ?? 0);
  const gigId = String(v.gigId ?? "");
  // The title is what the creator recognises; the dialog previews the email with it.
  const gig = gigId ? await supabaseAdmin().from("gigs").select("title").eq("id", gigId).maybeSingle() : null;
  return {
    accountId: String(v.accountId), handle: String(v.handle), platform: String(v.platform), status: String(v.status), workerCode: String(v.workerCode ?? ""),
    gigId, gigTitle: String(gig?.data?.title ?? ""), linkedAt: String(v.linkedAt ?? ""), reels: n("reels"), measurements: n("measurements"), checkIns: n("checkIns"),
    claims: n("claims"), pendingClaims: n("pendingClaims"), claimsCreditedINR: n("claimsCreditedINR"), reelCreditsINR: n("reelCreditsINR"),
    otherAccounts: n("otherAccounts"), previouslyRemoved: n("previouslyRemoved"),
    approvedReels: n("approvedReels"), rejectedReels: n("rejectedReels"), waitingReels: n("waitingReels"), lastReelAt: v.lastReelAt ? String(v.lastReelAt) : null,
  };
}

export type RemovalEmail = { sent: boolean; recipient?: string | null; reason?: string };
export type RemovalOutcome = {
  removalId: string; accountId: string; handle: string; reels: number; measurements: number; checkIns: number; claims: number; creditedINR: number;
  blockRelink: boolean; email: RemovalEmail;
  /** The gig's own account was removed: the creator's gig page offers the setup again for a fresh account. */
  relinkOpened: boolean;
};

type RemoveInput = { accountId: string; confirmHandle: string; reason: RemovalReason; findings?: string[]; note?: string; blockRelink: boolean; notifyCreator?: boolean };

/** The stored note: the findings the team picked, then their own words. */
export function removalNote(reason: RemovalReason, findings: string[] | undefined, note: string | undefined) {
  const picked = pickFindings(reason, findings).map((f) => f.label);
  const own = (note ?? "").trim();
  return [picked.length ? `Findings: ${picked.join("; ")}.` : "", own].filter(Boolean).join(" ").slice(0, 500);
}

/**
 * Removes the account, then (unless the team opted out) emails the creator why, what they keep and how to come back.
 * The removal is already committed when the email goes out, so a mail failure is reported, never thrown.
 */
export async function removeLinkedAccount(actorId: string, input: RemoveInput): Promise<RemovalOutcome> {
  // Read the evidence first: the removal deletes the reels it's based on.
  const sb = supabaseAdmin();
  const preview = input.notifyCreator === false ? null : await removalPreview(actorId, input.accountId).catch(() => null);
  // Which application (and which of its links) this is, read before the row is deleted.
  const { data: link } = await sb.from("linked_social_accounts").select("application_id,request_key").eq("id", input.accountId).maybeSingle();
  const { data, error } = await sb.rpc("remove_linked_account", {
    p_actor: actorId, p_account: input.accountId, p_expected_handle: input.confirmHandle, p_reason: input.reason,
    p_note: removalNote(input.reason, input.findings, input.note), p_block_relink: input.blockRelink,
  });
  databaseError(error);
  const result = data as Omit<RemovalOutcome, "email" | "relinkOpened"> & { platform?: string };
  // The removal is committed; recording it on the application is what reopens the gig's account setup.
  let relinkOpened = false;
  if (link?.application_id) {
    try {
      ({ relinkOpened } = await recordAccountRemoval(actorId, {
        applicationId: String(link.application_id), requestKey: String(link.request_key ?? ""), removalId: result.removalId, handle: result.handle,
        platform: String(result.platform ?? preview?.platform ?? ""), reason: input.reason, blockRelink: input.blockRelink,
      }));
    } catch (cause) {
      console.error(JSON.stringify({ event: "removal_record_failed", removalId: result.removalId, message: cause instanceof Error ? cause.message : "unknown" }));
    }
  }
  const removed = { ...result, relinkOpened };
  if (input.notifyCreator === false) return { ...removed, email: { sent: false, reason: "The team chose not to email the creator." } };
  if (!preview) return { ...removed, email: { sent: false, reason: "The creator couldn't be looked up, so no email was sent." } };
  const email = await emailRemovedCreator({ ...input, removalId: removed.removalId, creditedINR: removed.creditedINR, relinkOnGig: relinkOpened }, preview).catch((cause: unknown) => ({
    sent: false,
    reason: cause instanceof Error ? cause.message : "The email couldn't be sent.",
  }));
  return { ...removed, email };
}

async function emailRemovedCreator(input: RemoveInput & { removalId: string; creditedINR: number; relinkOnGig: boolean }, preview: RemovalPreview): Promise<RemovalEmail> {
  const { to, context } = await resolveNotificationContext(supabaseAdmin(), { worker_code: preview.workerCode, gig_id: preview.gigId });
  if (!to || !context) return { sent: false, recipient: null, reason: "No email address was found for this creator." };
  const notice = removalNotice({
    handle: preview.handle, platform: preview.platform, gigTitle: context.gigTitle, reason: input.reason, findings: input.findings,
    blockRelink: input.blockRelink, creditedINR: input.creditedINR, reels: preview.reels, approvedReels: preview.approvedReels,
    rejectedReels: preview.rejectedReels, linkedAt: preview.linkedAt, relinkOnGig: input.relinkOnGig,
  });
  const site = appBaseUrl();
  const accountsUrl = `${site}/dashboard?section=accounts`;
  const first = firstName(context.recipient);
  const { html, text } = renderBrandEmail({
    siteUrl: site,
    preheader: notice.preheader,
    eyebrow: notice.eyebrow,
    title: notice.title,
    tone: notice.tone,
    greeting: first ? `Hi ${first},` : undefined,
    intro: notice.intro,
    highlights: notice.highlights,
    sections: notice.sections,
    stepsTitle: notice.stepsTitle,
    steps: notice.steps.length ? notice.steps : undefined,
    stepsBeforeCta: true,
    cta: notice.ctaToGig ? { label: notice.ctaLabel, href: `${context.gigUrl}#${ACCOUNT_SETUP_ANCHOR}` } : { label: notice.ctaLabel, href: accountsUrl },
    secondaryCta: notice.ctaToGig ? { label: "Open my accounts", href: accountsUrl } : undefined,
    note: notice.note,
  });
  await sendEmail({ to, subject: notice.subject, html, text, category: "system", idempotencyKey: `account-removal:${input.removalId}` });
  return { sent: true, recipient: to };
}

/** Recent removals, newest first, for the team's history and unblocking. */
export async function listRemovedAccounts(limit = 100): Promise<RemovedAccount[]> {
  const { data, error } = await supabaseAdmin().from("removed_social_accounts").select("*").order("removed_at", { ascending: false }).limit(limit);
  databaseError(error);
  return (data ?? []).map((r) => ({
    id: r.id, accountId: r.account_id, handle: r.handle, platform: r.platform, workerCode: r.worker_code, gigId: r.gig_id, reason: r.reason, note: r.note,
    blockRelink: r.block_relink, reels: r.reels, claims: r.claims, creditedINR: Number(r.credited_inr), removedAt: r.removed_at, removedBy: r.removed_by,
    unblockedAt: r.unblocked_at,
  }));
}

export async function unblockRemovedAccount(actorId: string, removalId: string) {
  const { data, error } = await supabaseAdmin().rpc("unblock_removed_social_account", { p_actor: actorId, p_removal: removalId });
  databaseError(error);
  return data as { removalId: string; blockRelink: false };
}
