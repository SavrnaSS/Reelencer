import "server-only";
import { ACCOUNT_REQUEST_LIMITS, makeVerifyCode } from "@/lib/accountRequests";
import {
  ACCOUNT_SETUP_ANCHOR,
  REMOVED_ACCOUNTS_KEPT,
  accountOwnershipDetail,
  blockedRemovedHandle,
  needsRelink,
  planRemovalRecords,
  readRemovedAccounts,
  syncRemovalBlocks,
  removedHandleMessage,
  rejectedHandle,
  rejectedHandleMessage,
  accountPlatformFor,
  canReadBio,
  isContentPostingType,
  instructionLines,
  normalizeHandle,
  parseAccountInstructions,
  payoutPhrase,
  readStoredAccountSetup,
  redactProposal,
  validateAccountOwnership,
  type AccountOwnershipInput,
  type RemovedAccountRecord,
  type StoredAccountSetup,
} from "@/lib/accountSetup";
import { assertInstagramUsernameAvailable, updateApplicationAccount } from "@/lib/api/socialLink";
import { ApiError, databaseError } from "@/lib/api/errors";
import { localRateLimit } from "@/lib/api/rateLimit";
import {
  decodeWorkerName,
  encodeWorkerName,
  resolveNotificationContext,
  sendLifecycleNotification,
  type DbRecord,
  type MailStatus,
  type ProposalPayload,
} from "@/lib/api/gigApplications";
import { readInstagramAccountOwnership } from "@/lib/api/accountOwnershipReader";
import { emailBaseUrl } from "@/lib/email/send";
import { decryptSecretText, deriveSecretBytes } from "@/lib/secretCrypto";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { classifySyncError, ProfileNotFoundError, SocialSyncError } from "@/lib/socialSyncSchedule";

export function decodePublicWorkerName(raw: unknown) {
  const decoded = decodeWorkerName(raw);
  return decoded.proposal ? { ...decoded, proposal: redactProposal(decoded.proposal) } : decoded;
}

const toApplication = (row: DbRecord) => ({
  ...decodePublicWorkerName(row.worker_name),
  id: String(row.id),
  gigId: String(row.gig_id),
  workerId: String(row.worker_code),
  status: row.status,
  appliedAt: row.applied_at,
  decidedAt: row.decided_at ?? undefined,
});

export async function loadApplication(id: string) {
  const sb = supabaseAdmin();
  const { data: row, error } = await sb.from("gig_applications").select("*").eq("id", id).maybeSingle();
  databaseError(error);
  if (!row) throw new ApiError(404, "Application not found.");
  const { data: gig, error: gigError } = await sb.from("gigs").select("id,title,company,platform,gig_type,payout,payout_type").eq("id", String(row.gig_id)).maybeSingle();
  databaseError(gigError);
  if (!gig) throw new ApiError(404, "Gig not found.");
  return { sb, row: row as DbRecord, gig: gig as DbRecord };
}

export async function writeProposal(sb: ReturnType<typeof supabaseAdmin>, actorId: string, row: DbRecord, proposal: ProposalPayload, accountAction?: "check" | "link") {
  const previous = decodeWorkerName(row.worker_name);
  const encoded = encodeWorkerName(previous.workerName, proposal, { workerEmail: previous.workerEmail, workerUserId: previous.workerUserId });
  // Same transactional function as every other application change: it re-checks ownership and that nothing changed.
  const update = { p_actor: actorId, p_id: String(row.id), p_expected: row, p_name: encoded, p_status: row.status };
  const { data, error } = await (accountAction && proposal.accountSetup
    ? updateApplicationAccount(sb, update, proposal.accountSetup, accountAction === "link")
    : sb.rpc("update_gig_application", update));
  databaseError(error);
  return data as DbRecord;
}

export async function notify(sb: ReturnType<typeof supabaseAdmin>, row: DbRecord, config: Parameters<typeof sendLifecycleNotification>[2]): Promise<MailStatus> {
  try {
    const { to, context } = await resolveNotificationContext(sb, row);
    return await sendLifecycleNotification(to, context, config);
  } catch (error) {
    return { sent: false, reason: error instanceof Error ? error.message : "Notification failed." };
  }
}

/** The application's ownership code: derived, not stored, so the creator sees it before submitting anything. */
export function accountVerifyCode(applicationId: string) {
  const bytes = deriveSecretBytes(`account-setup:${applicationId}`);
  return makeVerifyCode((n) => bytes.subarray(0, n));
}

