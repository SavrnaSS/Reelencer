import "server-only";
import { fetchInstagramProfile, type InstagramProfile, type InstagramReelSync, type TrackedInstagramReel } from "@/lib/api/instagramProfile";
import { fetchInstagramBusinessProfile } from "@/lib/api/instagramGraph";
import { accountPlatformFor } from "@/lib/accountSetup";
import { ApiError, databaseError } from "@/lib/api/errors";
import { externalPostId, type SyncState } from "@/lib/socialAnalytics";
import { BEFORE_LINK_NOTE, reelTracking, trackingStart } from "@/lib/reelTracking";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { resolveSyncConfig, type SyncConfig } from "@/lib/api/integrations";
import { applyRename, comparablePlatformUserId, findRenamedHandle, recheckMissingAccounts, recordPlatformUserId } from "@/lib/api/socialIdentity";
import { adaptiveSyncInterval, classifySyncError, ProfileIdentityChangedError, ProfileNotFoundError, retryDelayMs, SocialSyncError, storedSyncState, syncPriority, VIEWER_REFRESH_MS } from "@/lib/socialSyncSchedule";
import { PROFILE_MISSING_CONFIRM_MS, recordMissingProfile } from "@/lib/accountProfileHealth";
import { chooseReelHome, reelKey, sameProfile, type ReelHome } from "@/lib/reelIdentity";

// Official API readers share the same durable queue as Instagram's public profile fallback.

type Sb = ReturnType<typeof supabaseAdmin>;
type Row = Record<string, unknown>;

type ExternalPost = { externalId: string; url: string; caption?: string; postedAt?: string; views?: number; likes?: number; comments?: number; viewsSource?: "api" | "profile" };
type Fetched = { externalId?: string; followers?: number; following?: number; posts?: number; totalViews?: number; media: ExternalPost[]; note?: string; source?: "api" | "profile"; provider?: SyncState["provider"]; reelSync?: InstagramReelSync };

const TIMEOUT_MS = 8000;
/** How often an access-limited Instagram account is checked for a rename through one of its reels. */
const IDENTITY_PROBE_MS = 6 * 60 * 60_000;

class SyncError extends Error {}

const n = (value: unknown) => {
  const v = typeof value === "string" ? Number(value) : value;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined;
};

async function getJson(url: string, signal?: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS), cache: "no-store", redirect: "error" });
  } catch {
    throw new SyncError("The platform didn't respond in time.");
  }
  const body = (await res.json().catch(() => null)) as Row | null;
  if (!res.ok) {
    const message = String((body?.error as Row | undefined)?.message ?? "");
    throw new SyncError(message ? message.slice(0, 200) : `The platform returned an error (${res.status}).`);
  }
  return body ?? {};
}

/* ------------------------------- providers ------------------------------- */

async function fetchYouTube(handle: string, config: SyncConfig): Promise<Fetched> {
  const signal = AbortSignal.timeout(10_000);
  const key = encodeURIComponent(config.youtubeApiKey);
  const base = "https://www.googleapis.com/youtube/v3";
  const channels = await getJson(`${base}/channels?part=statistics,contentDetails&forHandle=${encodeURIComponent(`@${handle}`)}&key=${key}`, signal);
  const channel = (channels.items as Row[] | undefined)?.[0];
  if (!channel && Array.isArray(channels.items)) throw new ProfileNotFoundError(`No YouTube channel found for @${handle}. Check the handle on the account.`);
  if (!channel) throw new SyncError("YouTube returned an unreadable channel response. The next check is scheduled automatically.");
  const stats = (channel.statistics ?? {}) as Row;
  const uploads = String(((channel.contentDetails as Row)?.relatedPlaylists as Row | undefined)?.uploads ?? "");
  let media: ExternalPost[] = [];
  let note: string | undefined;
  if (uploads) {
    try {
      const items = await getJson(`${base}/playlistItems?part=contentDetails&maxResults=25&playlistId=${encodeURIComponent(uploads)}&key=${key}`, signal);
      const ids = ((items.items as Row[] | undefined) ?? []).map((i) => String((i.contentDetails as Row)?.videoId ?? "")).filter(Boolean);
      if (ids.length) {
        const videos = await getJson(`${base}/videos?part=statistics,snippet&id=${ids.join(",")}&key=${key}`, signal);
        media = ((videos.items as Row[] | undefined) ?? []).map((v) => {
          const s = (v.statistics ?? {}) as Row;
          const snippet = (v.snippet ?? {}) as Row;
          return {
            externalId: `yt:${String(v.id)}`,
            url: `https://www.youtube.com/shorts/${String(v.id)}`,
            caption: String(snippet.title ?? "").slice(0, 300) || undefined,
            postedAt: typeof snippet.publishedAt === "string" ? snippet.publishedAt : undefined,
            views: n(s.viewCount),
            likes: n(s.likeCount),
            comments: n(s.commentCount),
          };
        });
      }
    } catch { note = "YouTube channel statistics refreshed. Recent video statistics were unavailable; existing video measurements are preserved."; }
  }
  return {
    externalId: String(channel.id ?? ""),
    // Channels can hide their subscriber count.
    followers: stats.hiddenSubscriberCount ? undefined : n(stats.subscriberCount),
    posts: n(stats.videoCount),
    totalViews: n(stats.viewCount),
    media,
    note,
  };
}

