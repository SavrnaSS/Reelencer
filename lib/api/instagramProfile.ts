import "server-only";
import { canonicalInstagramReelUrl } from "@/lib/socialAnalytics";
import { ProfileIdentityChangedError, ProfileNotFoundError, SocialSyncError } from "@/lib/socialSyncSchedule";
import { matchesAccountOwnershipCode } from "@/lib/accountOwnershipCode";
import type { AccountOwnershipSource } from "@/lib/accountSetup";

type Row = Record<string, unknown>;
export type ProfilePost = { externalId: string; url: string; caption?: string; postedAt?: string; views?: number; likes?: number; comments?: number; pinnedOnReelsTab?: boolean };
export type InstagramProfile = { externalId?: string; followers?: number; following?: number; posts?: number; biography?: string; isPrivate?: boolean; source?: AccountOwnershipSource; media: ProfilePost[]; note: string };

export function normalizeInstagramHandle(input: string): string {
  const handle = input.trim().replace(/^@/, "");
  if (!/^(?!.*\.\.)(?!\.)(?!.*\.$)[a-zA-Z0-9._]{1,30}$/.test(handle)) throw new Error("Enter a valid Instagram handle, without a URL.");
  return handle.toLowerCase();
}

function count(value: unknown): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const match = String(value).trim().replace(/,/g, "").match(/^(\d+(?:\.\d+)?)\s*([kmb])?$/i);
  if (!match) return undefined;
  const result = Number(match[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[match[2]?.toLowerCase()] ?? 1);
  return Number.isSafeInteger(Math.round(result)) ? Math.round(result) : undefined;
}
function highestCount(values: unknown[]): number | undefined {
  const readable = values.map(count).filter((value): value is number => value !== undefined);
  return readable.length ? Math.max(...readable) : undefined;
}
const row = (value: unknown): Row => value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const decode = (value: string) => value.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (all, n) => Number(n) <= 0x10ffff ? String.fromCodePoint(Number(n)) : all);

function isRequestedProfile(value: Row, handle: string): boolean {
  // Profile embeds summarise the account as { username, followers_count, posts_count, owner_id }.
  return String(value.username ?? "").toLowerCase() === handle && Boolean(value.edge_followed_by || value.follower_count !== undefined
    || value.followers_count !== undefined || value.posts_count !== undefined || value.media_count !== undefined
    || value.edge_owner_to_timeline_media || value.polaris_clips_connection || value.is_private !== undefined);
}

/** Reels-tab nodes omit usernames, but their numeric owner must match the requested profile's id or pk. */
function numericOwnerId(value: unknown): string | undefined {
  if (typeof value !== "string" && (typeof value !== "number" || !Number.isSafeInteger(value))) return undefined;
  const id = String(value);
  return /^[1-9]\d{0,39}$/.test(id) ? id : undefined;
}

function profileOwnerIds(objects: Row[], handle: string): Set<string> {
  return new Set(objects.filter(object => isRequestedProfile(object, handle)).flatMap(object => [object.id, object.pk, object.owner_id])
    .map(numericOwnerId).filter((value): value is string => value !== undefined));
}

function belongsToProfile(post: Row, handle: string, ownerIds: ReadonlySet<string>, inOwnTimeline = false): boolean {
  const owners = [row(post.owner), row(post.user)];
  const names = owners.flatMap(owner => typeof owner.username === "string" && owner.username ? [owner.username.toLowerCase()] : []);
  if (names.some(name => name !== handle)) return false;
  const ids = [post.owner_id, post.user_id, ...owners.flatMap(owner => [owner.id, owner.pk])];
  const matchesId = ids.some(value => {
    const id = numericOwnerId(value);
    return id !== undefined && ownerIds.has(id);
  });
  const hasId = ids.some(value => value != null);
  if (ownerIds.size && hasId && !matchesId) return false;
  return names.length > 0 || matchesId || (inOwnTimeline && !hasId);
}