/** Creator-only: the code to put in the bio, shown while they set the account up. */
export async function getAccountVerifyCode(actor: { aliases: string[] }, applicationId: string) {
  const { row, gig } = await loadApplication(applicationId);
  if (!actor.aliases.includes(String(row.worker_code))) throw new ApiError(404, "Application not found.");
  if (!isContentPostingType(String(gig.gig_type ?? ""))) throw new ApiError(409, "This gig doesn't need an account setup.");
  return { verifyCode: accountVerifyCode(String(row.id)) };
}

type OwnershipFields = Pick<StoredAccountSetup, "ownership" | "ownershipDetail" | "biography" | "ownershipSource" | "ownershipError" | "checkedAt" | "ownershipRetryAt" | "followers" | "posts" | "isPrivate">;

/** Reads the public bio for the code. Never throws: a failed read is recorded so the team can check by hand. */
async function readOwnership(platformName: string, handle: string, code: string, forceRefresh = false): Promise<OwnershipFields> {
  const platform = accountPlatformFor(platformName);
  const checkedAt = new Date().toISOString();
  if (!canReadBio(platform)) return { ownership: "manual", ownershipDetail: `The reviewer will look for ${code} in the bio when they open the profile.`, checkedAt, ownershipRetryAt: undefined };
  try {
    const profile = await readInstagramAccountOwnership(handle, code, { forceRefresh });
    const stats = { followers: profile.followers, posts: profile.posts, isPrivate: profile.isPrivate, biography: profile.biography, ownershipSource: profile.source, ownershipError: undefined, ownershipRetryAt: undefined };
    const readAt = profile.readAt ?? new Date().toISOString();
    if (profile.codeFound) return { ...stats, ownership: "found", ownershipDetail: `${code} found in the bio.`, checkedAt: readAt };
    return {
      ...stats,
      ownership: "missing",
      ownershipDetail: profile.isPrivate ? `The account is private. Keep ${code} in the bio and make the profile public before verification.`
        : profile.biography?.trim() ? `${code} isn't in the bio yet.` : `Instagram returned an empty bio. Add ${code} to the bio and save it, then check again.`,
      checkedAt: readAt,
    };
  } catch (error) {
    const ownershipError = classifySyncError(error);
    return {
      ownership: "unreadable",
      biography: undefined,
      ownershipSource: undefined,
      ownershipError,
      ownershipDetail: accountOwnershipDetail({ handle, ownership: "unreadable", ownershipError }),
      checkedAt: new Date().toISOString(),
      ownershipRetryAt: new Date(Date.now() + (unreadablePreview(handle, error).retryAfterSeconds ?? 60) * 1000).toISOString(),
    };
  }
}

export type AccountPreview = (
  | { state: "manual" }
  | { state: "not_found"; handle: string }
  | { state: "unreadable"; handle: string }
  | { state: "found"; handle: string; codeFound: boolean; isPrivate?: boolean; followers?: number; posts?: number }
) & { checkedAt?: string; retryAfterSeconds?: number; reason?: string };

const previewCache = new Map<string, { expiresAt: number; value: AccountPreview }>();
const previewInFlight = new Map<string, Promise<AccountPreview>>();
const PREVIEW_CACHE_MS = 10_000;

function previewFromCache(cached: { expiresAt: number; value: AccountPreview }): AccountPreview {
  return cached.value.state === "unreadable" || cached.value.state === "not_found"
    ? { ...cached.value, retryAfterSeconds: Math.max(1, Math.ceil((cached.expiresAt - Date.now()) / 1000)) }
    : cached.value;
}

function unreadablePreview(handle: string, error: unknown): AccountPreview {
  const message = error instanceof Error ? error.message : "";
  const code = error instanceof SocialSyncError ? error.code : "";
  const reason = code === "rate_limited" ? "rate_limited"
    : code === "login_required" || /redirect|login|403|401/i.test(message) ? "access_limited"
      : code === "timeout" || /timeout|timed out|reached|respond|abort/i.test(message) ? "timeout" : "bio_unavailable";
  const providerRetry = error instanceof SocialSyncError && Number.isFinite(error.retryAfterMs) ? Math.min(86_400, Math.max(0, Math.ceil(error.retryAfterMs / 1000))) : 0;
  return { state: "unreadable", handle, reason, retryAfterSeconds: Math.max(providerRetry, reason === "rate_limited" || reason === "access_limited" ? 60 : 30) };
}

/**
 * Creator-only live lookup while filling in the form: does the account exist, and is the code in its bio yet?
 * Read-only (nothing is stored), throttled per creator and briefly cached per handle so typing and the form's
 * re-checks never hammer the platform.
 */