type FetchOptions = { trackedReels: TrackedInstagramReel[]; ignoredReelIds: ReadonlySet<string>; recentDiscoveryIds?: string[]; publishedAfter?: number; ownerId?: string };
type Provider = { configured: (config: SyncConfig) => boolean; fetch: (handle: string, config: SyncConfig, options: FetchOptions) => Promise<Fetched> };

function providerFor(platform: string): Provider | null {
  const id = accountPlatformFor(platform).id;
  if (id === "youtube") return { configured: (c) => !!c.youtubeApiKey, fetch: fetchYouTube };
  if (id === "instagram") return { configured: () => true, fetch: async (handle, config, { trackedReels, ...options }) => {
    const signal = AbortSignal.timeout(10_000);
    let apiProfile: InstagramProfile | undefined;
    let apiError: unknown;
    if (config.metaAccessToken && config.metaIgBusinessId) {
      try {
        apiProfile = await fetchInstagramBusinessProfile(handle, config, signal);
      }
      catch (error) {
        // A platform quota response must not trigger additional Instagram traffic.
        if (error instanceof SocialSyncError && error.code === "rate_limited") throw error;
        apiError = error;
      }
    }
    try {
      const profile = await fetchInstagramProfile(handle, trackedReels, { ...options, signal, apiProfile });
      if (apiProfile) {
        const apiPosts = new Map(apiProfile.media.map(post => [post.externalId, post]));
        const media: ExternalPost[] = profile.media.map(post => {
          const exact = apiPosts.get(post.externalId);
          return { ...post, likes: exact?.likes ?? post.likes, comments: exact?.comments ?? post.comments,
            viewsSource: post.views !== undefined ? "profile" : undefined };
        });
        return { ...profile, media, source: "api", provider: "meta" };
      }
      if (apiError) profile.note += " The API connection was unavailable; public profile fallback was used.";
      return { ...profile, source: "profile", provider: "profile" };
    } catch (error) {
      if (!(error instanceof SocialSyncError) && apiError instanceof SocialSyncError && apiError.code === "credentials") throw apiError;
      throw error;
    }
  } };
  return null;
}

/** Whether an account's numbers can sync automatically with the given credentials, for the UI. */
export function syncAvailability(platform: string, config: Pick<SyncConfig, "youtubeApiKey" | "metaAccessToken" | "metaIgBusinessId">): Pick<SyncState, "available" | "status"> {
  const provider = providerFor(platform);
  if (!provider) return { available: false, status: "unsupported" };
  if (!provider.configured(config as SyncConfig)) return { available: false, status: "not_configured" };
  return { available: true, status: "pending" };
}

/* --------------------------------- sync ---------------------------------- */

/** Postgres "undefined column": the auto-sync migration (202610080003) hasn't been applied yet. */
const MISSING_COLUMN = "42703";

async function updateAccount(sb: Sb, id: string, values: Row, token?: string) {
  let query = sb.from("linked_social_accounts").update(values).eq("id", id);
  if (token) query = query.eq("sync_lock_token", token);
  const { data, error } = await query.select("id");
  databaseError(error);
  if (token && !data?.length) throw new Error("This sync lease has expired. A newer refresh owns this account.");
}

/** Atomic PostgreSQL claims coordinate independent server processes and skip paused/leased accounts. */
export async function claimSyncAccounts(sb: Sb, config: SyncConfig, count = 2, accountId?: string, force = false): Promise<Row[]> {
  const { data, error } = await sb.rpc("claim_social_sync_accounts", {
    p_limit: count, p_account_id: accountId ?? null, p_force: force, p_youtube_enabled: !!config.youtubeApiKey,
  });
  if (error?.code === "PGRST202" || error?.code === "42883") throw new ApiError(503, "Automatic syncing needs the latest database migration.", "schema_outdated");
  databaseError(error);
  return (data ?? []) as Row[];
}

