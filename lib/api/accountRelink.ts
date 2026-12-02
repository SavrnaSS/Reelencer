import "server-only";
import { ACCOUNT_SETUP_ANCHOR, REJECTED_ACCOUNTS_KEPT, accountPlatformFor, canReadBio, needsRelink, readRejectedAccounts, readRemovedAccounts, readStoredAccountSetup, type AccountOwnership, type RejectedAccountRecord } from "@/lib/accountSetup";
import { rejectReason, rejectionMessage } from "@/lib/relinkRejection";
import { relinkChecks, relinkRisk, type RelinkCheck, type RelinkRisk } from "@/lib/accountRelinkChecks";
import { removalHeadline } from "@/lib/linkedAccountRemovalCopy";
import { findGigHref } from "@/lib/routes";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { ApiError, databaseError } from "./errors";
import { accountVerifyCode, loadApplication, notify, writeProposal } from "./accountSetup";
import { decodeWorkerName, encodeWorkerName, type DbRecord, type MailStatus } from "./gigApplications";
import { emailBaseUrl } from "@/lib/email/send";

// The team's queue of replacement accounts: approved Content Posting applications whose gig account was permanently
// removed. Each one is waiting on the creator to link a fresh account, on the team to review the one they linked,
// or recently approved. Reviews themselves go through lib/api/accountSetup.ts (approve, request changes, re-check).

export type RelinkState = "awaiting" | "review" | "changes" | "approved";

export type AdminRelinkItem = {
  applicationId: string;
  gigId: string;
  gigTitle: string;
  company: string;
  platform: string;
  workerCode: string;
  workerName: string | null;
  state: RelinkState;
  removed: { removalId: string; handle: string; reason: string; headline: string; removedAt: string; blockRelink: boolean };
  /** Every handle removed from this gig, oldest first. */
  removedHandles: string[];
  /** Replacement accounts the team already turned down for this gig, oldest first. */
  rejected: Array<{ handle: string; reason: string; message: string; rejectedAt: string }>;
  account: null | {
    handle: string; profileUrl: string; verifyCode: string; ownership?: AccountOwnership; ownershipDetail?: string;
    followers?: number; posts?: number; isPrivate?: boolean; notes?: string; revision: number; submittedAt: string;
    checkedAt?: string; reviewNote?: string; reviewedAt?: string;
  };
  checks: RelinkCheck[];
  risk: RelinkRisk;
  /** When the clock started: the removal while awaiting the creator, the submission once it's with the team. */
  waitingSince: string;
  remindedAt: string | null;
};

/** Approved replacements stay in the queue's "Approved" tab this long. */
const APPROVED_DAYS = 30;
const handleKey = (handle: string) => handle.trim().replace(/^@+/, "").toLowerCase();
const platformKey = (platform: string) => platform.trim().replace(/\s+/g, "").toLowerCase();