export async function previewAccountOwnership(actor: { userId: string; aliases: string[] }, applicationId: string, rawHandle: string): Promise<AccountPreview> {
  const { sb, row, gig } = await loadApplication(applicationId);
  if (!actor.aliases.includes(String(row.worker_code))) throw new ApiError(404, "Application not found.");
  if (!isContentPostingType(String(gig.gig_type ?? ""))) throw new ApiError(409, "This gig doesn't need an account setup.");
  const platform = accountPlatformFor(String(gig.platform ?? ""));
  if (!canReadBio(platform)) return { state: "manual" };
  const handle = normalizeHandle(rawHandle, platform);
  if (!handle || !platform.handleRule.test(handle)) throw new ApiError(400, "Enter a valid username.", "invalid_input");
  await assertInstagramUsernameAvailable(sb, applicationId, platform.label, handle);
  // Say so while they type, not only when they send it.
  if (rejectedHandle(decodeWorkerName(row.worker_name).proposal?.rejectedAccounts, handle, platform.label)) throw new ApiError(409, rejectedHandleMessage(handle), "account_rejected");
  const code = accountVerifyCode(String(row.id));
  const key = `${row.id}:${handle.toLowerCase()}:${code}`;
  const cached = previewCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return previewFromCache(cached);
  const pending = previewInFlight.get(key);
  if (pending) return pending;
  localRateLimit(`account-preview:${actor.userId}`, 15);
  const lookup = (async () => {
    let value: AccountPreview;
    try {
      const profile = await readInstagramAccountOwnership(handle, code);
      value = { state: "found", handle, codeFound: !!profile.codeFound, isPrivate: profile.isPrivate, followers: profile.followers, posts: profile.posts, checkedAt: profile.readAt };
    } catch (error) {
      value = error instanceof ProfileNotFoundError ? { state: "not_found", handle, retryAfterSeconds: 60 } : unreadablePreview(handle, error);
    }
    value = { ...value, checkedAt: value.checkedAt ?? new Date().toISOString() };
    const ttl = value.state === "unreadable" || value.state === "not_found" ? (value.retryAfterSeconds ?? 30) * 1000 : PREVIEW_CACHE_MS;
    if (previewCache.size > 2000) previewCache.clear();
    previewCache.set(key, { expiresAt: Date.now() + ttl, value });
    return value;
  })();
  previewInFlight.set(key, lookup);
  try { return await lookup; }
  finally { if (previewInFlight.get(key) === lookup) previewInFlight.delete(key); }
}

/** The email sent the first time the code is found in the bio: ownership is proven, the team review is next. */
function ownershipConfirmedMail(setup: StoredAccountSetup, gig: DbRecord): Parameters<typeof sendLifecycleNotification>[2] {
  const platform = accountPlatformFor(setup.platform);
  const company = String(gig.company ?? "").trim() || "the brand";
  const pay = payoutPhrase(String(gig.payout ?? ""), String(gig.payout_type ?? ""));
  const code = setup.verifyCode ?? "the code";
  return {
    eyebrow: "Account Verified",
    tone: "success",
    illustration: "verified",
    title: `@${setup.handle} is verified`,
    preheader: `We found ${code} in your ${platform.label} bio. Your account is now with ${company} for review.`,
    intro: `We found ${code} in the bio of @${setup.handle}, so we know the account is yours. It's now with ${company} for a final review.`,
    highlights: [
      { label: "Account", value: `@${setup.handle}` },
      { label: "Ownership", value: "Confirmed" },
      ...(pay ? [{ label: "You'll earn", value: pay }] : []),
    ],
    steps: [
      { title: "Team review", body: "The team checks the profile against the brief. You'll get an email with the decision." },
      { title: "Start posting", body: `Once approved, post ${company}'s reels on @${setup.handle}. Earnings go to your Reelencer wallet.` },
      { title: "Remove the code", body: `After approval you can take ${code} out of the bio.` },
    ],
    sections: [{ label: "Until then", value: "Keep the code in the bio, don't post on the account and don't change its username." }],
    ctaLabel: "View application",
    ...(setup.profileUrl ? { secondaryCtaLabel: `Open @${setup.handle}`, secondaryCtaHref: setup.profileUrl } : {}),
  };
}

/**
 * The email a creator gets right after applying to a Content Posting gig: their bio code and how to set up, link
 * and submit the account, personalised with the gig, the brand's own setup brief and the pay.
 */
