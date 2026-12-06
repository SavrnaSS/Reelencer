import { accountPlatformFor } from "@/lib/accountSetup";
import { trackingStart } from "@/lib/reelTracking";

// One reel counts once, however many gigs its profile is linked to. A reel is identified by the platform's own
// post ID, so share links, mobile hosts and /reel/ vs /p/ forms all name the same reel. The database computes the
// same key (public.social_reel_key, 202612060001) and keeps at most one counted record per key.

const PATTERNS: Array<[RegExp, string]> = [
  [/^https?:\/\/(?:www\.|m\.)?instagram\.com\/(?:[^/?#]+\/)?(?:reels?|p|tv)\/([A-Za-z0-9_-]+)/i, "ig:"],
  [/^https?:\/\/(?:www\.|m\.)?youtube\.com\/shorts\/([A-Za-z0-9_-]+)/i, "yt:"],
  [/^https?:\/\/(?:www\.|m\.)?youtube\.com\/watch\?(?:[^#]*&)?v=([A-Za-z0-9_-]+)/i, "yt:"],
  [/^https?:\/\/youtu\.be\/([A-Za-z0-9_-]+)/i, "yt:"],
  [/^https?:\/\/(?:www\.|m\.)?tiktok\.com\/@[^/?#]+\/video\/([0-9]+)/i, "tt:"],
];

/** The reel's identity across every linked account: "ig:<shortcode>", "yt:<id>", "tt:<id>" or a normalised link. */
export function reelKey(url: string): string {
  const u = url.trim();
  for (const [pattern, prefix] of PATTERNS) {
    const match = pattern.exec(u);
    if (match) return prefix + match[1];
  }
  return `url:${u.replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase()}`;
}

export type ProfileLink = { id: string; platform: string; handle: string; workerCode: string; platformUserId?: string };

const handleKey = (handle: string) => handle.trim().replace(/^@+/, "").toLowerCase();

/** The same profile linked again (to another gig): one platform, one creator, and the same username or account ID. */
export function sameProfile(a: ProfileLink, b: ProfileLink): boolean {
  if (accountPlatformFor(a.platform).id !== accountPlatformFor(b.platform).id) return false;
  if (a.workerCode.trim().toLowerCase() !== b.workerCode.trim().toLowerCase()) return false;
  return handleKey(a.handle) === handleKey(b.handle) || (!!a.platformUserId && a.platformUserId === b.platformUserId);
}

/** Groups links by profile: every account's siblings (the other gigs its profile is linked to), keyed by account ID. */
export function profileSiblings<T extends ProfileLink>(links: readonly T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const link of links) {
    const key = `${accountPlatformFor(link.platform).id}|${link.workerCode.trim().toLowerCase()}|${handleKey(link.handle)}`;
    const list = groups.get(key);
    if (list) list.push(link);
    else groups.set(key, [link]);
  }
  const result = new Map<string, T[]>();
  for (const list of groups.values()) for (const link of list) result.set(link.id, list.filter((other) => other.id !== link.id));
  return result;
}

// Words that say nothing about which brand a reel is for.
const GENERIC = new Set([
  "the", "and", "for", "with", "your", "from", "this", "that", "app", "apps", "official", "india", "indian", "pvt", "ltd", "limited", "inc",
  "llp", "company", "co", "com", "brand", "brands", "media", "studio", "studios", "group", "online", "store", "shop", "global", "labs",
  "reel", "reels", "video", "videos", "record", "recording", "post", "posting", "content", "creator", "creators", "using", "make", "about",
  "indoor", "outdoor", "reaction", "review", "short", "shorts", "instagram", "youtube", "daily", "new", "best", "gig",
]);
const tokensOf = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/).filter(Boolean);
const words = (text: string) => tokensOf(text).filter((word) => word.length >= 3 && !GENERIC.has(word));

// Words that describe what a brand does rather than name it: "Ola Cabs" is called "Ola", "Blue Tokai Coffee
// Roasters" is called "Blue Tokai". Only dropped from the end of a name, and never down to nothing.
const DESCRIPTORS = new Set([
  "pvt", "ltd", "limited", "inc", "llp", "private", "co", "company", "corp", "the", "india", "official", "app", "apps", "online", "store", "shop",
  "cabs", "cab", "coffee", "roasters", "tea", "foods", "food", "kitchen", "cafe", "beauty", "cosmetics", "skincare", "fashion", "wear", "clothing",
  "apparel", "technologies", "technology", "tech", "labs", "studio", "studios", "ventures", "solutions", "services", "digital", "media", "network",
  "games", "gaming", "fitness", "wellness", "health", "organics", "organic", "naturals", "bank", "finance", "pay", "money", "global", "group",
]);

/** The names a caption might use for a brand: the full name, then the name without its trailing descriptors. */
function brandNames(company: string) {
  const all = tokensOf(company);
  const core = [...all];
  while (core.length > 1 && DESCRIPTORS.has(core[core.length - 1])) core.pop();
  // A name made only of everyday words ("Best Video") can't be told apart from ordinary captions.
  return [...new Set([all.filter((word) => !["pvt", "ltd", "limited", "inc", "llp", "private"].includes(word)), core]
    .filter((words) => words.some((word) => !GENERIC.has(word) && !DESCRIPTORS.has(word)))
    .map((words) => words.join("")))]
    .filter((brand) => brand.length >= 3);
}

/**
 * Whether a caption names the brand: as its own word or hashtag ("Ola", "#ola"), as consecutive words or one
 * joined tag ("Blue Tokai", "#bluetokai", "@blue.tokai"), or as the start of a tag ("#avokartohaul",
 * "@avokarto_official"). Never inside an unrelated word: "Ola" doesn't match "chocolate".
 */
function namesBrand(tokens: string[], company: string) {
  return brandNames(company).some((brand) => {
    if (tokens.includes(brand)) return true;
    if (brand.length >= 4 && tokens.some((token) => token.startsWith(brand))) return true;
    // Consecutive tokens joined: "@blue.tokai", "Blue Tokai", "#blue_tokai_coffee".
    for (let i = 0; i < tokens.length; i++) {
      let joined = "";
      for (let j = i; j < tokens.length && joined.length < brand.length; j++) {
        joined += tokens[j];
        if (j > i && (joined === brand || (brand.length >= 4 && joined.startsWith(brand)))) return true;
      }
    }
    return false;
  });
}

/**
 * How strongly a caption points at a gig. Naming the brand is decisive (3). A distinctive word of a longer brand
 * name (2) or of the gig title (1 each, at most 2) only nudge: together they can decide, alone they can't.
 */
export function gigMatchScore(caption: string | undefined, gig: { title?: string; company?: string }): number {
  if (!caption?.trim()) return 0;
  const tokens = tokensOf(caption);
  const captionWords = new Set(tokens);
  let score = 0;
  if (namesBrand(tokens, gig.company ?? "")) score += 3;
  else if (words(gig.company ?? "").some((word) => word.length >= 5 && captionWords.has(word))) score += 2;
  score += Math.min(2, [...new Set(words(gig.title ?? ""))].filter((word) => word.length >= 5 && captionWords.has(word)).length);
  return score;
}

export type ReelHome = ProfileLink & { status: string; linkedAt: string; gigTitle?: string; company?: string };

/**
 * Which of a profile's links a newly found reel counts for. Only active links whose tracking window includes the
 * reel are eligible. A caption that names one gig's brand decides; otherwise the reel goes to the gig linked most
 * recently before it went live (the campaign the creator was working on then). Every sibling's sync reaches the
 * same answer, so the reel lands in one place however many links see it.
 */
export function chooseReelHome<T extends ReelHome>(links: readonly T[], reel: { postedAt?: string; caption?: string }): T | undefined {
  const posted = Date.parse(reel.postedAt ?? "");
  const eligible = links.filter((link) => {
    if (link.status !== "active") return false;
    const start = trackingStart(link.linkedAt);
    return start === undefined || !Number.isFinite(posted) || posted >= start;
  });
  if (!eligible.length) return undefined;
  const scored = eligible.map((link) => ({ link, score: gigMatchScore(reel.caption, link) }));
  const best = Math.max(...scored.map((entry) => entry.score));
  const leaders = best >= 3 ? scored.filter((entry) => entry.score === best).map((entry) => entry.link) : eligible;
  return [...leaders].sort((a, b) => Date.parse(b.linkedAt) - Date.parse(a.linkedAt) || a.id.localeCompare(b.id))[0];
}
