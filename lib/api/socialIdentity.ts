import "server-only";
import { accountPlatformFor, normalizeHandle } from "@/lib/accountSetup";
import { readProfileHealth } from "@/lib/accountProfileHealth";
import { canonicalInstagramReelUrl } from "@/lib/socialAnalytics";
import { SocialSyncError } from "@/lib/socialSyncSchedule";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { ApiError, databaseError } from "./errors";
import { fetchInstagramPostOwner, fetchInstagramProfileSummary, normalizeInstagramHandle } from "./instagramProfile";
import type { SyncConfig } from "./integrations";

// A linked account is the platform account behind a username, not the username itself. These helpers find an
// account again after its owner renames it, and move the link to the new name through one guarded database call.

type Sb = ReturnType<typeof supabaseAdmin>;
type Row = Record<string, unknown>;
export type RenameEvidence = { handle: string; platformUserId?: string; evidence: string };
export type RenameSource = "sync" | "recovery" | "admin";

/** IDs in the public namespace only: the Meta API returns a different ID for the same Instagram account. */
export function comparablePlatformUserId(platform: string, provider: string | undefined, externalId: string | undefined) {
  const id = String(externalId ?? "").trim();
  const kind = accountPlatformFor(platform).id;
  if (kind === "youtube") return /^UC[A-Za-z0-9_-]{22}$/.test(id) ? id : undefined;
  if (kind === "instagram" && provider === "profile") return /^[1-9]\d{0,39}$/.test(id) ? id : undefined;
  return undefined;
}

export const profileUrlFor = (platform: string, handle: string) =>
  accountPlatformFor(platform).id === "youtube" ? `https://www.youtube.com/@${handle}` : `https://www.instagram.com/${handle}/`;

/** The account's current YouTube handle, from its permanent channel ID. */
async function youtubeHandleFor(channelId: string, config: Pick<SyncConfig, "youtubeApiKey">, signal: AbortSignal): Promise<string | undefined> {
  if (!config.youtubeApiKey) return undefined;
  const url = new URL("https://www.googleapis.com/youtube/v3/channels");
  url.search = new URLSearchParams({ part: "snippet", id: channelId, key: config.youtubeApiKey }).toString();
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal });
  const body = await response.json().catch(() => null) as { items?: Array<{ id?: string; snippet?: { customUrl?: string } }> } | null;
  if (!response.ok) return undefined;
  const channel = body?.items?.find((item) => item.id === channelId);
  const handle = String(channel?.snippet?.customUrl ?? "").replace(/^@/, "").trim().toLowerCase();
  return /^[a-z0-9._-]{3,100}$/.test(handle) ? handle : undefined;
}

/**
 * Looks for the account under a new username. Instagram: reels this account already verified still point to it,
 * so their public pages name the current owner; that owner must also carry the same permanent ID whenever the ID
 * can be read. YouTube: the channel ID never changes, so the API returns the current handle directly.
 * Returns null when nothing shows a rename (a profile that is really gone, or private, stays as it is).
 */