export function contentPostingSetupMail(input: {
  applicationId: string;
  gig: DbRecord;
  gigUrl: string;
}): Parameters<typeof sendLifecycleNotification>[2] {
  const { gig } = input;
  const platform = accountPlatformFor(String(gig.platform ?? ""));
  const readable = canReadBio(platform);
  const code = accountVerifyCode(input.applicationId);
  const title = String(gig.title ?? "").trim() || "your gig";
  const company = String(gig.company ?? "").trim() || "the brand";
  const pay = payoutPhrase(String(gig.payout ?? ""), String(gig.payout_type ?? ""));
  const brief = instructionLines(parseAccountInstructions(gig.requirements));
  // The platform's how-to without its closing "don't post yet" line, which is said once below.
  const prepare = platform.steps.slice(0, -1).join(" ");
  const bioWhere = platform.id === "instagram" ? "In the Instagram app, tap Edit profile, then Bio" : platform.id === "youtube" ? "In YouTube Studio, open Customisation, then Description" : `Open your ${platform.label} profile settings`;
  // Worded as a plain transactional message (no "verify your account" or money-making phrasing, no links outside
  // Reelencer) so inbox filters don't mistake a code plus an account link for phishing.
  return {
    eyebrow: "Next Step",
    subject: `${title}: your next step`,
    tone: "neutral",
    illustration: "welcome",
    title: "Add your profile code to get started",
    preheader: `Add ${code} to your ${platform.label} bio, then share your username on the gig page. About 3 minutes.`,
    intro: `Thanks for applying to ${title} with ${company}. The next step is to connect the ${platform.label} profile you'll post from. It takes about 3 minutes: add the code below to your bio, then share your username on the gig page.`,
    code: { label: "Your profile code", value: code, hint: "Only for this gig. Add it anywhere in your bio, exactly as shown." },
    highlights: [
      { label: "Gig", value: title },
      { label: "Platform", value: platform.label },
      ...(pay ? [{ label: "Rate", value: pay }] : []),
    ],
    stepsTitle: "How to finish setup",
    stepsBeforeCta: true,
    steps: [
      { title: `Prepare your ${platform.label} profile`, body: prepare },
      { title: "Add the code to your bio", body: `${bioWhere}. Add ${code} anywhere and save. Your current bio text can stay.` },
      { title: "Share your username", body: `Open ${title} on your Reelencer dashboard. Under Account setup, enter your @username and tap Submit.` },
      readable
        ? { title: "We confirm it", body: "We check your public bio and email you once the code shows up. The team then reviews the profile." }
        : { title: "The team confirms it", body: "A reviewer opens the profile, looks for the code and emails you the outcome." },
    ],
    sections: [
      ...(brief.length ? [{ label: `From ${company}'s brief`, value: brief.map((line) => `• ${line}`).join("\n") }] : []),
      { label: "Good to know", value: "Keep the profile public and the code in your bio until the team approves it. Please wait for approval before posting the gig's reels, and keep the same username." },
    ],
    ctaLabel: "Open account setup",
    ctaHref: `${input.gigUrl}#${ACCOUNT_SETUP_ANCHOR}`,
    ctaNote: "Opens your gig page on Reelencer",
    footer: `You're receiving this because you applied to ${title} on Reelencer. Your code and setup progress are always on the gig page.`,
  };
}

/** Sends the setup email for a fresh Content Posting application. Never throws. */
export async function sendContentPostingSetupMail(sb: ReturnType<typeof supabaseAdmin>, row: DbRecord): Promise<MailStatus> {
  try {
    const { data: gig, error } = await sb.from("gigs").select("id,title,company,platform,gig_type,payout,payout_type,requirements").eq("id", String(row.gig_id)).maybeSingle();
    if (error || !gig) return { sent: false, reason: "The gig could not be loaded for the setup email." };
    const { to, context } = await resolveNotificationContext(sb, row);
    if (!context) return { sent: false, recipient: to, reason: "No recipient email was found for this application." };
    return await sendLifecycleNotification(to, context, contentPostingSetupMail({ applicationId: String(row.id), gig: gig as DbRecord, gigUrl: context.gigUrl }));
  } catch (error) {
    return { sent: false, reason: error instanceof Error ? error.message : "Notification failed." };
  }
}