/** Insert, retrying without the columns added by the auto-sync migration if it isn't applied yet. */
/** Inserts a row, tolerating columns a pending migration hasn't added. False when it already existed. */
async function insertTolerant(sb: Sb, table: string, row: Row, newColumns: string[]) {
  let { error } = await sb.from(table).insert(row);
  if (error?.code === MISSING_COLUMN) ({ error } = await sb.from(table).insert(Object.fromEntries(Object.entries(row).filter(([k]) => !newColumns.includes(k)))));
  if (error && error.code !== "23505") throw new Error(`Couldn't save synced data (${error.code ?? "unknown"}).`);
  return !error;
}

const unknownColumn = (code?: string) => code === MISSING_COLUMN || code === "PGRST204";

async function loadSyncPosts(sb: Sb, accountId: string) {
  const posts: Row[] = [];
  const pageSize = 1000;
  let lastId: string | undefined;
  for (;;) {
    let query = sb.from("social_account_posts").select("*").eq("account_id", accountId).order("id").limit(pageSize);
    if (lastId) query = query.gt("id", lastId);
    const { data, error } = await query;
    databaseError(error);
    if (data) posts.push(...data);
    if ((data?.length ?? 0) < pageSize) return posts;
    lastId = String(data!.at(-1)!.id);
  }
}

/** Every link of this account's profile (the same profile linked to other gigs), this one included. */
async function profileHomes(sb: Sb, account: Row): Promise<ReelHome[]> {
  const toLink = (row: Row) => ({
    id: String(row.id), platform: String(row.platform), handle: String(row.handle), workerCode: String(row.worker_code),
    platformUserId: String(row.platform_user_id ?? "") || undefined, status: String(row.status), linkedAt: String(row.linked_at), gigId: String(row.gig_id),
  });
  const self = toLink(account);
  const { data, error } = await sb.from("linked_social_accounts").select("*").eq("worker_code", self.workerCode).limit(50);
  if (error) throw new Error(`Couldn't read linked accounts (${error.code ?? "unknown"}).`);
  const links = ((data ?? []) as Row[]).map(toLink).filter((link) => link.id === self.id || sameProfile(link, self));
  if (!links.some((link) => link.id === self.id)) links.push(self);
  if (links.length < 2) return links;
  const { data: gigs } = await sb.from("gigs").select("id,title,company").in("id", [...new Set(links.map((link) => link.gigId))]);
  const gigById = new Map(((gigs ?? []) as Row[]).map((gig) => [String(gig.id), gig]));
  return links.map((link) => ({ ...link, gigTitle: String(gigById.get(link.gigId)?.title ?? ""), company: String(gigById.get(link.gigId)?.company ?? "") }));
}

/**
 * Saves reels this sync found for the first time, each exactly once across the profile's links. A reel already
 * tracked anywhere is left where it is (unless it waits under a link that has since been unlinked: then it moves to
 * a live one). A new reel goes to the link chooseReelHome picks. Returns the reels saved on this account.
 */