export async function findRenamedHandle(sb: Sb, account: Row, config: Pick<SyncConfig, "youtubeApiKey">, options: { maxReels?: number; signal?: AbortSignal } = {}): Promise<RenameEvidence | null> {
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
  const current = String(account.handle ?? "").trim().replace(/^@/, "").toLowerCase();
  const knownId = String(account.platform_user_id ?? "");
  const platform = accountPlatformFor(String(account.platform)).id;

  if (platform === "youtube") {
    if (!knownId) return null;
    const handle = await youtubeHandleFor(knownId, config, signal).catch(() => undefined);
    return handle && handle !== current ? { handle, platformUserId: knownId, evidence: `YouTube channel ${knownId} is now @${handle}.` } : null;
  }
  if (platform !== "instagram") return null;

  // Reels the team approved are the strongest evidence, then the newest others. Removed reels prove nothing.
  const { data, error } = await sb.from("social_account_posts").select("url,status,posted_at,removed_at")
    .eq("account_id", String(account.id)).is("removed_at", null)
    .order("posted_at", { ascending: false, nullsFirst: false }).limit(20);
  databaseError(error);
  const reels = ((data ?? []) as Row[])
    .filter((post) => canonicalInstagramReelUrl(String(post.url ?? "")))
    .sort((a, b) => Number(b.status === "approved") - Number(a.status === "approved"))
    .slice(0, Math.max(1, Math.min(3, options.maxReels ?? 3)));

  for (const reel of reels) {
    if (signal.aborted) break;
    let owner;
    try { owner = await fetchInstagramPostOwner(String(reel.url), { signal }); }
    catch (error) { if (error instanceof SocialSyncError && error.code === "rate_limited") break; continue; }
    if (!owner) continue;
    // Still posted under the saved name: no rename, whatever the profile read said.
    if (owner.username === current) return null;
    if (knownId && owner.id && owner.id !== knownId) continue;
    let platformUserId = owner.id ?? (knownId || undefined);
    if (knownId && !owner.id) {
      // Confirm through the new profile when it can be read; a readable, different ID means a different account.
      const profile = await fetchInstagramProfileSummary(owner.username, undefined, { signal }).catch(() => null);
      if (profile?.externalId && profile.externalId !== knownId) continue;
      platformUserId = profile?.externalId ?? knownId;
    }
    let handle: string;
    try { handle = normalizeInstagramHandle(owner.username); } catch { continue; }
    return { handle, platformUserId, evidence: `Reel ${new URL(String(reel.url)).pathname} is now posted by @${handle}.` };
  }
  return null;
}

/** Moves the link to its new username; the database re-checks every guard and records the history. */
export async function applyRename(sb: Sb, account: Row, found: RenameEvidence, source: RenameSource, options: { actorId?: string; lockToken?: string } = {}) {
  const { data, error } = await sb.rpc("rename_linked_social_account", {
    p_account: String(account.id), p_expected_handle: String(account.handle), p_new_handle: found.handle,
    p_profile_url: profileUrlFor(String(account.platform), found.handle), p_platform_user_id: found.platformUserId ?? "",
    p_detected_by: source, p_evidence: found.evidence, p_actor: options.actorId ?? null, p_lock_token: options.lockToken ?? null,
  });
  if (error?.code === "PGRST202" || error?.code === "42883") throw new ApiError(503, "Username tracking needs the latest database update.", "schema_outdated");
  databaseError(error);
  return data as Row;
}

/** Records the account's permanent ID the first time it is read; false when another live link already holds it. */
export async function recordPlatformUserId(sb: Sb, accountId: string, platformUserId: string, lockToken: string) {
  const { data, error } = await sb.rpc("record_social_account_identity", { p_account: accountId, p_platform_user_id: platformUserId, p_lock_token: lockToken });
  if (error?.code === "PGRST202" || error?.code === "42883" || error?.code === "42703") return false;
  databaseError(error);
  return data === true;
}

async function restoreSavedProfile(sb: Sb, account: Row, proof: { actorId: string } | { verifiedId: string }) {
  const { data, error } = await sb.rpc("restore_saved_social_profile", {
    p_account: String(account.id), p_expected_handle: String(account.handle), p_expected_health: account.profile_health,
    p_actor: "actorId" in proof ? proof.actorId : null, p_verified_id: "verifiedId" in proof ? proof.verifiedId : null,
    p_default_profile_url: accountPlatformFor(String(account.platform)).profileUrl(String(account.handle)),
  });
  if (error?.code === "PGRST202" || error?.code === "42883") throw new ApiError(503, "Restoring saved links needs the latest database update.", "schema_outdated");
  databaseError(error);
  return data as Row;
}