/** Creator submits (or resubmits after a change request) the account they made, with the code in its bio. */
export async function submitAccountSetup(actor: { userId: string; aliases: string[] }, applicationId: string, input: AccountOwnershipInput) {
  const { sb, row, gig } = await loadApplication(applicationId);
  if (!actor.aliases.includes(String(row.worker_code))) throw new ApiError(404, "Application not found.");
  if (!isContentPostingType(String(gig.gig_type ?? ""))) throw new ApiError(409, "This gig doesn't need an account setup.");
  if (row.status === "Rejected") throw new ApiError(409, "This application is closed.");
  const decoded = decodeWorkerName(row.worker_name);
  const previous = readStoredAccountSetup(decoded.proposal?.accountSetup);
  // After the team removed the gig's account, an approved application takes a fresh one, the same way as before.
  const relinking = needsRelink({ status: row.status, proposal: decoded.proposal });
  if (previous?.status === "Verified" || (row.status === "Accepted" && !relinking)) throw new ApiError(409, "This account has already been verified.");

  const platform = accountPlatformFor(String(gig.platform ?? ""));
  const firstError = Object.values(validateAccountOwnership(input, platform))[0];
  if (firstError) throw new ApiError(400, firstError, "invalid_input");

  const handle = normalizeHandle(input.handle, platform);
  await assertInstagramUsernameAvailable(sb, applicationId, platform.label, handle);
  if (blockedRemovedHandle(decoded.proposal?.removedAccounts, handle, platform.label) || (await isRemovedAndBlocked(sb, platform.label, handle)))
    throw new ApiError(409, removedHandleMessage(handle), "account_removed");
  if (rejectedHandle(decoded.proposal?.rejectedAccounts, handle, platform.label)) throw new ApiError(409, rejectedHandleMessage(handle), "account_rejected");
  const verifyCode = accountVerifyCode(String(row.id));
  const now = new Date().toISOString();
  // Login details from an older password-based submission only stay with the same account.
  const sameAccount = previous?.handle.toLowerCase() === handle.toLowerCase();
  const setup: StoredAccountSetup = {
    platform: platform.label,
    handle,
    profileUrl: input.profileUrl.trim(),
    email: sameAccount ? previous.email : "",
    phone: sameAccount ? previous.phone : undefined,
    passwordEnc: sameAccount ? previous.passwordEnc : undefined,
    notes: input.notes?.trim() || undefined,
    verifyCode,
    ...(await readOwnership(platform.label, handle, verifyCode)),
    status: "Submitted",
    // Edits while still waiting keep the revision; answering a change request starts a new one.
    revision: previous ? previous.revision + (previous.status === "ChangesRequested" ? 1 : 0) : 1,
    submittedAt: now,
  };
  const data = await writeProposal(sb, actor.userId, row, { ...(decoded.proposal ?? {}), accountSetup: setup }, canReadBio(platform) ? "check" : undefined);
  const resubmitted = previous?.status === "ChangesRequested";
  const owned = setup.ownership === "found";
  // One email per milestone: the code found for the first time gets the "verified" email; otherwise a first
  // submission (or an answer to a change request) gets the "received" one with the code to add.
  const foundNow = owned && (resubmitted || previous?.ownership !== "found");
  const mailStatus = foundNow
    ? await notify(sb, data, ownershipConfirmedMail(setup, gig))
    : previous && !resubmitted
      ? null
      : await notify(sb, data, {
          eyebrow: resubmitted ? "Account Updated" : "Account Received",
          tone: "neutral",
          title: "One step left: add your code",
          preheader: `Add ${verifyCode} to the @${setup.handle} bio to verify the account.`,
          intro: `Thanks for setting up @${setup.handle} for ${String(gig.title ?? "this gig")}. To confirm it's yours, add your code anywhere in the ${platform.label} bio and save.`,
          highlights: [
            { label: "Your code", value: verifyCode },
            { label: "Account", value: `@${setup.handle}` },
          ],
          steps: [
            { title: "Add the code", body: `Paste ${verifyCode} anywhere in the ${platform.label} bio and save.` },
            {
              title: canReadBio(platform) ? "We confirm it" : "The team confirms it",
              body: canReadBio(platform) ? "Your dashboard checks the bio automatically. You'll get an email once it's found." : "The reviewer looks for the code when they open the profile.",
            },
            { title: "Team review", body: "The team checks the profile against the brief and emails you the decision." },
          ],
          sections: [{ label: "Until then", value: "Don't post on the account or change its username." }],
          ctaLabel: "Open my application",
        });
  return { ...toApplication(data), mailStatus };
}

/** "Check again": re-reads the bio for the code. Creators are rate limited; admins aren't. */
export class AccountOwnershipCooldownError extends ApiError {
  constructor(public retryAfterSeconds: number) {
    super(429, `Checked a moment ago. Try again in ${retryAfterSeconds}s.`, "cooldown");
  }
}