export async function placeDiscoveredReels(sb: Sb, account: Row, discovered: ExternalPost[], source: "api" | "profile", now: Date): Promise<{ media: ExternalPost }[]> {
  if (!discovered.length) return [];
  const id = String(account.id);
  const save = (accountId: string, media: ExternalPost) => insertTolerant(
    sb,
    "social_account_posts",
    {
      account_id: accountId,
      url: media.url,
      caption: media.caption ?? "",
      posted_at: media.postedAt,
      views: media.views ?? null,
      views_captured_at: media.views !== undefined ? now.toISOString() : null,
      views_source: media.views !== undefined ? media.viewsSource ?? source : null,
      likes: media.likes ?? null,
      comments: media.comments ?? null,
      status: "submitted",
      submitted_by_worker: false,
      source,
      external_id: media.externalId,
    },
    ["source", "external_id", "views_captured_at", "views_source"],
  );
  const { data: existing, error } = await sb.from("social_account_posts").select("id,account_id,status,removed_at,reel_key")
    .in("reel_key", [...new Set(discovered.map((media) => reelKey(media.url)))]).is("duplicate_of", null);
  if (error) {
    if (!unknownColumn(error.code)) throw new Error(`Couldn't check for known reels (${error.code ?? "unknown"}).`);
    // Before 202612060001: every link keeps its own copy, as it always did.
    const placed: { media: ExternalPost }[] = [];
    for (const media of discovered) if (await save(id, media)) placed.push({ media });
    return placed;
  }
  const tracked = new Map(((existing ?? []) as Row[]).map((row) => [String(row.reel_key), row]));
  const homes = await profileHomes(sb, account);
  const placed: { media: ExternalPost }[] = [];
  for (const media of discovered) {
    const current = tracked.get(reelKey(media.url));
    if (current) {
      const holder = homes.find((home) => home.id === String(current.account_id));
      if (holder?.status !== "unlinked" || current.status !== "submitted" || current.removed_at) continue;
      const home = chooseReelHome(homes, media);
      if (!home) continue;
      const { error: moveError } = await sb.rpc("move_social_post", { p_post: String(current.id), p_account: home.id, p_by: "sync", p_note: "Its gig link was unlinked" });
      // Someone else decided first (a review, a removal): leave it.
      if (!moveError && home.id === id) placed.push({ media });
      continue;
    }
    const home = chooseReelHome(homes, media) ?? homes.find((link) => link.id === id);
    if (home && await save(home.id, media) && home.id === id) placed.push({ media });
  }
  return placed;
}

/** Counts never go down from a sync: a lower public reading leaves a higher saved (often manual) number alone. */
export const mergeSyncedCount = (saved: unknown, measured: number | undefined) =>
  measured === undefined ? undefined : saved == null || measured >= Number(saved) ? measured : undefined;

/**
 * Writes one reel's synced numbers through the database's monotonic merge (202610300004), which also skips no-op
 * writes. Before that migration is applied, falls back to the same rule applied here (not atomic with edits).
 */
async function applySyncedMetrics(sb: Sb, known: Row, media: ExternalPost, source: "api" | "profile", now: Date) {
  const { data, error } = await sb.rpc("apply_synced_post_metrics", {
    p_post: String(known.id), p_views: media.views ?? null, p_likes: media.likes ?? null, p_comments: media.comments ?? null,
    p_source: media.viewsSource ?? source, p_at: now.toISOString(), p_posted_at: media.postedAt ?? null, p_caption: media.caption ?? null,
  });
  if (!error) {
    // This row may have been pinned, edited or removed while the platform request was in flight.
    // The locked database result is authoritative for the snapshot as well as the reel itself.
    return data === null ? null : { views: n((data as Row).views) };
  }
  if (error.code !== "PGRST202" && error.code !== "42883") throw new Error(`Couldn't update a synced post (${error.code ?? "unknown"}).`);
  const views = known.views_pinned === true ? undefined : mergeSyncedCount(known.views, media.views);
  const likes = mergeSyncedCount(known.likes, media.likes);
  const comments = mergeSyncedCount(known.comments, media.comments);
  const { error: legacyError } = await sb
    .from("social_account_posts")
    .update({
      ...(views !== undefined ? { views, views_captured_at: now.toISOString(), views_source: media.viewsSource ?? source } : {}),
      ...(likes !== undefined ? { likes } : {}),
      ...(comments !== undefined ? { comments } : {}),
      ...(!known.posted_at && media.postedAt ? { posted_at: media.postedAt } : {}),
      ...(!known.caption && media.caption ? { caption: media.caption } : {}),
      updated_at: now.toISOString(),
    })
    .eq("id", String(known.id));
  if (legacyError) throw new Error(`Couldn't update a synced post (${legacyError.code ?? "unknown"}).`);
  return { views: views ?? n(known.views) };
}

/**
 * Pulls fresh numbers for one account: one snapshot (period figures are the change since the previous sync) and
 * per-post updates. New posts published after linking are added for review, so pay still needs a human decision.
 */
const runningSyncs = new Map<string, Promise<SyncState>>();

function syncFailure(account: Row, config: SyncConfig, error: unknown, now = Date.now()) {
  const code = classifySyncError(error);
  const failures = Math.max(0, Number(account.sync_failures) || 0) + 1;
  let message = error instanceof Error ? error.message : "Sync failed.";
  for (const secret of [config.youtubeApiKey, config.metaAccessToken]) if (secret) message = message.replaceAll(secret, "[redacted]");
  return { sync_status: "error", sync_error: message.slice(0, 300), sync_error_code: code, sync_failures: failures,
    next_sync_at: new Date(now + retryDelayMs(code, failures, String(account.id), error instanceof SocialSyncError ? error.retryAfterMs : 0)).toISOString() };
}