function embeddedObjects(html: string): Row[] {
  const objects: Row[] = [];
  const visit = (value: unknown, depth = 0, key = "") => {
    if (depth > 35 || objects.length >= 30_000) return;
    if (typeof value === "string" && value.length <= 1_000_000 && /^[\[{]/.test(value.trim())) {
      // Only transport envelopes may contain JSON strings. Captions and bios are user-controlled.
      if (key !== "data" && key !== "contextJSON") return;
      try { visit(JSON.parse(value), depth + 1, key); } catch { /* Captions and other plain text are not JSON. */ }
      return;
    }
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { for (const child of value) visit(child, depth + 1); return; }
    objects.push(value as Row);
    for (const [childKey, child] of Object.entries(value)) visit(child, depth + 1, childKey);
  };
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const script = match[1].trim();
    const additional = script.match(/^window\.__additionalDataLoaded\(\s*["'][^"']{0,200}["']\s*,\s*([\s\S]+)\)\s*;?$/);
    const candidate = additional?.[1] ?? (script.startsWith("window._sharedData") ? script.replace(/^window\._sharedData\s*=\s*/, "").replace(/;\s*$/, "") : script);
    try { visit(JSON.parse(candidate)); } catch {
      // Public embeds put JSON inside a ServerJS call. Parse only its quoted data string;
      // executing the script would run untrusted code and isn't necessary.
      for (const payload of script.matchAll(/"contextJSON"\s*:\s*("(?:\\.|[^"\\])*")/g)) {
        if (payload[1].length > 1_000_000) continue;
        try { visit(JSON.parse(payload[1]), 0, "contextJSON"); } catch { /* Ignore malformed embedded data. */ }
      }
    }
  }
  return objects;
}

function shortcode(post: Row): string | undefined {
  const code = post.shortcode ?? post.code ?? (typeof post.permalink === "string" ? postPath(post.permalink)?.split("/")[2] : undefined);
  return typeof code === "string" && /^[\w-]{1,100}$/.test(code) ? code : undefined;
}

function mediaFromObject(post: Row, code: string): ProfilePost {
  const timestamp = Number(post.taken_at_timestamp ?? post.taken_at);
  const date = new Date(timestamp >= 1e12 ? timestamp : timestamp * 1000);
  const captions = row(post.edge_media_to_caption).edges;
  const caption = Array.isArray(captions) ? row(row(captions[0]).node).text : row(post.caption).text;
  const isReel = post.is_video === true || post.product_type === "clips" || post.media_type === 2 || post.__typename === "GraphVideo"
    || (typeof post.permalink === "string" && postPath(post.permalink)?.startsWith("/reel/"));
  const clips = row(post.clips_metadata);
  return {
    externalId: `ig:${code}`, url: `https://www.instagram.com/${isReel ? "reel" : "p"}/${code}/`,
    caption: typeof caption === "string" ? caption.split("\n")[0].slice(0, 300) : undefined,
    postedAt: timestamp > 0 && Number.isFinite(date.getTime()) && date.getTime() <= Date.now() ? date.toISOString() : undefined,
    // Instagram can include a lagging legacy view counter beside a newer play counter.
    views: highestCount([post.video_view_count, post.video_play_count, post.play_count, post.ig_play_count, post.view_count,
      clips.video_view_count, clips.video_play_count, clips.play_count, clips.ig_play_count, clips.view_count]),
    likes: post.like_and_view_counts_disabled === true ? undefined : count(row(post.edge_liked_by).count ?? row(post.edge_media_preview_like).count ?? post.like_count),
    comments: count(row(post.edge_media_to_comment).count ?? post.comment_count),
    pinnedOnReelsTab: Array.isArray(post.clips_tab_pinned_user_ids) ? post.clips_tab_pinned_user_ids.length > 0 : undefined,
  };
}

function* profileMedia(objects: Row[], handle: string, ownerIds: ReadonlySet<string>): Generator<ProfilePost> {
  for (const profile of objects.filter(object => isRequestedProfile(object, handle))) {
    const edges = row(profile.edge_owner_to_timeline_media).edges;
    const timeline = [
      ...(Array.isArray(edges) ? edges.map(edge => row(row(edge).node)) : []),
      ...(Array.isArray(profile.graphql_media) ? profile.graphql_media.map(row) : []),
    ];
    for (const post of timeline) {
      const code = shortcode(post);
      if (code && belongsToProfile(post, handle, ownerIds, true)) yield mediaFromObject(post, code);
    }
  }
  for (const post of objects) {
    const code = shortcode(post);
    if (code && belongsToProfile(post, handle, ownerIds)) yield mediaFromObject(post, code);
  }
}

function extractProfileCounts(html: string, handle: string, objects: Row[]): InstagramProfile {
  // A full profile object (bio, privacy) wins over the embed's short summary when both are present.
  const matches = objects.filter(object => isRequestedProfile(object, handle));
  const profile = matches.find(object => object.followers_count === undefined && object.posts_count === undefined) ?? matches[0];
  const result: InstagramProfile = {
    externalId: numericOwnerId(profile?.id) ?? numericOwnerId(profile?.pk) ?? numericOwnerId(profile?.owner_id),
    followers: count(row(profile?.edge_followed_by).count ?? profile?.follower_count ?? profile?.followers_count),
    following: count(row(profile?.edge_follow).count ?? profile?.following_count),
    posts: count(row(profile?.edge_owner_to_timeline_media).count ?? profile?.media_count ?? profile?.all_media_count ?? profile?.posts_count),
    biography: typeof profile?.biography === "string" ? profile.biography.slice(0, 600) : undefined,
    isPrivate: typeof profile?.is_private === "boolean" ? profile.is_private : undefined,
    media: [],
    note: "Read from public Instagram profile. Hidden metrics are unavailable; abbreviated counts may be rounded.",
  };
  let identified = !!profile;
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs: Record<string, string> = {};
    for (const attr of match[0].matchAll(/([\w:-]+)\s*=\s*(["'])([\s\S]*?)\2/g)) attrs[attr[1].toLowerCase()] = decode(attr[3]);
    if (!/^(og:description|description)$/i.test(attrs.property || attrs.name || "")) continue;
    const description = attrs.content || "";
    if (!description.toLowerCase().includes(`@${handle}`) || new RegExp(`@${handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[a-z0-9._]`, "i").test(description)) continue;
    identified = true;
    result.followers ??= count(description.match(/([\d,.]+\s*[kmb]?)\s+followers\b/i)?.[1]);
    result.following ??= count(description.match(/([\d,.]+\s*[kmb]?)\s+following\b/i)?.[1]);
    result.posts ??= count(description.match(/([\d,.]+\s*[kmb]?)\s+posts\b/i)?.[1]);
  }
  if (!identified || [result.followers, result.following, result.posts].every((v) => v === undefined)) {
    throw new Error("Instagram did not expose readable counts for this handle. Check the handle or update from screenshots; the profile may require login.");
  }
  if (profile?.is_private === true) {
    result.note = "Public profile counts only: this Instagram account is private. Use screenshots for post insights.";
  }
  return result;
}

/** Read profile counts and owner-verified media from public Instagram HTML. */
export function extractInstagramProfile(html: string, input: string): InstagramProfile {
  const handle = normalizeInstagramHandle(input);
  const objects = embeddedObjects(html);
  const result = extractProfileCounts(html, handle, objects);
  if (result.isPrivate) return result;
  const seen = new Map<string, ProfilePost>();
  for (const post of profileMedia(objects, handle, profileOwnerIds(objects, handle))) {
    if (seen.has(post.externalId) || seen.size < 25) seen.set(post.externalId, mergeReelReadings(seen.get(post.externalId), post)!);
  }
  return { ...result, media: [...seen.values()] };
}

async function readPage(path: string, signal: AbortSignal): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`https://www.instagram.com${path}`, {
      headers: { Accept: "text/html", "Accept-Language": "en-US,en;q=0.9" },
      signal, cache: "no-store", redirect: "manual",
    });
  } catch {
    if (signal.aborted) throw new SocialSyncError("Instagram's profile read timed out. Please try again shortly.", "timeout");
    throw new SocialSyncError("Instagram profile could not be reached. Please try again shortly.", "unavailable");
  }
  if (response.status === 429) {
    const retry = response.headers.get("retry-after");
    const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000 : retry ? Math.max(0, Date.parse(retry) - Date.now()) : 0;
    throw new SocialSyncError("Instagram has temporarily limited profile reads. Automatic sync will retry later; use screenshots meanwhile.", "rate_limited", delay || 0);
  }
  if (response.status >= 300 && response.status < 400) throw new SocialSyncError("Instagram redirected this profile read to a page that may require login. Connect the Instagram API in Auto-sync for eligible professional accounts, or add insight screenshots.", "login_required");
  if (response.status === 401 || response.status === 403) throw new SocialSyncError("Instagram requires login to read this profile from the server.", "login_required");
  if ((response.status === 404 || response.status === 410) && /^\/[a-zA-Z0-9._]+\/$/.test(path)) throw new ProfileNotFoundError("Instagram could not find this profile. Check whether its username changed.");
  if (!response.ok) throw new Error(`Instagram profile is unavailable (${response.status}). Check the handle or update from screenshots.`);
  if (!response.headers.get("content-type")?.includes("text/html")) throw new Error("Instagram returned an unreadable profile page.");
  // Bound untrusted response size without first buffering an unlimited body.
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Instagram returned an empty profile page.");
  const decoder = new TextDecoder();
  let html = "", bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4_000_000) throw new Error("Instagram profile page exceeded the reading limit.");
      html += decoder.decode(value, { stream: true });
    }
    html += decoder.decode();
  } catch (error) {
    if (signal.aborted) throw new SocialSyncError("Instagram's profile response timed out. Please try again shortly.", "timeout");
    throw error;
  } finally { await reader.cancel().catch(() => undefined); }
  return html;
}