export async function checkAccountOwnership(actor: { userId: string; aliases: string[]; isAdmin: boolean }, applicationId: string) {
  const { sb, row, gig } = await loadApplication(applicationId);
  if (!actor.isAdmin && !actor.aliases.includes(String(row.worker_code))) throw new ApiError(404, "Application not found.");
  const decoded = decodeWorkerName(row.worker_name);
  const previous = readStoredAccountSetup(decoded.proposal?.accountSetup);
  if (!previous) throw new ApiError(409, "Submit the account first.");
  // Creators stop checking after review; administrators can refresh evidence without reopening the decision.
  const decided = previous.status === "Verified" || (row.status === "Accepted" && !needsRelink({ status: row.status, proposal: decoded.proposal })) || row.status === "Rejected";
  if (!actor.isAdmin && decided) return { ...toApplication(row), mailStatus: null };
  const platform = accountPlatformFor(previous.platform || String(gig.platform ?? ""));
  const checkUsername = !decided && canReadBio(platform);
  if (checkUsername) await assertInstagramUsernameAvailable(sb, applicationId, platform.label, previous.handle);
  const last = previous.checkedAt ? Date.parse(previous.checkedAt) : 0;
  const providerRetryAt = previous.ownershipRetryAt ? Date.parse(previous.ownershipRetryAt) : 0;
  const wait = Math.max(Number.isFinite(last) ? last + ACCOUNT_REQUEST_LIMITS.recheckSeconds * 1000 : 0, Number.isFinite(providerRetryAt) ? providerRetryAt : 0) - Date.now();
  if (!actor.isAdmin && wait > 0) throw new AccountOwnershipCooldownError(Math.ceil(wait / 1000));
  const verifyCode = previous.verifyCode ?? accountVerifyCode(String(row.id));
  const setup: StoredAccountSetup = { ...previous, platform: platform.label, verifyCode, ...(await readOwnership(platform.label, previous.handle, verifyCode, true)) };
  // The write is compare-and-set, so two checks racing can't both see "not found" → "found" and send twice.
  const data = await writeProposal(sb, actor.userId, row, { ...(decoded.proposal ?? {}), accountSetup: setup }, checkUsername ? "check" : undefined);
  const foundNow = !decided && setup.ownership === "found" && previous.ownership !== "found";
  const mailStatus = foundNow ? await notify(sb, data, ownershipConfirmedMail(setup, gig)) : null;
  return { ...toApplication(data), mailStatus };
}

/** Admin asks the creator to fix something; the form reopens with the note on their side. */
export async function requestAccountChanges(actor: { userId: string }, applicationId: string, note: string) {
  const cleanNote = note.trim().slice(0, 1000);
  if (!cleanNote) throw new ApiError(400, "Tell the creator what to change.", "invalid_input");
  const { sb, row, gig } = await loadApplication(applicationId);
  const decoded = decodeWorkerName(row.worker_name);
  const relinking = needsRelink({ status: row.status, proposal: decoded.proposal });
  if ((row.status === "Accepted" && !relinking) || row.status === "Rejected") throw new ApiError(409, "This application already has a decision.");
  const previous = readStoredAccountSetup(decoded.proposal?.accountSetup);
  if (!previous) throw new ApiError(409, "The creator hasn't submitted an account yet.");
  const now = new Date().toISOString();
  const setup: StoredAccountSetup = { ...previous, status: "ChangesRequested", reviewNote: cleanNote, reviewedAt: now };
  const data = await writeProposal(sb, actor.userId, row, { ...(decoded.proposal ?? {}), accountSetup: setup, reviewedAt: now });
  const mailStatus = await notify(sb, data, {
    eyebrow: "Account Needs Changes",
    tone: "warning",
    title: "Please update your account details",
    intro: `The team reviewed the ${previous.platform || "account"} you submitted for ${String(gig.title ?? "this gig")} and needs a change before you can start.`,
    highlights: [
      { label: "Account", value: `@${previous.handle}` },
      { label: "Status", value: "Changes requested" },
    ],
    sections: [{ label: "What to change", value: cleanNote }],
    ctaLabel: "Update account details",
  });
  return { ...toApplication(data), mailStatus };
}

