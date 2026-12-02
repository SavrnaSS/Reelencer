import "server-only";
import { ACCOUNT_SETUP_ANCHOR, accountPlatformFor, canReadBio, needsRelink, readRemovedAccounts, readStoredAccountSetup, type AccountOwnership } from "@/lib/accountSetup";
import { relinkChecks, relinkRisk, type RelinkCheck, type RelinkRisk } from "@/lib/accountRelinkChecks";
import { removalHeadline } from "@/lib/linkedAccountRemovalCopy";
import { findGigHref } from "@/lib/routes";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { ApiError, databaseError } from "./errors";
import { accountVerifyCode, loadApplication, notify, writeProposal } from "./accountSetup";
import { decodeWorkerName, type DbRecord, type MailStatus } from "./gigApplications";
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
