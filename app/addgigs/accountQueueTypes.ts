// Shared between the Account requests page and its two queues (additional and replacement accounts).

/** The stage a request is in, the same three for both queues. */
export type QueueStage = "review" | "creator" | "done";

export type QueueCounts = {
  review: number;
  creator: number;
  /** Decided in the last 7 days (approved or rejected). */
  doneWeek: number;
  overdue: number;
  /** Longest wait in the review stage, in hours. */
  oldestHours: number;
  /** Creators who can be reminded now (outside the reminder cooldown). */
  remindable: number;
  /** Rows shown for the page's stage and search. */
  matches: number;
  loaded: boolean;
};

export const EMPTY_COUNTS: QueueCounts = { review: 0, creator: 0, doneWeek: 0, overdue: 0, oldestHours: 0, remindable: 0, matches: 0, loaded: false };

export function sameCounts(a: QueueCounts, b: QueueCounts) {
  return (Object.keys(a) as (keyof QueueCounts)[]).every((key) => a[key] === b[key]);
}

/** Case-insensitive match of every search word against the given fields. */
export function matchesQuery(query: string, fields: Array<string | null | undefined>) {
  const words = query.trim().toLowerCase().replace(/@/g, "").split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = fields.filter(Boolean).join(" ").toLowerCase().replace(/@/g, "");
  return words.every((word) => haystack.includes(word));
}

export const WEEK_MS = 7 * 86_400_000;
