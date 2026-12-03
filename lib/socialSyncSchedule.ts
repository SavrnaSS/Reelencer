import { accountPlatformFor } from "./accountSetup";
import type { LinkedSocialAccount, SyncState } from "./socialAnalytics";

export const PROFILE_SYNC_INTERVAL_MS = 5 * 60_000;
export const API_SYNC_INTERVAL_MS = 30 * 60_000;
export const SYNC_LEASE_MS = 120_000;
export type SyncErrorCode = "login_required" | "rate_limited" | "not_found" | "credentials" | "timeout" | "unavailable";

export class SocialSyncError extends Error {
  constructor(message: string, public code: SyncErrorCode = "unavailable", public retryAfterMs = 0) { super(message); }
}

/** Explicit absence of the requested profile, never an individual post or a permission error. */
export class ProfileNotFoundError extends SocialSyncError {
  constructor(message: string) { super(message, "not_found"); }
}

/** The saved username now leads to a different platform account: the original was renamed, or the name re-used. */
export class ProfileIdentityChangedError extends ProfileNotFoundError {}

export function syncInterval(platform: string) {
  return accountPlatformFor(platform).id === "instagram" ? PROFILE_SYNC_INTERVAL_MS : API_SYNC_INTERVAL_MS;
}

/** Instagram cadence by the age of the newest tracked reel: views move fastest in a reel's first days. */
/**
 * When a successfully synced account is next due: its own schedule, but never later than the slowest normal
 * cadence after the last success (so an odd schedule can't make old numbers look current).
 */
export function syncDueAt(platform: string, lastSyncedAt: string, nextSyncAt?: string | null) {
  const instagram = accountPlatformFor(platform).id === "instagram";
  // The slowest tier (idle) is the longest any healthy account waits.
  const latest = Date.parse(lastSyncedAt) + Math.max(PRIORITY_SYNC_INTERVAL_MS.idle, instagram ? 0 : API_SYNC_INTERVAL_MS);
  const scheduled = Date.parse(String(nextSyncAt ?? ""));
  return Number.isFinite(scheduled) ? Math.min(scheduled, latest) : Date.parse(lastSyncedAt) + syncInterval(platform);
}

/**
 * How much a fresh sync is worth. Earnings follow views on approved reels, which move fastest in a reel's first
 * days, and a new creator's first reel decides whether they get going, so both come first. Mirrored in
 * social_sync_priority (SQL), which orders claims by SYNC_PRIORITY_RANK.
 *   hot          approved reel posted in the last 3 days
 *   first_review the creator's first reel is waiting for review (nothing approved yet)
 *   new          linked in the last 2 days, first reel not posted yet
 *   warm         approved reel posted in the last 14 days
 *   review       a reel is waiting for review (the team needs its views to decide)
 *   cool         approved reel posted in the last 30 days
 *   settling     linked 2-7 days ago, first reel not posted yet
 *   idle         nothing approved or pending
 */
export type SyncPriority = "hot" | "first_review" | "new" | "warm" | "review" | "cool" | "settling" | "idle";
export type PriorityReel = { status?: unknown; posted_at?: unknown; removed_at?: unknown };

const DAY = 86_400_000;
export const SYNC_PRIORITY_RANK: Record<SyncPriority, number> = { hot: 0, first_review: 1, new: 2, warm: 3, review: 4, cool: 5, settling: 6, idle: 7 };
// Sized to the scheduler's capacity (12 accounts a minute). On 2 Dec 2026's 806 healthy accounts this is about
// 10.6 syncs a minute, leaving room for owner-visit refreshes and retries. Revisit if the tiers grow a lot.
export const PRIORITY_SYNC_INTERVAL_MS: Record<SyncPriority, number> = {
  hot: 8 * 60_000,
  first_review: 20 * 60_000,
  new: 30 * 60_000,
  warm: 30 * 60_000,
  review: 30 * 60_000,
  cool: 90 * 60_000,
  settling: 2 * 3_600_000,
  idle: 8 * 3_600_000,
};
/** A creator opening their own accounts refreshes one that hasn't been checked for this long, whatever its tier. */
export const VIEWER_REFRESH_MS = 15 * 60_000;

export function syncPriority(reels: PriorityReel[], now = Date.now(), linkedAt?: unknown): SyncPriority {
  let newestApproved = -Infinity;
  let everApproved = false;
  let pending = false;
  for (const reel of reels) {
    // A removed approved reel still means this creator is past their first reel.
    if (reel.status === "approved") everApproved = true;
    if (reel.removed_at) continue;
    if (reel.status === "submitted") pending = true;
    if (reel.status !== "approved") continue;
    const posted = Date.parse(String(reel.posted_at ?? ""));
    if (Number.isFinite(posted) && posted > newestApproved) newestApproved = posted;
  }
  const age = now - newestApproved;
  const linkedAge = now - (Date.parse(String(linkedAt ?? "")) || -Infinity);
  const awaitingFirst = !everApproved && !pending && reels.every((reel) => reel.removed_at || reel.status === "rejected");
  if (age <= 3 * DAY) return "hot";
  if (pending && !everApproved) return "first_review";
  if (awaitingFirst && linkedAge <= 2 * DAY) return "new";
  if (age <= 14 * DAY) return "warm";
  if (pending) return "review";
  if (age <= 30 * DAY) return "cool";
  if (awaitingFirst && linkedAge <= 7 * DAY) return "settling";
  return "idle";
}