/** Admin-only: decrypts a password from an older, password-based submission. */
export async function revealAccountPassword(actor: { userId: string }, applicationId: string) {
  const { sb, row } = await loadApplication(applicationId);
  const setup = readStoredAccountSetup(decodeWorkerName(row.worker_name).proposal?.accountSetup);
  if (!setup?.passwordEnc) throw new ApiError(404, "No password has been submitted.");
  let password: string;
  try {
    password = decryptSecretText(setup.passwordEnc);
  } catch {
    throw new ApiError(500, "The saved password could not be decrypted.");
  }
  // Best effort: a missing audit table must not block the review.
  await sb.from("audit_events").insert({ actor_id: actor.userId, action: "account_setup_password_revealed", resource_id: String(row.id) }).then(() => undefined, () => undefined);
  return password;
}

/** Same comparable forms as the database (social_platform_key / social_handle_key in 202611280005). */
const platformKey = (platform: string) => platform.trim().replace(/\s+/g, "").toLowerCase();
const handleKey = (handle: string) => handle.trim().replace(/^@+/, "").toLowerCase();

/** The team removed this handle and blocked it from coming back, from any creator or gig. */
export async function isRemovedAndBlocked(sb: ReturnType<typeof supabaseAdmin>, platform: string, handle: string) {
  const { data, error } = await sb.from("removed_social_accounts").select("id").eq("platform_key", platformKey(platform)).eq("handle_key", handleKey(handle)).eq("block_relink", true).limit(1);
  // Before the removal migration there is nothing to block.
  if (error) return false;
  return (data ?? []).length > 0;
}

/**
 * Called right after the team permanently removed a linked account. Records the removal on its application so the
 * creator sees why, and when it was the gig's own account, clears the saved setup: the gig page then offers the same
 * setup a new creator gets, for a fresh account. Without this the dashboard's self-healing link step would see a
 * verified setup with no linked account and quietly link the removed handle again.
 */
export async function recordAccountRemoval(actorId: string, input: {
  applicationId: string; requestKey: string; removalId: string; handle: string; platform: string; reason: string; blockRelink: boolean; removedAt?: string;
}) {
  const { sb, row } = await loadApplication(input.applicationId);
  const decoded = decodeWorkerName(row.worker_name);
  const proposal = decoded.proposal ?? {};
  const setup = readStoredAccountSetup(proposal.accountSetup);
  // The gig's own account: the primary link (no request key) whose handle the saved setup still names.
  const primary = !input.requestKey && (!setup || handleKey(setup.handle) === handleKey(input.handle));
  const record: RemovedAccountRecord = {
    removalId: input.removalId, handle: input.handle.replace(/^@+/, ""), platform: input.platform, reason: input.reason,
    removedAt: input.removedAt ?? new Date().toISOString(), blockRelink: input.blockRelink, primary,
  };
  const removedAccounts = [...readRemovedAccounts(proposal.removedAccounts).filter((r) => r.removalId !== record.removalId), record].slice(-REMOVED_ACCOUNTS_KEPT);
  const next = { ...proposal, removedAccounts };
  if (primary) delete next.accountSetup;
  await writeProposal(sb, actorId, row, next);
  return { relinkOpened: primary && String(row.status) === "Accepted" };
}

/**
 * Admin approves the fresh account a creator linked after a removal. The application is already approved, so this is
 * the account check alone: the setup becomes verified and the account is linked for tracking and pay.
 */
export async function approveRelinkedAccount(actor: { userId: string }, applicationId: string) {
  const { sb, row, gig } = await loadApplication(applicationId);
  const decoded = decodeWorkerName(row.worker_name);
  if (!needsRelink({ status: row.status, proposal: decoded.proposal })) throw new ApiError(409, "This application isn't waiting for a new account.");
  const previous = readStoredAccountSetup(decoded.proposal?.accountSetup);
  if (!previous || previous.status !== "Submitted") throw new ApiError(409, previous ? "The creator still has changes to make." : "The creator hasn't linked a new account yet.");
  if (await isRemovedAndBlocked(sb, previous.platform, previous.handle)) throw new ApiError(409, removedHandleMessage(previous.handle), "account_removed");
  const now = new Date().toISOString();
  const setup: StoredAccountSetup = { ...previous, platform: previous.platform || accountPlatformFor(String(gig.platform ?? "")).label, status: "Verified", reviewedAt: now };
  const data = await writeProposal(sb, actor.userId, row, { ...(decoded.proposal ?? {}), accountSetup: setup }, "link");
  const company = String(gig.company ?? "").trim() || "the brand";
  const pay = payoutPhrase(String(gig.payout ?? ""), String(gig.payout_type ?? ""));
  const mailStatus = await notify(sb, data, {
    eyebrow: "New Account Approved",
    tone: "success",
    illustration: "verified",
    title: `@${setup.handle} is approved`,
    preheader: `@${setup.handle} is linked to ${String(gig.title ?? "your gig")}. You can start posting again.`,
    intro: `The team approved @${setup.handle} for ${String(gig.title ?? "your gig")}. It's linked to your dashboard, so new reels you post on it are tracked and paid again.`,
    highlights: [
      { label: "Account", value: `@${setup.handle}` },
      { label: "Status", value: "Linked" },
      ...(pay ? [{ label: "You'll earn", value: pay }] : []),
    ],
    steps: [
      { title: "Post to the gig norms", body: `Make every reel for ${company} the way the brief asks. Keep this account dedicated to gig content.` },
      { title: "Submit each reel", body: "Send each reel's link from Linked in your dashboard so it counts." },
      ...(setup.verifyCode ? [{ title: "Remove the code", body: `You can take ${setup.verifyCode} out of the bio now.` }] : []),
    ],
    ctaLabel: "Open my accounts",
    ctaHref: `${emailBaseUrl()}/dashboard?section=accounts`,
  });
  return { ...toApplication(data), mailStatus };
}