export async function syncAccount(sb: Sb, account: Row, configOverride?: SyncConfig, options: { claimed?: boolean; force?: boolean } = {}): Promise<SyncState> {
  const id = String(account.id);
  const running = runningSyncs.get(id);
  if (running) return running;
  const task = (async () => {
    if (account.status !== "active") return storedSyncState(account);
    if (account.sync_error_code === "rate_limited" && Date.parse(String(account.next_sync_at)) > Date.now()) return storedSyncState(account);
    const config = configOverride ?? await resolveSyncConfig();
    if (!providerFor(String(account.platform))?.configured(config)) return syncAvailability(String(account.platform), config) as SyncState;
    const claimed = options.claimed ? account : (await claimSyncAccounts(sb, config, 1, id, options.force !== false))[0];
    if (!claimed) return storedSyncState(account);
    return performSyncAccount(sb, { ...account, ...claimed }, config);
  })();
  runningSyncs.set(id, task);
  try { return await task; } finally { runningSyncs.delete(id); }
}

async function performSyncAccount(sb: Sb, account: Row, configOverride?: SyncConfig): Promise<SyncState> {
  const config = configOverride ?? (await resolveSyncConfig());
  const id = String(account.id);
  const provider = providerFor(String(account.platform));
  if (!provider) {
    await updateAccount(sb, id, { sync_status: "unsupported" });
    return { available: false, status: "unsupported" };
  }
  if (!provider.configured(config)) {
    await updateAccount(sb, id, { sync_status: "not_configured" });
    return { available: false, status: "not_configured" };
  }
  const now = new Date();
  const discoveryChecks: Row = {};
  try {
    const [{ data: previous, error: previousError }, posts] = await Promise.all([
      sb.from("social_account_snapshots").select("*").eq("account_id", id).in("source", ["api", "profile"]).order("captured_at", { ascending: false }).limit(1).maybeSingle(),
      loadSyncPosts(sb, id),
    ]);
    databaseError(previousError);
    // Only reels from the linking day on are discovered or refreshed; earlier ones are left as they are.
    const windowStart = trackingStart(String(account.linked_at));
    const instagram = accountPlatformFor(String(account.platform)).id === "instagram";
    // Removed reels stay known (so they're never re-discovered) but are never refreshed or counted.
    // Copies that aren't counted (the same reel counted on another gig) stay known but frozen, like removed ones.
    const inWindow = (post: Row) => !post.removed_at && !post.duplicate_of && reelTracking(post.posted_at ? String(post.posted_at) : undefined, String(account.linked_at)) !== "before_link";
    const trackedReels: TrackedInstagramReel[] = [];
    const ignoredReelIds = new Set<string>();
    if (instagram) {
      for (const post of posts) {
        const url = String(post.url ?? "");
        if (inWindow(post)) trackedReels.push({ url, needsViews: post.views == null, needsDate: !post.posted_at,
          lastCheckedAt: Math.max(Date.parse(String(post.instagram_views_checked_at)) || 0, Date.parse(String(post.views_captured_at)) || 0) });
        else {
          const reelId = externalPostId(url);
          if (reelId) ignoredReelIds.add(reelId);
        }
      }
    }
    // The saved username must still lead to the account that was linked. If it now belongs to someone else, none
    // of their numbers are saved here; the failure path looks for the linked account under its new name.
    const knownId = String(account.platform_user_id ?? "");
    const recentDiscoveryIds = Array.isArray(account.instagram_reel_discovery_checks) ? account.instagram_reel_discovery_checks as string[] : [];
    const fetched = await provider.fetch(String(account.handle), config, { trackedReels, ignoredReelIds, recentDiscoveryIds, publishedAfter: windowStart, ownerId: knownId });
    const readId = comparablePlatformUserId(String(account.platform), fetched.provider, fetched.externalId);
    if (knownId && readId && readId !== knownId) {
      throw new ProfileIdentityChangedError(`@${String(account.handle)} now belongs to a different ${accountPlatformFor(String(account.platform)).label} account. Looking for the linked account under its new username.`);
    }
    if (fetched.reelSync?.discoveryAttempts.length && "instagram_reel_discovery_checks" in account) {
      const attempts = fetched.reelSync.discoveryAttempts;
      discoveryChecks.instagram_reel_discovery_checks = [...recentDiscoveryIds.filter(id => !attempts.includes(id)), ...attempts].slice(-96);
    }
    const source = fetched.source ?? "api";
    const lastApi = previous?.source === source ? previous : null;
    const byCanonical = new Map<string, Row>();
    const byExternal = new Map<string, Row>();
    for (const post of posts) {
      const canonical = externalPostId(String(post.url));
      if (canonical && (!post.duplicate_of || !byCanonical.has(canonical))) byCanonical.set(canonical, post);
      const external = String(post.external_id || "");
      if (external) byExternal.set(external, post);
    }

    // Interactions and views gained on tracked reels since the last sync. Account-wide totals (a YouTube channel's
    // lifetime views) include reels from before linking, so period views come from tracked reels only.
    let interactionsGained = 0;
    let viewsGained = 0;
    let viewsMeasured = false;
    let discoveredReel = false;
    const discovered: ExternalPost[] = [];
    const latestViews = new Map(posts.filter(inWindow).map((post) => [String(post.id), post.views == null ? undefined : Number(post.views)]));
    for (const media of fetched.media) {
      // Older records can carry an API ID or stale alias. A matching permalink wins over that alias.
      const known = byCanonical.get(media.externalId) ?? byExternal.get(media.externalId);
      if (known && !inWindow(known)) continue;
      if (known && !known.posted_at && media.postedAt && reelTracking(media.postedAt, String(account.linked_at)) === "before_link") {
        // Its date is only known now and it predates linking: record the date and close it if it was waiting.
        const { error } = await sb
          .from("social_account_posts")
          .update({
            posted_at: media.postedAt,
            ...(known.status === "submitted" ? { status: "rejected", review_note: BEFORE_LINK_NOTE, reviewed_at: now.toISOString() } : {}),
            updated_at: now.toISOString(),
          })
          .eq("id", String(known.id));
        if (error) throw new Error(`Couldn't update a synced post (${error.code ?? "unknown"}).`);
        latestViews.delete(String(known.id));
        continue;
      }
      if (known) {
        const effective = await applySyncedMetrics(sb, known, media, source, now);
        if (effective === null) {
          latestViews.delete(String(known.id));
          continue;
        }
        interactionsGained += Math.max(0, (media.likes ?? 0) - Number(known.likes ?? 0)) + Math.max(0, (media.comments ?? 0) - Number(known.comments ?? 0));
        if (media.views !== undefined) {
          viewsMeasured = true;
          if (effective.views !== undefined && known.views != null) viewsGained += Math.max(0, effective.views - Number(known.views));
        }
        if (effective.views === undefined) latestViews.delete(String(known.id));
        else latestViews.set(String(known.id), effective.views);
      } else if (media.postedAt && windowStart !== undefined && Date.parse(media.postedAt) >= windowStart && (!instagram || media.url.includes('/reel/'))) {
        // Posted after linking: tracked automatically, pending the team's review for pay. Placed below, once.
        discovered.push(media);
      }
    }

    // A reel counts once across every gig this profile is linked to: it's placed on one link (maybe this one).
    for (const placed of await placeDiscoveredReels(sb, account, discovered, source, now)) {
      discoveredReel = true;
      if (placed.media.views !== undefined) {
        viewsMeasured = true;
        viewsGained += placed.media.views;
        latestViews.set(`new:${placed.media.externalId}`, placed.media.views);
      }
    }

    // A failed public probe still consumes its queue slot. Saving it separately cannot make old views look fresh.
    const attemptedPosts = (fetched.reelSync?.attemptedIds ?? []).flatMap(reelId => {
      const post = byCanonical.get(reelId);
      return post && inWindow(post) && "instagram_views_checked_at" in post ? [String(post.id)] : [];
    });
    if (attemptedPosts.length) {
      const at = now.toISOString();
      const { error } = await sb.from("social_account_posts").update({ instagram_views_checked_at: at })
        .eq("account_id", id).in("id", attemptedPosts).is("removed_at", null).is("duplicate_of", null)
        .or(`instagram_views_checked_at.is.null,instagram_views_checked_at.lt."${at}"`);
      databaseError(error);
    }

    // Each successful sync has a dated snapshot; missing metrics remain unavailable.
    const lastAt = lastApi ? Date.parse(String(lastApi.captured_at)) : 0;
    const partialFailure = fetched.reelSync?.rateLimit;
    // With only a partial reel read, keep the last profile snapshot and apply normal profile recovery/backoff.
    if (fetched.reelSync?.profileError) throw partialFailure ?? fetched.reelSync.profileError;
    if (now.getTime() - lastAt >= 60_000) {
      const days = lastApi ? (now.getTime() - lastAt) / 86_400_000 : 7;
      const trackedViews = [...latestViews.values()].filter((views): views is number => views !== undefined);
      const totalViews = trackedViews.length ? trackedViews.reduce((sum, views) => sum + views, 0) : undefined;
      await insertTolerant(
        sb,
        "social_account_snapshots",
        {
          account_id: id,
          captured_at: now.toISOString(),
          period_days: Math.min(90, Math.max(1, Math.round(days))),
          followers: fetched.followers ?? null,
          following: fetched.following ?? null,
          posts: fetched.posts ?? null,
          impressions: lastApi && viewsMeasured ? viewsGained : null,
          engagements: source === "api" && lastApi ? interactionsGained : null,
          source,
          note: fetched.note ?? "Synced automatically",
          total_views: totalViews ?? null,
        },
        ["total_views"],
      );
    }

    // First reading of the account's permanent ID: from now on a rename can't lose it.
    if (!knownId && readId && "platform_user_id" in account && account.sync_lock_token) {
      await recordPlatformUserId(sb, id, readId, String(account.sync_lock_token));
    }

    const finished = Date.now();
    const values = { sync_status: "ok", last_synced_at: new Date(finished).toISOString(), sync_error: "", sync_error_code: "", sync_failures: 0,
      // Recently approved reels and a new creator's first reel are checked most often; a reel just discovered here
      // is now waiting for review (see syncPriority).
      next_sync_at: new Date(finished + adaptiveSyncInterval(String(account.platform), syncPriority(discoveredReel ? [...posts, { status: "submitted" }] : posts, finished, account.linked_at))).toISOString(),
      sync_provider: fetched.provider ?? "youtube", sync_locked_until: null, sync_lock_token: null,
      ...discoveryChecks,
      ...("profile_health" in account ? { profile_health: { status: "healthy", checkedAt: new Date(finished).toISOString(), missingChecks: 0 } } : {}),
      ...(fetched.externalId ? { external_id: fetched.externalId } : {}),
      ...(partialFailure ? syncFailure(account, config, partialFailure, finished) : {}),
    };
    await updateAccount(sb, id, values, String(account.sync_lock_token));
    return storedSyncState({ ...account, ...values });
  } catch (error) {
    const failed = syncFailure(account, config, error);
    // A profile that disappeared, or an access-limited one not checked for six hours, may simply have a new name.
    const tracksIdentity = "platform_user_id" in account;
    const probeDue = accountPlatformFor(String(account.platform)).id === "instagram" && failed.sync_error_code === "login_required"
      && Date.now() - (Date.parse(String(account.identity_checked_at ?? "")) || 0) >= IDENTITY_PROBE_MS;
    if (tracksIdentity && (error instanceof ProfileNotFoundError || probeDue)) {
      try {
        const found = await findRenamedHandle(sb, account, config, { maxReels: error instanceof ProfileNotFoundError ? 3 : 1 });
        if (found) return storedSyncState(await applyRename(sb, account, found, "sync", { lockToken: String(account.sync_lock_token) }));
      } catch { /* Not resolved this time: the usual failure handling below applies and retries later. */ }
    }
    // A public Instagram page can omit an ID alias or return a missing-page response for an existing username.
    // Keep the link while the team reviews it. YouTube channel lookups still supply explicit absence through its API.
    const allowUnlink = accountPlatformFor(String(account.platform)).id !== "instagram";
    const health = error instanceof ProfileNotFoundError && "profile_health" in account ? recordMissingProfile(account.profile_health, Date.now(), allowUnlink) : null;
    const values = { ...failed,
      sync_locked_until: null, sync_lock_token: null,
      ...discoveryChecks,
      ...(tracksIdentity && (error instanceof ProfileNotFoundError || probeDue) ? { identity_checked_at: new Date().toISOString() } : {}) };
    if (health) Object.assign(values, {
      profile_health: health,
      ...(health.status === "missing" ? { status: "unlinked", next_sync_at: null, updated_at: new Date().toISOString() }
        : health.missingChecks === 1 ? { next_sync_at: new Date(Date.now() + PROFILE_MISSING_CONFIRM_MS).toISOString() } : {}),
    });
    // A failed attempt never advances last_synced_at or discards saved measurements.
    await updateAccount(sb, id, values, String(account.sync_lock_token));
    return storedSyncState({ ...account, ...values });
  }
}