export async function listRelinkQueue(): Promise<{ items: AdminRelinkItem[] }> {
  const sb = supabaseAdmin();
  // The proposal is URI-encoded JSON, so its keys stay readable: this narrows the scan to applications with removals.
  const { data, error } = await sb.from("gig_applications").select("id,gig_id,worker_code,worker_name,status").eq("status", "Accepted").ilike("worker_name", "%removedAccounts%").limit(1000);
  databaseError(error);
  const cutoff = Date.now() - APPROVED_DAYS * 86_400_000;

  const drafts = ((data ?? []) as DbRecord[]).flatMap((row) => {
    const decoded = decodeWorkerName(row.worker_name);
    const proposal = decoded.proposal ?? {};
    const primaries = readRemovedAccounts(proposal.removedAccounts).filter((r) => r.primary);
    const latest = primaries.at(-1);
    if (!latest) return [];
    const setup = readStoredAccountSetup(proposal.accountSetup);
    const relink = needsRelink({ status: row.status, proposal });
    let state: RelinkState;
    if (relink) state = !setup ? "awaiting" : setup.status === "ChangesRequested" ? "changes" : "review";
    else if (setup?.status === "Verified" && setup.reviewedAt && Date.parse(setup.reviewedAt) > Date.parse(latest.removedAt) && Date.parse(setup.reviewedAt) > cutoff) state = "approved";
    else return [];
    return [{ row, decoded, proposal, primaries, latest, setup: setup ?? null, state }];
  });
  if (!drafts.length) return { items: [] };

  const gigIds = [...new Set(drafts.map((d) => String(d.row.gig_id)))];
  const workerCodes = [...new Set(drafts.map((d) => String(d.row.worker_code)))];
  const accounts = drafts.flatMap((d) => (d.setup ? [{ app: String(d.row.id), handle: d.setup.handle, platform: d.setup.platform }] : []));
  const handles = [...new Set(accounts.flatMap((a) => [a.handle, handleKey(a.handle)]))];
  const [gigs, workers, linked, blocked] = await Promise.all([
    sb.from("gigs").select("id,title,company,platform").in("id", gigIds),
    sb.from("workers").select("id,name").in("id", workerCodes),
    handles.length ? sb.from("linked_social_accounts").select("application_id,handle,platform").in("handle", handles) : Promise.resolve({ data: [], error: null }),
    handles.length ? sb.from("removed_social_accounts").select("handle_key,platform_key").eq("block_relink", true).in("handle_key", [...new Set(handles.map(handleKey))]) : Promise.resolve({ data: [], error: null }),
  ]);
  databaseError(gigs.error);
  const gigById = new Map((gigs.data ?? []).map((g: DbRecord) => [String(g.id), g]));
  const nameByCode = new Map((workers.data ?? []).map((w: DbRecord) => [String(w.id), String(w.name ?? "").trim() || null]));
  const linkedRows = (linked.data ?? []) as DbRecord[];
  const blockedRows = (blocked.data ?? []) as DbRecord[];

  const items = drafts.map(({ row, decoded, proposal, primaries, latest, setup, state }): AdminRelinkItem => {
    const gig = gigById.get(String(row.gig_id));
    const gigTitle = String(gig?.title ?? row.gig_id);
    const applicationId = String(row.id);
    const checks = setup
      ? relinkChecks({
          handle: setup.handle,
          ownership: setup.ownership,
          isPrivate: setup.isPrivate,
          posts: setup.posts,
          followers: setup.followers,
          removedHandles: primaries.map((r) => r.handle),
          linkedElsewhere: linkedRows.some((l) => handleKey(String(l.handle)) === handleKey(setup.handle) && platformKey(String(l.platform)) === platformKey(setup.platform) && String(l.application_id) !== applicationId),
          // Once approved, a block can only be an older removal of the same handle elsewhere; not this account's state.
          blocked: state !== "approved" && blockedRows.some((b) => String(b.handle_key) === handleKey(setup.handle) && String(b.platform_key) === platformKey(setup.platform)),
        })
      : [];
    return {
      applicationId,
      gigId: String(row.gig_id),
      gigTitle,
      company: String(gig?.company ?? ""),
      platform: accountPlatformFor(String(gig?.platform ?? latest.platform)).label,
      workerCode: String(row.worker_code),
      workerName: nameByCode.get(String(row.worker_code)) ?? decoded.workerName ?? null,
      state,
      removed: { removalId: latest.removalId, handle: latest.handle, reason: latest.reason, headline: removalHeadline(latest.reason, latest.handle, gigTitle), removedAt: latest.removedAt, blockRelink: latest.blockRelink },
      removedHandles: primaries.map((r) => r.handle),
      rejected: readRejectedAccounts(proposal.rejectedAccounts).map(({ handle, reason, message, rejectedAt }) => ({ handle, reason, message, rejectedAt })),
      account: setup
        ? {
            handle: setup.handle, profileUrl: setup.profileUrl, verifyCode: setup.verifyCode ?? accountVerifyCode(applicationId), ownership: setup.ownership,
            ownershipDetail: setup.ownershipDetail, followers: setup.followers, posts: setup.posts, isPrivate: setup.isPrivate, notes: setup.notes,
            revision: setup.revision, submittedAt: setup.submittedAt, checkedAt: setup.checkedAt, reviewNote: setup.reviewNote, reviewedAt: setup.reviewedAt,
          }
        : null,
      checks,
      risk: setup ? relinkRisk(checks) : "unknown",
      waitingSince: state === "awaiting" ? latest.removedAt : state === "approved" ? setup?.reviewedAt ?? latest.removedAt : setup?.submittedAt ?? latest.removedAt,
      remindedAt: proposal.relinkRemindedAt ?? null,
    };
  });
  return { items };
}

/** One reminder a day at most, so a creator is nudged, never spammed. */
export const RELINK_REMINDER_HOURS = 24;