export async function restoreSavedAccountProfile(actorId: string, accountId: string, confirmed: boolean, expected: { handle: string; removedAt: string | null }) {
  if (!confirmed) throw new ApiError(400, "Open the saved profile and confirm it is the original account before restoring it.", "invalid_input");
  const sb = supabaseAdmin();
  const account = await loadAccount(sb, accountId);
  const health = readProfileHealth(account.profile_health);
  if (account.status !== "unlinked" || health?.status !== "missing"
    || account.handle !== expected.handle || (health.removedAt ?? null) !== expected.removedAt) {
    throw new ApiError(409, "This link changed. Refresh the account before restoring it.", "invalid_transition");
  }
  return restoreSavedProfile(sb, account, { actorId });
}

/** A public read must match the saved ID before restarting a link the sync marked missing. */
export async function restoreVerifiedInstagramProfile(sb: Sb, account: Row, signal?: AbortSignal) {
  const ownerId = comparablePlatformUserId(String(account.platform), "profile", String(account.platform_user_id ?? ""));
  const health = account.profile_health as Row | undefined;
  if (accountPlatformFor(String(account.platform)).id !== "instagram" || !ownerId || account.status !== "unlinked"
    || health?.status !== "missing" || health.confirmedBy || health.recovery) return null;

  let profile;
  try { profile = await fetchInstagramProfileSummary(String(account.handle), undefined, { ownerId, signal }); }
  catch (error) {
    if (error instanceof SocialSyncError && error.code === "rate_limited") throw error;
    return null;
  }
  return profile.externalId === ownerId ? restoreSavedProfile(sb, account, { verifiedId: ownerId }) : null;
}

/**
 * Recheck missing profiles for 30 days. A matching original ID can restore the saved link, and a rename can
 * still be found through the original account's reels or its channel ID.
 */
export async function recheckMissingAccounts(sb: Sb, config: Pick<SyncConfig, "youtubeApiKey">, limit = 1) {
  const { data, error } = await sb.rpc("claim_social_identity_rechecks", { p_limit: limit });
  if (error?.code === "PGRST202" || error?.code === "42883") return { checked: 0, restored: 0 };
  databaseError(error);
  let restored = 0;
  for (const account of (data ?? []) as Row[]) {
    try {
      const signal = AbortSignal.timeout(12_000);
      if (await restoreVerifiedInstagramProfile(sb, account, signal)) restored++;
      else if (!signal.aborted) {
        const found = await findRenamedHandle(sb, account, config, { maxReels: 2, signal });
        if (found) { await applyRename(sb, account, found, "sync"); restored++; }
      }
    } catch { /* The next recheck tries again; one account never stops the rest. */ }
  }
  return { checked: (data ?? []).length, restored };
}

/** The permanent ID behind a username right now, when the platform shows it publicly. */
async function readPlatformUserId(platform: string, handle: string, config: Pick<SyncConfig, "youtubeApiKey">, signal: AbortSignal, ownerId?: string): Promise<string | undefined> {
  const kind = accountPlatformFor(platform).id;
  if (kind === "instagram") {
    const profile = await fetchInstagramProfileSummary(handle, undefined, { signal, ownerId }).catch(() => null);
    return comparablePlatformUserId(platform, "profile", profile?.externalId);
  }
  if (kind !== "youtube" || !config.youtubeApiKey) return undefined;
  const url = new URL("https://www.googleapis.com/youtube/v3/channels");
  url.search = new URLSearchParams({ part: "id", forHandle: `@${handle}`, key: config.youtubeApiKey }).toString();
  const body = await fetch(url, { cache: "no-store", redirect: "error", signal }).then((r) => r.ok ? r.json() : null).catch(() => null) as { items?: Array<{ id?: string }> } | null;
  return comparablePlatformUserId(platform, undefined, body?.items?.[0]?.id);
}

export type RenameCheck = {
  handle: string;
  /** match: same permanent ID; new: no ID was known, this one will be recorded; mismatch: a different account; unknown: not shown. */
  identity: "match" | "new" | "mismatch" | "unknown";
  /** Why it can't be used, when it can't. */
  problem?: string;
  /** Found by following the account's own reels or channel: what sync would have picked. */
  suggested?: string;
};