/** Newest posting time among the account's tracked reels, including any just discovered. */
/** Determine refresh cadence separately from how frequently clients poll the saved data. */
export function accountSyncDue(account: Row, now: number, staleMs: number, viewerRefreshMs = 0): boolean {
  if (account.status !== "active") return false;
  if ((Date.parse(String(account.sync_locked_until)) || 0) > now) return false;
  const scheduled = Date.parse(String(account.next_sync_at));
  // The owner is looking: refresh a healthy account checked more than viewerRefreshMs ago, even on a slow tier.
  // Failing accounts keep their back-off, so a blocked profile is never hammered by page views.
  if (viewerRefreshMs > 0 && account.sync_status !== "error") {
    const lastTry = Math.max(Date.parse(String(account.last_sync_attempt_at)) || 0, Date.parse(String(account.last_synced_at)) || 0);
    if (now - lastTry >= viewerRefreshMs) return true;
  }
  if (Number.isFinite(scheduled)) return now >= scheduled;
  const last = account.last_synced_at ? Date.parse(String(account.last_synced_at)) : 0;
  if (!last || !Number.isFinite(last)) return true;
  const profile = accountPlatformFor(String(account.platform)).id === "instagram";
  const interval = account.sync_status === "error" ? (profile ? 30 * 60_000 : Math.max(staleMs, 30 * 60_000)) : profile ? 5 * 60_000 : staleMs;
  return now - last >= interval;
}