/** Emails a creator who hasn't linked a replacement account yet (or hasn't made the change the team asked for). */
export async function remindRelink(actor: { userId: string }, applicationId: string): Promise<{ remindedAt: string; mailStatus: MailStatus }> {
  const { sb, row, gig } = await loadApplication(applicationId);
  const decoded = decodeWorkerName(row.worker_name);
  const proposal = decoded.proposal ?? {};
  if (!needsRelink({ status: row.status, proposal })) throw new ApiError(409, "This creator isn't waiting to link a new account.");
  const setup = readStoredAccountSetup(proposal.accountSetup);
  if (setup && setup.status !== "ChangesRequested") throw new ApiError(409, "The creator already sent a new account. Review it instead.");
  const last = proposal.relinkRemindedAt ? Date.parse(proposal.relinkRemindedAt) : 0;
  const wait = last + RELINK_REMINDER_HOURS * 3_600_000 - Date.now();
  if (wait > 0) throw new ApiError(429, `A reminder went out ${Math.max(1, Math.round((Date.now() - last) / 3_600_000))}h ago. Try again in ${Math.ceil(wait / 3_600_000)}h.`, "cooldown");

  const removed = readRemovedAccounts(proposal.removedAccounts).filter((r) => r.primary).at(-1);
  const title = String(gig.title ?? "").trim() || "your gig";
  const platform = accountPlatformFor(String(gig.platform ?? ""));
  const code = accountVerifyCode(String(row.id));
  const remindedAt = new Date().toISOString();
  const data = await writeProposal(sb, actor.userId, row, { ...proposal, relinkRemindedAt: remindedAt });
  const mailStatus = await notify(sb, data, setup
    ? {
        eyebrow: "Reminder",
        tone: "warning",
        subject: `${title}: your new account needs a change`,
        title: `Update @${setup.handle} to keep working`,
        intro: `The team asked for a change to @${setup.handle} before it can replace @${removed?.handle ?? "your previous account"} on ${title}. Once it's fixed, your reels are tracked and paid again.`,
        sections: setup.reviewNote ? [{ label: "What to change", value: setup.reviewNote }] : [],
        ctaLabel: "Update my account",
        ctaHref: `${emailBaseUrl()}${findGigHref(String(row.gig_id))}#${ACCOUNT_SETUP_ANCHOR}`,
      }
    : {
        eyebrow: "Reminder",
        tone: "neutral",
        subject: `${title}: link a new account to keep earning`,
        title: "You're still approved. Link a new account",
        intro: `${removed ? `${removalHeadline(removed.reason, removed.handle, title)} ` : ""}Your approval for ${title} stays in place: link a fresh ${platform.label} account, dedicated to this gig's content, to keep earning.`,
        code: { label: "Your profile code", value: code, hint: "Add it anywhere in the new account's bio." },
        stepsTitle: "About 5 minutes",
        stepsBeforeCta: true,
        steps: [
          { title: "Use a dedicated account", body: `Only gig content on it: no personal posts, reposts or unrelated reels.${removed?.blockRelink ? ` @${removed.handle} can't be linked again.` : ""}` },
          { title: "Add the code to the bio", body: `Paste ${code} anywhere in the ${platform.label} bio and save.` },
          { title: "Enter the username", body: `Open ${title} on your dashboard and enter it under Account setup. ${canReadBio(platform) ? "We spot the code on our own." : "The team checks the code."}` },
        ],
        ctaLabel: "Link a new account",
        ctaHref: `${emailBaseUrl()}${findGigHref(String(row.gig_id))}#${ACCOUNT_SETUP_ANCHOR}`,
      });
  return { remindedAt, mailStatus };
}

/** Cheap count for the admin badge: replacement accounts a creator linked that wait on the team (one query). */
export async function relinkReviewCount(): Promise<number> {
  const sb = supabaseAdmin();
  const { data, error } = await sb.from("gig_applications").select("status,worker_name").eq("status", "Accepted").ilike("worker_name", "%removedAccounts%").limit(1000);
  if (error) return 0;
  return ((data ?? []) as DbRecord[]).filter((row) => {
    const proposal = decodeWorkerName(row.worker_name).proposal ?? {};
    if (!needsRelink({ status: row.status, proposal })) return false;
    const setup = readStoredAccountSetup(proposal.accountSetup);
    return !!setup && setup.status !== "ChangesRequested";
  }).length;
}

/**
 * Admin turns down the replacement account a creator linked. They stay approved: the setup clears so the gig page asks
 * for a different account, and the rejected handle is refused for this gig from then on.
 */
export async function rejectRelinkedAccount(actor: { userId: string }, applicationId: string, input: { reason: string; note?: string }) {
  const { sb, row, gig } = await loadApplication(applicationId);
  const decoded = decodeWorkerName(row.worker_name);
  const proposal = decoded.proposal ?? {};
  if (!needsRelink({ status: row.status, proposal })) throw new ApiError(409, "This application isn't waiting for a new account.");
  const setup = readStoredAccountSetup(proposal.accountSetup);
  if (!setup) throw new ApiError(409, "The creator hasn't linked a new account yet.");
  const message = rejectionMessage(input.reason, input.note);
  if (!message) throw new ApiError(400, "Tell the creator why the account wasn't accepted.", "invalid_input");
  const now = new Date().toISOString();
  const record: RejectedAccountRecord = { handle: setup.handle, platform: setup.platform, reason: rejectReason(input.reason).id, message, rejectedAt: now };
  const next = { ...proposal, rejectedAccounts: [...readRejectedAccounts(proposal.rejectedAccounts), record].slice(-REJECTED_ACCOUNTS_KEPT) };
  delete next.accountSetup;
  const data = await writeProposal(sb, actor.userId, row, next);
  const title = String(gig.title ?? "").trim() || "your gig";
  const platform = accountPlatformFor(String(gig.platform ?? setup.platform));
  const code = accountVerifyCode(String(row.id));
  const removed = readRemovedAccounts(proposal.removedAccounts).filter((r) => r.primary).at(-1);
  const mailStatus = await notify(sb, data, {
    eyebrow: "New Account Not Accepted",
    tone: "warning",
    title: `@${setup.handle} wasn't accepted`,
    preheader: `You're still approved for ${title}. Link a different ${platform.label} account to keep earning.`,
    intro: `The team reviewed @${setup.handle}, the account you linked to replace ${removed ? `@${removed.handle}` : "your previous account"} on ${title}, and couldn't accept it. Your approval for the gig stays in place.`,
    highlights: [
      { label: "Account", value: `@${setup.handle}` },
      { label: "Status", value: "Not accepted" },
      { label: "Your approval", value: "Still active" },
    ],
    sections: [{ label: "Why", value: message }],
    code: { label: "Your profile code", value: code, hint: "Add it anywhere in the new account's bio." },
    stepsTitle: "Link a different account",
    stepsBeforeCta: true,
    steps: [
      { title: "Use a different, dedicated account", body: `Only gig content on it. @${setup.handle} can't be sent again for this gig.` },
      { title: "Add the code to the bio", body: `Paste ${code} anywhere in the ${platform.label} bio and save.` },
      { title: "Enter the username", body: `Open ${title} on your dashboard and enter it under Account setup.` },
    ],
    ctaLabel: "Link a different account",
    ctaHref: `${emailBaseUrl()}${findGigHref(String(row.gig_id))}#${ACCOUNT_SETUP_ANCHOR}`,
  });
  return { rejected: setup.handle, mailStatus };
}

/**
 * Admin ends a creator's approval for the gig: the application is rejected, the same decision as rejecting it from
 * Applications, with an email that says why. Used when replacements keep failing or none is linked.
 */
export async function endRelinkApproval(actor: { userId: string }, applicationId: string, input: { reason: string; note?: string }) {
  const { sb, row, gig } = await loadApplication(applicationId);
  const decoded = decodeWorkerName(row.worker_name);
  const proposal = decoded.proposal ?? {};
  if (String(row.status) !== "Accepted" || !needsRelink({ status: row.status, proposal })) throw new ApiError(409, "This creator isn't waiting on a replacement account.");
  const message = rejectionMessage(input.reason, input.note);
  if (!message) throw new ApiError(400, "Tell the creator why their approval ended.", "invalid_input");
  const now = new Date().toISOString();
  const next = { ...proposal, adminNote: message, reviewStatus: "Rejected" as const, reviewedAt: now };
  const encoded = encodeWorkerName(decoded.workerName, next, { workerEmail: decoded.workerEmail, workerUserId: decoded.workerUserId });
  // The same transactional function the Applications decision uses: compare-and-set, status and proposal together.
  const { data, error } = await sb.rpc("update_gig_application", { p_actor: actor.userId, p_id: String(row.id), p_expected: row, p_name: encoded, p_status: "Rejected" });
  databaseError(error);
  const title = String(gig.title ?? "").trim() || "this gig";
  const mailStatus = await notify(sb, data as DbRecord, {
    eyebrow: "Gig Approval Ended",
    tone: "closed",
    title: `Your approval for ${title} has ended`,
    preheader: "The team closed your place on this gig. Your wallet and past payouts aren't affected.",
    intro: `After your linked account was removed, the team reviewed your place on ${title} and has closed it.`,
    highlights: [
      { label: "Gig", value: title },
      { label: "Status", value: "Approval ended" },
    ],
    sections: [
      { label: "Why", value: message },
      { label: "Your earnings", value: "Your wallet, past payouts and earnings claims aren't affected." },
      { label: "Next time", value: "Use an account dedicated only to gig content and follow each brief's norms for every reel." },
    ],
    ctaLabel: "Find new gigs",
    ctaHref: `${emailBaseUrl()}/dashboard?section=find`,
  });
  return { ended: true, mailStatus };
}
