// Automated checks for a replacement account: the fresh account a creator links after the team permanently removed
// the gig's previous one. Pure module: the server computes them for the team's queue, tests pin them down.

export type RelinkCheckStatus = "pass" | "warn" | "fail" | "pending";
export type RelinkCheck = { id: "ownership" | "public" | "distinct" | "dedicated" | "unused" | "history"; label: string; status: RelinkCheckStatus; detail: string };
export type RelinkRisk = "low" | "medium" | "high" | "unknown";

export type RelinkCheckInput = {
  handle: string;
  ownership?: "found" | "missing" | "unreadable" | "manual";
  isPrivate?: boolean;
  posts?: number;
  followers?: number;
  /** Handles removed from this application, newest last. */
  removedHandles: string[];
  /** Linked to another creator or application already. */
  linkedElsewhere: boolean;
  /** Blocked by an earlier removal anywhere on Reelencer. */
  blocked: boolean;
};

/** A dedicated gig account is young; past this many posts it's probably someone's existing account. */
export const DEDICATED_POST_LIMIT = 30;

const key = (handle: string) => handle.trim().replace(/^@+/, "").toLowerCase();
/** "astuu.animates_2" → "astuuanimates": separators, digits and filler words don't make an account different. */
const stem = (handle: string) => key(handle).replace(/[._\-\d]+/g, "").replace(/(official|real|the|its|new|backup|alt|gig|reels?)$/g, "");

function distance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

/** The removed handle this one looks like a variant of (same stem, or a near miss), if any. */
export function similarRemovedHandle(handle: string, removed: string[]) {
  const candidate = stem(handle);
  if (candidate.length < 3) return null;
  return removed.find((old) => {
    if (key(old) === key(handle)) return true;
    const other = stem(old);
    if (other.length < 3) return false;
    return other === candidate || candidate.includes(other) || other.includes(candidate) || distance(candidate, other) <= Math.max(1, Math.floor(Math.min(candidate.length, other.length) / 6));
  }) ?? null;
}

export function relinkChecks(input: RelinkCheckInput): RelinkCheck[] {
  const handle = `@${key(input.handle)}`;
  const similar = similarRemovedHandle(input.handle, input.removedHandles);
  const replacements = input.removedHandles.length;
  return [
    input.ownership === "found"
      ? { id: "ownership", label: "Ownership", status: "pass", detail: "Verification code found in the bio." }
      : input.ownership === "missing"
        ? { id: "ownership", label: "Ownership", status: "fail", detail: "The code isn't in the bio yet." }
        : input.ownership === "manual"
          ? { id: "ownership", label: "Ownership", status: "warn", detail: "This platform can't be read: look for the code on the profile." }
          : { id: "ownership", label: "Ownership", status: "pending", detail: "The bio couldn't be read yet; it's retried automatically." },
    input.isPrivate === true
      ? { id: "public", label: "Public profile", status: "fail", detail: "The account is private, so its reels can't be tracked." }
      : input.isPrivate === false
        ? { id: "public", label: "Public profile", status: "pass", detail: "Public." }
        : { id: "public", label: "Public profile", status: "pending", detail: "Not read yet." },
    input.blocked
      ? { id: "distinct", label: "Different account", status: "fail", detail: `${handle} was removed earlier and is blocked.` }
      : similar
        ? { id: "distinct", label: "Different account", status: "warn", detail: `Looks like a variant of removed @${key(similar)}. Check it's really a different account.` }
        : { id: "distinct", label: "Different account", status: "pass", detail: replacements ? `Unlike the removed ${[...new Set(input.removedHandles.map((h) => `@${key(h)}`))].join(", ")}.` : "Different handle." },
    input.posts === undefined
      ? { id: "dedicated", label: "Dedicated to gig content", status: "pending", detail: "Post count not read yet." }
      : input.posts > DEDICATED_POST_LIMIT
        ? { id: "dedicated", label: "Dedicated to gig content", status: "warn", detail: `Already has ${input.posts} posts. Open it and check it isn't a personal or mixed-use account.` }
        : { id: "dedicated", label: "Dedicated to gig content", status: "pass", detail: `${input.posts} post${input.posts === 1 ? "" : "s"}: looks fresh.` },
    input.linkedElsewhere
      ? { id: "unused", label: "Not used elsewhere", status: "fail", detail: `${handle} is already linked to another creator or gig.` }
      : { id: "unused", label: "Not used elsewhere", status: "pass", detail: "Not linked anywhere else on Reelencer." },
    replacements >= 2
      ? { id: "history", label: "Removal history", status: "warn", detail: `${replacements} removals on this gig${new Set(input.removedHandles.map(key)).size < replacements ? " (the same account more than once)" : ""}. Review the new account closely.` }
      : { id: "history", label: "Removal history", status: "pass", detail: "First replacement for this gig." },
  ];
}

export function relinkRisk(checks: RelinkCheck[]): RelinkRisk {
  if (checks.some((c) => c.status === "fail")) return "high";
  if (checks.some((c) => c.status === "warn")) return "medium";
  if (checks.some((c) => c.status === "pending")) return "unknown";
  return "low";
}

export const RELINK_RISK_LABEL: Record<RelinkRisk, string> = { low: "Ready", medium: "Check first", high: "Blocked", unknown: "Checking" };