/** Syncs accounts whose data is older than `staleMs`, a few at a time, within an overall time budget. */
export async function syncStale(sb: Sb, accounts: Row[], staleMs: number, budgetMs: number, concurrency = 2, options: { viewer?: boolean } = {}) {
  const config = await resolveSyncConfig();
  const now = Date.now();
  const due = accounts.filter((a) => {
    return providerFor(String(a.platform))?.configured(config) && accountSyncDue(a, now, staleMs, options.viewer ? VIEWER_REFRESH_MS : 0);
  }).sort((a, b) => (Date.parse(String(a.next_sync_at ?? a.last_sync_attempt_at ?? a.last_synced_at)) || 0) - (Date.parse(String(b.next_sync_at ?? b.last_sync_attempt_at ?? b.last_synced_at)) || 0));
  const deadline = now + budgetMs;
  let synced = 0;
  let failed = 0;
  const width = Math.max(1, Math.min(4, concurrency));
  for (let i = 0; i < due.length && (i === 0 || Date.now() + 10_000 < deadline); i += width) {
    const results = await Promise.allSettled(due.slice(i, i + width).map((a) => syncAccount(sb, a, config, { force: false })));
    synced += results.filter(r => r.status === "fulfilled" && r.value.status === "ok").length;
    failed += results.filter(r => r.status === "rejected" || r.value.status === "error").length;
  }
  return { due: due.length, synced, failed };
}