type RemovalRow = { id: string; handle: string; platform: string; gig_id: string | null; worker_code: string; reason: string; block_relink: boolean; removed_at: string };

/**
 * Brings applications in line with the removal history (removed_social_accounts is the source of truth). Repairs
 * removals made before applications recorded them, or whose recording failed after the removal committed: the
 * removal is added to the application and, for the gig's own account, the stale verified setup is cleared so the gig
 * page offers a fresh setup. Idempotent: removals already recorded are skipped. Returns how many were repaired.
 *
 * `scope` limits it to one creator's aliases (their dashboard) or, without it, to recent removals (the team's queue).
 * `actorId` must be allowed to update those applications: the creator who owns them, or an admin.
 */
export async function reconcileRemovedAccounts(actorId: string, scope?: { aliases: string[] }) {
  const sb = supabaseAdmin();
  let query = sb.from("removed_social_accounts").select("id,handle,platform,gig_id,worker_code,reason,block_relink,removed_at").order("removed_at", { ascending: true });
  query = scope ? query.in("worker_code", scope.aliases.length ? scope.aliases : ["__none__"]) : query.gte("removed_at", new Date(Date.now() - 90 * 86_400_000).toISOString()).limit(500);
  const { data: removals, error } = await query;
  // Before the removal migration there's nothing to reconcile.
  if (error || !removals?.length) return 0;
  const rows = (removals as RemovalRow[]).filter((r) => r.gig_id);
  if (!rows.length) return 0;

  const { data: apps, error: appsError } = await sb.from("gig_applications").select("*")
    .in("worker_code", [...new Set(rows.map((r) => r.worker_code))]).in("gig_id", [...new Set(rows.map((r) => String(r.gig_id)))]);
  if (appsError || !apps?.length) return 0;

  // Live blocks for every removed handle involved, from any removal on Reelencer (an unblock lifts one).
  const { data: blocks } = await sb.from("removed_social_accounts").select("platform_key,handle_key").eq("block_relink", true)
    .in("handle_key", [...new Set(rows.map((r) => handleKey(r.handle)))]);
  const blocked = new Set(((blocks ?? []) as DbRecord[]).map((b) => `${String(b.platform_key)}|${String(b.handle_key)}`));

  let repaired = 0;
  for (const app of apps as DbRecord[]) {
    const pending = rows.filter((r) => r.worker_code === String(app.worker_code) && String(r.gig_id) === String(app.gig_id));
    if (!pending.length) continue;
    const proposal = decodeWorkerName(app.worker_name).proposal ?? {};
    const plan = planRemovalRecords({ accountSetup: readStoredAccountSetup(proposal.accountSetup), removedAccounts: proposal.removedAccounts }, pending);
    const added = plan?.added ?? [];
    const synced = syncRemovalBlocks([...readRemovedAccounts(proposal.removedAccounts), ...added].slice(-REMOVED_ACCOUNTS_KEPT), blocked);
    if (!added.length && !synced.changed) continue;
    const next: ProposalPayload = { ...proposal, removedAccounts: synced.records };
    if (plan?.clearSetup) delete next.accountSetup;
    try {
      await writeProposal(sb, actorId, app, next);
      repaired += added.length + (synced.changed ? 1 : 0);
    } catch (cause) {
      // A concurrent change wins; the next load tries again.
      console.error(JSON.stringify({ event: "removal_reconcile_failed", applicationId: String(app.id), message: cause instanceof Error ? cause.message : "unknown" }));
    }
  }
  return repaired;
}