/** When a successfully synced account is next due, by its priority. API-backed platforms never go faster than their quota allows. */
export function adaptiveSyncInterval(platform: string, priority: SyncPriority) {
  const interval = PRIORITY_SYNC_INTERVAL_MS[priority];
  return accountPlatformFor(platform).id === "instagram" ? interval : Math.max(API_SYNC_INTERVAL_MS, interval);
}

export function classifySyncError(error: unknown): SyncErrorCode {
  if (error instanceof SocialSyncError) return error.code;
  const message = error instanceof Error ? error.message : "";
  if (/429|limited|too many|quota/i.test(message)) return "rate_limited";
  if (/redirect|login|log in|readable counts/i.test(message)) return "login_required";
  if (/not found|404|No YouTube channel/i.test(message)) return "not_found";
  if (/token|permission|credential|API key/i.test(message)) return "credentials";
  if (/time|respond|reached|abort/i.test(message)) return "timeout";
  return "unavailable";
}

/** Bounded exponential retries, with stable per-account jitter to spread platform traffic. */
export function retryDelayMs(code: SyncErrorCode, failures: number, id: string, retryAfterMs = 0) {
  const base = code === "rate_limited" || code === "login_required" ? 30 * 60_000
    : code === "credentials" || code === "not_found" ? 60 * 60_000 : 2 * 60_000;
  const exponential = Math.min(6 * 3_600_000, base * 2 ** Math.min(7, Math.max(0, failures - 1)));
  const hash = Array.from(id).reduce((value, char) => (value * 31 + char.charCodeAt(0)) >>> 0, 0);
  return Math.max(Math.min(24 * 3_600_000, Math.max(0, retryAfterMs)), exponential + hash % Math.min(60_000, base / 5));
}

export function storedSyncState(row: Record<string, unknown>, available = true): SyncState {
  const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : undefined;
  const status = ["pending", "ok", "error", "unsupported", "not_configured"].includes(String(row.sync_status)) ? row.sync_status as SyncState["status"] : "pending";
  return {
    available, status,
    lastSyncedAt: date(row.last_synced_at),
    lastAttemptAt: date(row.last_sync_attempt_at),
    nextSyncAt: row.status === "active" ? date(row.next_sync_at) : undefined,
    inProgress: row.status === "active" && (Date.parse(String(row.sync_locked_until)) || 0) > Date.now(),
    consecutiveFailures: Number(row.sync_failures) || 0,
    provider: typeof row.sync_provider === "string" && row.sync_provider ? row.sync_provider as SyncState["provider"] : undefined,
    errorCode: status === "error" ? row.sync_error_code as SyncErrorCode : undefined,
    error: status === "error" && row.sync_error ? String(row.sync_error) : undefined,
  };
}

/** Shared, honest status for both dashboards: a failed attempt never looks like a successful refresh. */
export function syncPresentation(account: Pick<LinkedSocialAccount, "status" | "platform" | "sync" | "profileHealth">, now = Date.now()) {
  const { sync } = account;
  if (account.profileHealth?.status === "missing") return { label: "Profile verification needed", tone: "warning" as const };
  if (account.profileHealth?.status === "suspected") return { label: "Rechecking profile", tone: "warning" as const };
  if (account.status !== "active") return { label: account.status === "paused" ? "Paused" : "Unlinked", tone: "neutral" as const };
  if (!sync.available) return { label: sync.status === "not_configured" ? "Connection needed" : "Manual updates", tone: "neutral" as const };
  if (sync.inProgress && (!sync.lastAttemptAt || now - Date.parse(sync.lastAttemptAt) < SYNC_LEASE_MS)) return { label: "Syncing", tone: "progress" as const };
  if (sync.status === "error") return { label: sync.errorCode === "login_required" ? "Access limited" : sync.errorCode === "credentials" ? "Connection needs attention" : "Retry scheduled", tone: "warning" as const };
  if (!sync.lastSyncedAt) return { label: "Queued for sync", tone: "progress" as const };
  // The account's own schedule decides when it's due (fresh reels are checked more often than quiet profiles).
  const stale = now > syncDueAt(account.platform, sync.lastSyncedAt, sync.nextSyncAt) + 120_000;
  return { label: stale ? "Update due" : "Up to date", tone: stale ? "warning" as const : "success" as const };
}