/** No row cap or page-visit dependency: oldest deadlines are claimed directly from the whole database. */
export async function runScheduledSocialSync(sb: Sb = supabaseAdmin(), configOverride?: SyncConfig, budgetMs = 25_000) {
  const config = configOverride ?? await resolveSyncConfig();
  const started = Date.now();
  const { error } = await sb.from("social_sync_scheduler_state").upsert({ id: true, last_started_at: new Date(started).toISOString() });
  databaseError(error);
  let processed = 0, synced = 0, failed = 0;
  // Claim only a batch we can actually start. Expired leases recover after a crashed process.
  while (processed < 12 && (processed === 0 || Date.now() + 12_000 < started + budgetMs)) {
    const accounts = await claimSyncAccounts(sb, config, 2);
    if (!accounts.length) break;
    const results = await Promise.allSettled(accounts.map(account => syncAccount(sb, account, config, { claimed: true })));
    processed += accounts.length;
    synced += results.filter(result => result.status === "fulfilled" && result.value.status === "ok").length;
    failed += results.filter(result => result.status === "rejected" || result.value.status === "error").length;
  }
  // Spare time looks for one missing profile under a new username.
  if (Date.now() + 15_000 < started + budgetMs) await recheckMissingAccounts(sb, config, 1).catch(() => undefined);
  const { error: finishError } = await sb.from("social_sync_scheduler_state").upsert({ id: true, last_finished_at: new Date().toISOString(), processed, synced, failed });
  databaseError(finishError);
  return { processed, synced, failed, durationMs: Date.now() - started };
}