function pageMetadata(html: string): Record<string, string> {
  const metadata: Record<string, string> = {};
  for (const tag of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs: Record<string, string> = {};
    for (const attr of tag[0].matchAll(/([\w:-]+)\s*=\s*(["'])([\s\S]*?)\2/g)) attrs[attr[1].toLowerCase()] = decode(attr[3]);
    metadata[attrs.property || attrs.name || ""] = attrs.content || "";
  }
  return metadata;
}

function postDescription(metadata: Record<string, string>) {
  const description = metadata["og:description"] || metadata.description || "";
  const header = description.match(/^(?:([\d,.][\w, .]*?)\s+-\s+)?@?([a-z0-9._]{1,30}) on (?:[a-z]+ \d{1,2}, \d{4}|\d{4}-\d{2}-\d{2})\b/i);
  return { author: header?.[2].toLowerCase(), counts: header?.[1] ?? "" };
}

/** A post must match both the requested shortcode and its author before metrics are accepted. */
export function extractInstagramPost(html: string, input: string, code: string, knownOwnerIds: ReadonlySet<string> = new Set()): ProfilePost | undefined {
  const handle = normalizeInstagramHandle(input);
  if (!/^[\w-]{1,100}$/.test(code)) return undefined;
  const objects = embeddedObjects(html);
  const ownerIds = profileOwnerIds(objects, handle);
  if (knownOwnerIds.size && ownerIds.size && ![...ownerIds].some(id => knownOwnerIds.has(id))) return undefined;
  for (const id of knownOwnerIds) ownerIds.add(id);
  const metadata = pageMetadata(html);
  const canonical = postPath((metadata["og:url"] || "").replace(/\/embed(?:\/captioned)?\/?(?=[?#]|$)/, "/"));
  const { author, counts } = postDescription(metadata);
  const verifiedHeader = canonical?.split("/")[2] === code && author === handle;
  let result: ProfilePost | undefined;
  for (const post of objects) {
    if (shortcode(post) === code && belongsToProfile(post, handle, ownerIds, verifiedHeader)) result = mergeReelReadings(result, mediaFromObject(post, code));
  }
  // JSON-LD embeds the publisher and InteractionCounter records on some public reel pages.
  for (const object of objects) {
    const path = postPath(String(object.url ?? object['@id'] ?? ""));
    if (path?.split('/')[2] !== code) continue;
    const authors = Array.isArray(object.author) ? object.author : [object.author];
    if (!authors.some((author) => {
      const a = row(author);
      return String(a.alternateName ?? "").replace(/^@/, "").toLowerCase() === handle || String(a.url ?? a['@id'] ?? "").replace(/\/$/, "").toLowerCase() === `https://www.instagram.com/${handle}` || String(a.url ?? "").replace(/\/$/, "").toLowerCase() === `https://instagram.com/${handle}`;
    })) continue;
    const media: ProfilePost = { externalId: `ig:${code}`, url: `https://www.instagram.com${path}` };
    const interactions = Array.isArray(object.interactionStatistic) ? object.interactionStatistic : [object.interactionStatistic];
    for (const interaction of interactions) {
      const i = row(interaction);
      const type = String(row(i.interactionType)['@type'] ?? row(i.interactionType)['@id'] ?? i.interactionType ?? "").split(/[/:#]/).filter(Boolean).at(-1);
      const value = count(i.userInteractionCount);
      if (type === "WatchAction" || type === "ViewAction") media.views = highestCount([media.views, value]);
      if (type === "LikeAction") media.likes = highestCount([media.likes, value]);
      if (type === "CommentAction") media.comments = highestCount([media.comments, value]);
    }
    const published = object.uploadDate ?? object.datePublished;
    const date = typeof published === "string" ? new Date(published) : undefined;
    if (date && Number.isFinite(date.getTime()) && date.getTime() <= Date.now()) media.postedAt = date.toISOString();
    if (typeof object.caption === "string") media.caption = object.caption.slice(0, 300);
    result = mergeReelReadings(result, media);
  }
  if (verifiedHeader) {
    const media: ProfilePost = { externalId: `ig:${code}`, url: `https://www.instagram.com${canonical}` };
    media.likes = result?.likes ?? count(counts.match(/(?:^|,\s*)([\d,.]+\s*[kmb]?)\s+likes\b/i)?.[1]);
    media.comments = result?.comments ?? count(counts.match(/(?:^|,\s*)([\d,.]+\s*[kmb]?)\s+comments\b/i)?.[1]);
    media.views = result?.views ?? count(counts.match(/(?:^|,\s*)([\d,.]+\s*[kmb]?)\s+(?:views|plays)\b/i)?.[1]);
    result = mergeReelReadings(result, media);
  }
  return result;
}

function postPath(input: string): string | undefined {
  try {
    const url = new URL(input, "https://www.instagram.com");
    if (!["instagram.com", "www.instagram.com", "m.instagram.com"].includes(url.hostname) || url.protocol !== "https:" || url.username || url.password || url.port) return undefined;
    const match = url.pathname.match(/^\/(reel|reels|p)\/([\w-]{1,100})\/?$/);
    return match ? `/${match[1] === "reels" ? "reel" : match[1]}/${match[2]}/` : undefined;
  } catch { return undefined; }
}

const rateLimited = (error: unknown): error is SocialSyncError => error instanceof SocialSyncError && error.code === "rate_limited";
const loginRequired = (error: unknown) => error instanceof SocialSyncError && error.code === "login_required";

/** Fetch a submitted reel directly; its owner and shortcode must match before any numbers are accepted. */
/**
 * Combines two public readings of one reel. Embeds and reel pages count differently (an embed can show 1 comment
 * while the page shows 2), so each count keeps the higher reading; other fields take the newer defined value.
 */
export function mergeReelReadings(base: ProfilePost | undefined, next: ProfilePost | undefined): ProfilePost | undefined {
  if (!base || !next) return base ?? next;
  const merged = { ...base, ...Object.fromEntries(Object.entries(next).filter(([, value]) => value !== undefined)) } as ProfilePost;
  if (base.url.includes('/reel/') && !next.url.includes('/reel/')) merged.url = base.url;
  for (const key of ["views", "likes", "comments"] as const) {
    const values = [base[key], next[key]].filter((value): value is number => value !== undefined);
    if (values.length) merged[key] = Math.max(...values);
  }
  return merged;
}

type ReelReadOptions = { signal?: AbortSignal; ownerId?: string };

export async function fetchInstagramReel(input: string, url: string, options: ReelReadOptions = {}): Promise<ProfilePost | undefined> {
  const handle = normalizeInstagramHandle(input);
  const canonical = canonicalInstagramReelUrl(url);
  if (!canonical) throw new Error("Paste a valid Instagram reel link.");
  const path = new URL(canonical).pathname;
  const code = path.split("/")[2];
  const signal = AbortSignal.any([AbortSignal.timeout(8000), ...(options.signal ? [options.signal] : [])]);
  const ownerId = numericOwnerId(options.ownerId);
  const ownerIds = new Set(ownerId ? [ownerId] : []);
  let result: ProfilePost | undefined;
  let lastError: unknown;
  for (const page of [`${path}embed/`, path, `/${handle}/reels/`, `${path}embed/captioned/`]) {
    if (signal.aborted || (page.endsWith("/captioned/") && (result?.views !== undefined || (!result && !lastError)))) break;
    try {
      const html = await readPage(page, AbortSignal.any([signal, AbortSignal.timeout(2000)]));
      result = mergeReelReadings(result, extractInstagramPost(html, handle, code, ownerIds));
    } catch (error) {
      lastError = error;
      if (rateLimited(error)) break;
    }
  }
  if (!result && lastError) throw lastError;
  return result ? { ...result, url: canonical } : undefined;
}

export type TrackedInstagramReel = { url: string; needsViews: boolean; needsDate?: boolean; lastCheckedAt: number };
export type InstagramReelSync = { attemptedIds: string[]; discoveryAttempts: string[]; profileError?: unknown; rateLimit?: SocialSyncError };
type ProfileReadOptions = ReelReadOptions & {
  publishedAfter?: number;
  ignoredReelIds?: ReadonlySet<string>;
  recentDiscoveryIds?: readonly string[];
  apiProfile?: InstagramProfile;
};

const REELS_PER_SYNC = 6;

export async function fetchInstagramProfile(
  input: string,
  trackedReels: readonly (string | TrackedInstagramReel)[] = [],
  options: ProfileReadOptions = {},
): Promise<InstagramProfile & { reelSync: InstagramReelSync }> {
  const handle = normalizeInstagramHandle(input);
  const signal = AbortSignal.any([AbortSignal.timeout(8000), ...(options.signal ? [options.signal] : [])]);
  const reelSync: InstagramReelSync = { attemptedIds: [], discoveryAttempts: [] };
  const read = async (path: string, timeout: number) => {
    try {
      return await readPage(path, AbortSignal.any([signal, AbortSignal.timeout(timeout)]));
    } catch (error) {
      if (rateLimited(error) && (!reelSync.rateLimit || error.retryAfterMs > reelSync.rateLimit.retryAfterMs)) reelSync.rateLimit = error;
      throw error;
    }
  };

  const ownerId = numericOwnerId(options.ownerId);
  const ownerIds = new Set(ownerId ? [ownerId] : []);
  let profile = options.apiProfile;
  let usedProfileEmbed = false;
  const readings = new Map(profile?.media.map(post => [post.externalId, post]));
  const links = new Map<string, string>();
  const reelsTabIds = new Set<string>();
  const merge = (reading: ProfilePost) => {
    readings.set(reading.externalId, mergeReelReadings(readings.get(reading.externalId), reading)!);
  };
  const collect = (html: string, objects: Row[], ids: ReadonlySet<string>, reelsTab = false) => {
    if (ids.size && ownerIds.size && ![...ids].some(id => ownerIds.has(id))) return;
    for (const id of ids) ownerIds.add(id);
    for (const post of profileMedia(objects, handle, ownerIds)) {
      merge(post);
      if (reelsTab) reelsTabIds.add(post.externalId);
    }
    for (const link of html.matchAll(/<a\b[^>]*href\s*=\s*(["'])([^"']+)\1/gi)) {
      const path = postPath(decode(link[2]));
      if (!path?.startsWith("/reel/")) continue;
      const id = `ig:${path.split("/")[2]}`;
      links.set(id, path);
      if (reelsTab) reelsTabIds.add(id);
    }
  };
  const collectFeed = (html: string, reelsTab = false) => {
    const objects = embeddedObjects(html);
    collect(html, objects, profileOwnerIds(objects, handle), reelsTab);
  };
  const readProfile = async (path: string, timeout: number, requireIdMatch = false) => {
    const html = await read(path, timeout);
    const objects = embeddedObjects(html);
    const ids = profileOwnerIds(objects, handle);
    const result = extractProfileCounts(html, handle, objects);
    if (ownerId && (ids.size || requireIdMatch) && !ids.has(ownerId)) {
      throw new ProfileIdentityChangedError(`@${handle} now belongs to a different Instagram account. Looking for the linked account under its new username.`);
    }
    if (ownerId && ids.has(ownerId)) result.externalId = ownerId;
    if (!result.isPrivate) collect(html, objects, ids);
    return result;
  };

  if (!profile) {
    try { profile = await readProfile(`/${handle}/`, 2600); }
    catch (error) {
      if (signal.aborted || rateLimited(error)) throw error;
      usedProfileEmbed = true;
      try {
        // Public profile pages and embeds can show different IDs for the same user. A conflicting first read
        // needs a positive match on the fallback before any of the fallback's figures can be saved.
        profile = await readProfile(`/${handle}/embed/`, 1600, error instanceof ProfileIdentityChangedError);
        profile.note += " Read from the public profile embed because the main profile was unavailable.";
      } catch (fallbackError) {
        if (rateLimited(fallbackError)) throw fallbackError;
        if (error instanceof ProfileNotFoundError) throw error;
        if (fallbackError instanceof ProfileIdentityChangedError) throw fallbackError;
        reelSync.profileError = error;
      }
    }
  }
  if (profile?.isPrivate) return { ...profile, reelSync };

  // Read the shared surfaces once. A login wall on one public surface can leave the others readable.
  let reelsTabWalled = false;
  if (profile?.posts !== 0 || trackedReels.length) {
    if (!signal.aborted) {
      try { collectFeed(await read(`/${handle}/reels/`, 1400), true); }
      catch (error) { reelsTabWalled = loginRequired(error); }
    }
    if (!usedProfileEmbed && !reelSync.rateLimit && !signal.aborted) {
      try { collectFeed(await read(`/${handle}/embed/`, 1200)); }
      catch {
        // The Reels tab and saved reel URLs remain usable.
      }
    }
  }

  const tracked = new Map<string, TrackedInstagramReel & { id: string; path: string }>();
  for (const reel of trackedReels) {
    const target = typeof reel === "string" ? { url: reel, needsViews: false, lastCheckedAt: 0 } : reel;
    const path = postPath(target.url);
    if (!path) continue;
    const id = `ig:${path.split("/")[2]}`;
    if (!tracked.has(id)) tracked.set(id, { ...target, id, path });
  }
  const known = [...tracked.values()].sort((a, b) => a.lastCheckedAt - b.lastCheckedAt);
  const urgent = known.filter(reel => reel.needsViews && !readings.get(reel.id)?.views).slice(0, 2);
  const urgentIds = new Set(urgent.map(reel => reel.id));
  for (const post of readings.values()) {
    const path = postPath(post.url);
    if (path?.startsWith("/reel/")) links.set(post.externalId, path);
  }
  const newSlots = known.length ? Math.max(2, REELS_PER_SYNC - known.length) : REELS_PER_SYNC;
  const recentDiscovery = new Map(options.recentDiscoveryIds?.map((id, index) => [id, index]));
  const publication = (id: string) => Date.parse(readings.get(id)?.postedAt ?? "") || 0;
  const discoveryRank = (id: string) => readings.get(id)?.pinnedOnReelsTab ? 2 : reelsTabIds.has(id) ? 0 : 1;
  const discovered = [...links].filter(([id]) => {
    if (tracked.has(id) || options.ignoredReelIds?.has(id)) return false;
    const reading = readings.get(id);
    if (!reading?.postedAt) return true;
    return reading.views === undefined && (options.publishedAfter === undefined || Date.parse(reading.postedAt) >= options.publishedAfter);
  }).sort(([a], [b]) => {
    return (recentDiscovery.get(a) ?? -1) - (recentDiscovery.get(b) ?? -1) || publication(b) - publication(a) || discoveryRank(a) - discoveryRank(b);
  }).slice(0, newSlots).map(([id, path]) => ({ id, path }));
  const targets = [...urgent, ...discovered, ...known.filter(reel => !urgentIds.has(reel.id))].slice(0, REELS_PER_SYNC);

  let checked = 0, unavailable = 0;
  for (let index = 0; index < targets.length && !signal.aborted && !reelSync.rateLimit; index += 2) {
    await Promise.all(targets.slice(index, index + 2).map(async ({ id, path }) => {
      const code = id.slice(3);
      const saved = tracked.get(id);
      (saved ? reelSync.attemptedIds : reelSync.discoveryAttempts).push(id);
      let reading = readings.get(id);
      const readReel = async (page: string) => {
        if (reelSync.rateLimit || signal.aborted) return;
        try {
          const html = await read(page, 1250);
          const found = extractInstagramPost(html, handle, code, ownerIds);
          if (found) reading = mergeReelReadings(reading, { ...found, url: `https://www.instagram.com${path}` });
        } catch {
          // Keep verified readings from other surfaces.
        }
      };
      await readReel(`${path}embed/`);
      const incomplete = () => reading?.views === undefined || ((!saved || saved.needsDate) && !reading.postedAt);
      // Existing reels can have a newer full-page count. After a tab login wall, reserve that fallback for gaps.
      if (incomplete() || (saved && !reelsTabWalled)) await readReel(path);
      if (incomplete()) await readReel(`${path}embed/captioned/`);
      if (reading) readings.set(id, reading);
      checked++;
      if (reading?.views === undefined) unavailable++;
    }));
  }

  if (!profile && !tracked.size && !readings.size) throw reelSync.rateLimit ?? reelSync.profileError;
  const result = profile ?? { media: [], note: "Instagram profile counts were unavailable. Verified reel metrics were read separately." };
  let note = result.note;
  if (checked) note += ` Checked ${checked} public reels; ${unavailable} did not expose verified view counts.`;
  if (reelSync.rateLimit) note += " Additional reel reads paused until Instagram's retry window.";
  else if (reelsTabWalled) note += " Instagram asked for login on the Reels tab. Available reel counts came from public embeds or reel pages.";
  else if (!readings.size) note += " No reel links exposed on this profile; add a reel link to track its public metrics.";
  return { ...result, media: [...readings.values()], note, reelSync };
}

type InstagramProfileSummary = Omit<InstagramProfile, "media"> & { codeFound?: boolean };

function biographyFromProfile(profile: Row): string | undefined {
  const plain = typeof profile.biography === "string" ? profile.biography : undefined;
  const entities = row(profile.biography_with_entities).raw_text;
  // An empty legacy field can sit beside the populated modern field in the same profile.
  const biography = plain?.trim() ? plain : typeof entities === "string" && entities.trim() ? entities : plain ?? entities;
  return typeof biography === "string" ? biography.slice(0, 4000) : undefined;
}

/** Actual biography fields for the exact account; follower counts are not a prerequisite for ownership. */
export function extractInstagramProfileSummary(html: string, input: string, ownerId?: string): Omit<InstagramProfile, "media"> {
  const handle = normalizeInstagramHandle(input);
  const objects = embeddedObjects(html);
  const profiles = objects.filter(object => String(object.username ?? "").toLowerCase() === handle);
  // Public responses can contain an early profile stub before the complete account object.
  const profile = profiles.find(object => biographyFromProfile(object)?.trim())
    ?? profiles.find(object => biographyFromProfile(object) !== undefined) ?? profiles.find(object => isRequestedProfile(object, handle));
  const knownId = numericOwnerId(ownerId);
  const identity = knownId && profileOwnerIds(objects, handle).has(knownId) ? knownId : profile?.id ?? profile?.pk ?? profile?.owner_id;
  const summary: Omit<InstagramProfile, "media"> = {
    externalId: (typeof identity === "string" || typeof identity === "number") && String(identity).length <= 100 ? String(identity) : undefined,
    followers: count(row(profile?.edge_followed_by).count ?? profile?.follower_count ?? profile?.followers_count),
    following: count(row(profile?.edge_follow).count ?? profile?.following_count ?? profile?.follows_count),
    posts: count(row(profile?.edge_owner_to_timeline_media).count ?? profile?.media_count ?? profile?.all_media_count ?? profile?.posts_count),
    biography: profile ? biographyFromProfile(profile) : undefined,
    isPrivate: typeof profile?.is_private === "boolean" ? profile.is_private : undefined,
    note: "Read from the matching public Instagram profile. Hidden counts remain unavailable.",
  };
  // Counts in public profile metadata are useful context, but its text can never prove bio ownership.
  let matchedMetadata = false;
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs: Record<string, string> = {};
    for (const attr of match[0].matchAll(/([\w:-]+)\s*=\s*(["'])([\s\S]*?)\2/g)) attrs[attr[1].toLowerCase()] = decode(attr[3]);
    if (!/^(og:description|description)$/i.test(attrs.property || attrs.name || "")) continue;
    const description = attrs.content || "";
    if (!description.toLowerCase().includes(`@${handle}`) || new RegExp(`@${handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[a-z0-9._]`, "i").test(description)) continue;
    matchedMetadata = true;
    summary.followers ??= count(description.match(/([\d,.]+\s*[kmb]?)\s+followers\b/i)?.[1]);
    summary.following ??= count(description.match(/([\d,.]+\s*[kmb]?)\s+following\b/i)?.[1]);
    summary.posts ??= count(description.match(/([\d,.]+\s*[kmb]?)\s+posts\b/i)?.[1]);
  }
  if (!profile && (!matchedMetadata || [summary.followers, summary.following, summary.posts].every(value => value === undefined))) {
    throw new SocialSyncError("Instagram did not expose a readable profile for this username.", "unavailable");
  }
  return summary;
}

/** Two bounded public reads; never treat a caption, login page or reflected code as ownership evidence. */
export async function fetchInstagramProfileSummary(input: string, lookFor?: string, options: ReelReadOptions & { requireBiography?: boolean } = {}): Promise<InstagramProfileSummary> {
  const handle = normalizeInstagramHandle(input);
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000);
  if (signal.aborted) throw new SocialSyncError("Instagram's bio check was cancelled before reading the profile.", "timeout");
  let firstError: unknown;
  let firstReadable: InstagramProfileSummary | undefined;
  const ownerId = numericOwnerId(options.ownerId);
  for (const [index, path] of [`/${handle}/`, `/${handle}/embed/`].entries()) {
    try {
      const html = await readPage(path, AbortSignal.any([signal, AbortSignal.timeout(index === 0 ? 5000 : 3000)]));
      const summary = extractInstagramProfileSummary(html, handle, ownerId);
      if ((lookFor || options.requireBiography) && summary.biography === undefined) throw new SocialSyncError("Instagram did not expose this account's biography. Your ownership code could not be checked yet.", "unavailable");
      const reading: InstagramProfileSummary = {
        ...summary,
        source: index ? "public_embed" : "public_profile",
        note: `${summary.note}${index ? " Read from the public profile embed because the main profile was unavailable." : ""}`,
        codeFound: lookFor ? matchesAccountOwnershipCode(summary.biography, lookFor) : undefined,
      };
      if (!ownerId || reading.externalId === ownerId) return reading;
      firstReadable ??= reading;
    } catch (error) {
      if (rateLimited(error) || (!ownerId && error instanceof ProfileNotFoundError)) throw error;
      firstError ??= error;
      if (signal.aborted) break;
    }
  }
  if (firstReadable) return firstReadable;
  if (signal.aborted) throw new SocialSyncError("Instagram did not respond within the profile reading time limit.", "timeout");
  throw firstError;
}

export type InstagramPostOwner = { username: string; id?: string };
const USERNAME = /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{1,30}$/;
const username = (value: unknown) => {
  const name = String(value ?? "").trim().replace(/^@/, "").toLowerCase();
  return USERNAME.test(name) ? name : undefined;
};

/**
 * Who posted a reel, read from its public page. A post keeps pointing to its account after a rename, so a reel this
 * account already verified names the account's current username. Only structured data and the page's own
 * metadata count; captions and comments can mention anyone. Sources that disagree are not trusted.
 */
export function extractInstagramPostOwner(html: string, code: string): InstagramPostOwner | undefined {
  if (!/^[\w-]{1,100}$/.test(code)) return undefined;
  const found = new Map<string, string | undefined>();
  const add = (name: string | undefined, id?: string) => { if (name) found.set(name, found.get(name) ?? id); };
  const objects = embeddedObjects(html);
  for (const post of objects) {
    if (shortcode(post) !== code) continue;
    const owner = row(post.owner ?? post.user);
    add(username(owner.username), numericOwnerId(owner.id ?? owner.pk));
  }
  for (const object of objects) {
    if (postPath(String(object.url ?? object["@id"] ?? ""))?.split("/")[2] !== code) continue;
    for (const author of Array.isArray(object.author) ? object.author : [object.author]) {
      const a = row(author);
      add(username(a.alternateName) ?? username(String(a.url ?? "").match(/^https:\/\/(?:www\.)?instagram\.com\/([^/?#]+)\/?$/i)?.[1]));
    }
  }
  const meta = pageMetadata(html);
  if (postPath(meta["og:url"] || "")?.split("/")[2] === code) {
    add(username(postDescription(meta).author));
  }
  // The embed page names its author in a header link, not in JSON.
  if (/\/embed\/?/.test(meta["og:url"] ?? "") || html.includes("EmbeddedMedia")) {
    add(username(html.match(/class="[^"]*\bUsernameText\b[^"]*"[^>]*>\s*([A-Za-z0-9._]{1,30})\s*</)?.[1]));
  }
  if (found.size !== 1) return undefined;
  const [[name, id]] = [...found];
  return { username: name, ...(id ? { id } : {}) };
}

/** Reads a reel's owner from its public embed, then its page; undefined when neither names one clearly. */
export async function fetchInstagramPostOwner(url: string, options: { signal?: AbortSignal } = {}): Promise<InstagramPostOwner | undefined> {
  const canonical = canonicalInstagramReelUrl(url);
  if (!canonical) return undefined;
  const path = new URL(canonical).pathname;
  const code = path.split("/")[2];
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(6000)]) : AbortSignal.timeout(6000);
  for (const page of [`${path}embed/captioned/`, path]) {
    if (signal.aborted) break;
    try {
      const owner = extractInstagramPostOwner(await readPage(page, AbortSignal.any([signal, AbortSignal.timeout(3000)])), code);
      if (owner) return owner;
    } catch (error) {
      if (rateLimited(error)) throw error;
    }
  }
  return undefined;
}