async function loadAccount(sb: Sb, accountId: string) {
  const { data: account, error } = await sb.from("linked_social_accounts").select("*").eq("id", accountId).maybeSingle();
  databaseError(error);
  if (!account) throw new ApiError(404, "Account not found.");
  if (!("platform_user_id" in account)) throw new ApiError(503, "Username tracking needs the latest database update.", "schema_outdated");
  return account as Row;
}

function cleanHandle(account: Row, input: string) {
  const platform = accountPlatformFor(String(account.platform));
  let handle = "";
  try { handle = normalizeHandle(input, platform).replace(/^@/, "").toLowerCase(); } catch { /* reported below */ }
  if (!/^[a-z0-9._-]{1,100}$/.test(handle)) throw new ApiError(400, "Enter the account's new username or profile link.", "invalid_input");
  if (handle === String(account.handle).trim().replace(/^@/, "").toLowerCase()) throw new ApiError(400, "That's already the account's username.", "invalid_input");
  return { platform, handle };
}

/**
 * Checks a new username before the team saves it: whether it is the same account (by ID), and whether it is free
 * to use. With no input, follows the account's own reels or channel to suggest the name it uses now.
 */
export async function checkAdminRename(accountId: string, input: string, config: Pick<SyncConfig, "youtubeApiKey">): Promise<RenameCheck | { handle: ""; identity: "unknown"; suggested?: string }> {
  const sb = supabaseAdmin();
  const account = await loadAccount(sb, accountId);
  if (!input.trim()) {
    const found = await findRenamedHandle(sb, account, config, { maxReels: 2 }).catch(() => null);
    return { handle: "", identity: "unknown", ...(found ? { suggested: found.handle } : {}) };
  }
  const { platform, handle } = cleanHandle(account, input);
  const knownId = String(account.platform_user_id ?? "");
  const readId = await readPlatformUserId(String(account.platform), handle, config, AbortSignal.timeout(10_000), knownId);
  const identity: RenameCheck["identity"] = !readId ? "unknown" : !knownId ? "new" : readId === knownId ? "match" : "mismatch";
  if (identity === "mismatch") return { handle, identity, problem: `@${handle} is a different ${platform.label} account from the one linked.` };
  const { data: live, error } = await sb.from("linked_social_accounts").select("id,platform,status").ilike("handle", handle.replace(/[\\%_]/g, (c) => `\\${c}`)).neq("status", "unlinked").neq("id", accountId);
  databaseError(error);
  if ((live ?? []).some((row) => accountPlatformFor(String(row.platform)).id === platform.id)) return { handle, identity, problem: `@${handle} is already linked to another account.` };
  if (platform.id === "instagram") {
    const { error: reserved } = await sb.rpc("assert_instagram_username_available", { p_application: String(account.application_id), p_handle: handle });
    if (reserved?.message?.includes("instagram_username_already_linked")) return { handle, identity, problem: `@${handle} is reserved to another creator.` };
  }
  return { handle, identity };
}

/**
 * The team moves an account to the username its owner now uses. Whenever the new profile's ID can be read it must
 * be the linked account's ID; otherwise the reviewer's confirmation that it is the same account is recorded.
 */
export async function renameLinkedAccountByAdmin(actorId: string, accountId: string, input: string, config: Pick<SyncConfig, "youtubeApiKey">) {
  const sb = supabaseAdmin();
  const account = await loadAccount(sb, accountId);
  const { platform, handle } = cleanHandle(account, input);
  const knownId = String(account.platform_user_id ?? "");
  const readId = await readPlatformUserId(String(account.platform), handle, config, AbortSignal.timeout(10_000), knownId);
  if (knownId && readId && readId !== knownId) throw new ApiError(409, `@${handle} is a different ${platform.label} account from the one linked.`, "identity_mismatch");
  const evidence = readId && readId === knownId ? `@${handle} has the linked account's ID.` : readId ? `The team confirmed @${handle}; its ID is now recorded.` : `The team confirmed @${handle}; the platform didn't show its ID.`;
  return applyRename(sb, account as Row, { handle, platformUserId: readId, evidence }, "admin", { actorId });
}
