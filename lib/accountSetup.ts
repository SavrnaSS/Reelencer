// Account setup for Content Posting gigs: before posting starts, the creator makes a fresh account on the platform
// the admin chose (the gig's `platform`) and proves they own it by adding the application's verification code to
// the bio. No password is asked for: Instagram bios are read automatically, other platforms are checked by the team.
// Stored on the application's proposal as `accountSetup`. Older submissions may still carry an encrypted password,
// which never reaches the browser (lib/api/accountSetup.ts). Pure module: shared by the creator form, the admin
// console and tests.

export type AccountSetupStatus = "Submitted" | "ChangesRequested" | "Verified";

/**
 * Whether the verification code is in the bio. "found" / "missing" come from reading the public profile;
 * "unreadable" means the read failed (private, rate limited); "manual" is a platform that can't be read, so the
 * team checks the code by opening the profile.
 */
export type AccountOwnership = "found" | "missing" | "unreadable" | "manual";
export type AccountOwnershipSource = "public_profile" | "public_embed" | "meta_api";
export type AccountOwnershipError = "login_required" | "rate_limited" | "credentials" | "timeout" | "not_found" | "unavailable";

/** What the browser sees. A legacy password never leaves the server; `hasPassword` says one is stored. */
export type AccountSetupView = {
  platform: string;
  handle: string;
  profileUrl: string;
  /** Legacy submissions only: the login email. Empty for bio-code verification. */
  email: string;
  phone?: string;
  notes?: string;
  hasPassword: boolean;
  /** The code that has to be in the bio (RL-XXXXXX). */
  verifyCode?: string;
  ownership?: AccountOwnership;
  ownershipDetail?: string;
  /** Actual biography returned by the latest successful read; an empty string means a measured empty bio. */
  biography?: string;
  ownershipSource?: AccountOwnershipSource;
  ownershipError?: AccountOwnershipError;
  /** Last automatic bio check. */
  checkedAt?: string;
  /** Earliest retry permitted after the profile reader requested a pause. */
  ownershipRetryAt?: string;
  /** Public profile numbers from the last read, so the team can see the account is fresh. */
  followers?: number;
  posts?: number;
  isPrivate?: boolean;
  status: AccountSetupStatus;
  /** 1 for the first submission, +1 for every resubmission after a change request. */
  revision: number;
  submittedAt: string;
  reviewNote?: string;
  reviewedAt?: string;
};

/** Server-side shape inside the stored proposal: the view fields plus the encrypted password. */
export type StoredAccountSetup = Omit<AccountSetupView, "hasPassword"> & { passwordEnc?: string };

/** Product copy for pending checks, including older saved provider messages. */
export function accountOwnershipDetail(
  setup: Pick<AccountSetupView, "handle" | "ownership" | "ownershipError" | "ownershipDetail">,
  audience: "creator" | "admin" = "creator",
) {
  if (setup.ownership !== "unreadable") return setup.ownershipDetail;
  if (setup.ownershipError === "not_found") return `This profile could not be found. Confirm @${setup.handle} is the correct username, then check again.`;
  return audience === "admin"
    ? "Bio verification is pending. Recheck shortly, or review the profile to confirm the verification code."
    : "Your account details are saved. Keep the verification code in your bio and check again shortly.";
}

const STATUSES = ["Submitted", "ChangesRequested", "Verified"] as const;
const OWNERSHIP = ["found", "missing", "unreadable", "manual"] as const;

/** Reads a stored account setup defensively (it lives inside free-form proposal JSON). */
export function readStoredAccountSetup(raw: unknown): StoredAccountSetup | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const v = raw as Record<string, unknown>;
  const status = STATUSES.find((s) => s === v.status);
  if (!status || typeof v.handle !== "string") return undefined;
  const text = (key: string) => (typeof v[key] === "string" && String(v[key]).trim() ? String(v[key]) : undefined);
  const count = (key: string) => (typeof v[key] === "number" && Number.isFinite(v[key]) && Number(v[key]) >= 0 ? Number(v[key]) : undefined);
  const verifyCode = text("verifyCode");
  return {
    platform: text("platform") ?? "",
    handle: v.handle,
    profileUrl: text("profileUrl") ?? "",
    email: text("email") ?? "",
    phone: text("phone"),
    notes: text("notes"),
    passwordEnc: text("passwordEnc"),
    verifyCode: verifyCode && VERIFY_CODE.test(verifyCode) ? verifyCode : undefined,
    ownership: OWNERSHIP.find((o) => o === v.ownership),
    ownershipDetail: text("ownershipDetail"),
    biography: typeof v.biography === "string" ? v.biography.slice(0, 4000) : undefined,
    ownershipSource: (["public_profile", "public_embed", "meta_api"] as const).find(source => source === v.ownershipSource),
    ownershipError: (["login_required", "rate_limited", "credentials", "timeout", "not_found", "unavailable"] as const).find(error => error === v.ownershipError),
    checkedAt: text("checkedAt"),
    ownershipRetryAt: text("ownershipRetryAt") && Number.isFinite(Date.parse(String(v.ownershipRetryAt))) ? String(v.ownershipRetryAt) : undefined,
    followers: count("followers"),
    posts: count("posts"),
    isPrivate: typeof v.isPrivate === "boolean" ? v.isPrivate : undefined,
    status,
    revision: Number.isFinite(Number(v.revision)) && Number(v.revision) > 0 ? Number(v.revision) : 1,
    submittedAt: text("submittedAt") ?? new Date(0).toISOString(),
    reviewNote: text("reviewNote"),
    reviewedAt: text("reviewedAt"),
  };
}

export function publicAccountSetup(raw: unknown): AccountSetupView | undefined {
  const stored = readStoredAccountSetup(raw);
  if (!stored) return undefined;
  const { passwordEnc, ...rest } = stored;
  return { ...rest, ownershipDetail: accountOwnershipDetail(stored), hasPassword: !!passwordEnc };
}

/** Every application leaving the server goes through this: the encrypted password never reaches a browser. */
export function redactProposal<T extends { accountSetup?: unknown } | undefined>(proposal: T): T {
  if (!proposal || !("accountSetup" in proposal)) return proposal;
  const view = publicAccountSetup(proposal.accountSetup);
  const { accountSetup: _stored, ...rest } = proposal;
  void _stored;
  return (view ? { ...rest, accountSetup: view } : rest) as T;
}

/** Same format as additional-account requests (lib/accountRequests.ts). */
export const VERIFY_CODE = /^RL-[A-Z0-9]{6}$/;

/** What the creator submits for bio-code verification: no login details. */
export type AccountOwnershipInput = { handle: string; profileUrl: string; notes?: string };

/** Field errors for a bio-code submission (empty object = valid). Shared so the form and the API agree. */
export function validateAccountOwnership(input: AccountOwnershipInput, platform: AccountPlatform) {
  const all = validateAccountSetup({ ...input, email: "", password: "" }, platform, { loginOptional: true });
  const errors: Partial<Record<keyof AccountOwnershipInput, string>> = {};
  if (all.handle) errors.handle = all.handle;
  if (all.profileUrl) errors.profileUrl = all.profileUrl;
  else if (platform.id === "instagram" && !all.handle && normalizeHandle(input.profileUrl, platform) !== normalizeHandle(input.handle, platform)) {
    errors.profileUrl = "The Instagram profile link must match the username.";
  }
  if (all.notes) errors.notes = all.notes;
  return errors;
}

/** Ownership is settled once the code was read in the bio. Other states still need the creator or the team. */
export const ownershipProven = (setup?: Pick<AccountSetupView, "ownership">) => setup?.ownership === "found";

/** Platforms whose public bio the server can read; the rest are checked by the team. */
export const canReadBio = (platform: AccountPlatform) => platform.id === "instagram";

export type AccountSetupInput = {
  handle: string;
  profileUrl: string;
  email: string;
  password: string;
  phone?: string;
  notes?: string;
};

export type AccountPlatform = {
  id: "instagram" | "youtube" | "tiktok" | "x" | "linkedin" | "facebook" | "other";
  /** Name shown to creators ("Instagram", "YouTube"). */
  label: string;
  hosts: string[];
  handleRule: RegExp;
  handleHint: string;
  profileUrl: (handle: string) => string;
  /** Default how-to, shown before any instructions the admin added to the gig. */
  steps: string[];
};

const NO_POSTING = "Hold off on the gig's reels until the account is verified. After that, every approved reel you post on it earns.";

const PLATFORMS: AccountPlatform[] = [
  {
    id: "instagram",
    label: "Instagram",
    hosts: ["instagram.com"],
    handleRule: /^(?!.*\.\.)(?!\.)(?!.*\.$)[a-z0-9._]{1,30}$/,
    handleHint: "Up to 30 letters, numbers, dots or underscores.",
    profileUrl: (handle) => `https://www.instagram.com/${handle}/`,
    steps: [
      "New account: sign up with an email address you control. Existing account: make sure it's public and you can log in.",
      "Set the username, name, profile photo and bio described in the brief.",
      "Switch it to a Professional (Creator) account in Settings, if it isn't one already.",
      NO_POSTING,
    ],
  },
  {
    id: "youtube",
    label: "YouTube",
    hosts: ["youtube.com", "m.youtube.com"],
    handleRule: /^[A-Za-z0-9._-]{3,30}$/,
    handleHint: "3 to 30 letters, numbers, dots, dashes or underscores.",
    profileUrl: (handle) => `https://www.youtube.com/@${handle}`,
    steps: [
      "New channel: create it on a Google account you control. Existing channel: make sure you can sign in to it.",
      "Create a YouTube channel on it and claim the @handle described in the brief.",
      "Verify the channel with your phone number so Shorts, links and custom thumbnails are unlocked.",
      NO_POSTING,
    ],
  },
  {
    id: "tiktok",
    label: "TikTok",
    hosts: ["tiktok.com"],
    handleRule: /^(?!.*\.$)[A-Za-z0-9._]{2,24}$/,
    handleHint: "2 to 24 letters, numbers, dots or underscores.",
    profileUrl: (handle) => `https://www.tiktok.com/@${handle}`,
    steps: [
      "New account: sign up with an email address you control. Existing account: make sure it's public and you can log in.",
      "Set the username, name, photo and bio described in the brief.",
      "Switch it to a Business or Creator account in Settings.",
      NO_POSTING,
    ],
  },
  {
    id: "x",
    label: "X",
    hosts: ["x.com", "twitter.com", "mobile.twitter.com"],
    handleRule: /^[A-Za-z0-9_]{4,15}$/,
    handleHint: "4 to 15 letters, numbers or underscores.",
    profileUrl: (handle) => `https://x.com/${handle}`,
    steps: [
      "New account: sign up with an email address you control. Existing account: make sure it's public and you can log in.",
      "Set the @handle, display name, photo and bio described in the brief.",
      "Confirm the email and add a phone number so the account isn't limited.",
      NO_POSTING,
    ],
  },
  {
    id: "linkedin",
    label: "LinkedIn",
    hosts: ["linkedin.com"],
    handleRule: /^[A-Za-z0-9-]{3,100}$/,
    handleHint: "Your public profile URL name: 3 to 100 letters, numbers or dashes.",
    profileUrl: (handle) => `https://www.linkedin.com/in/${handle}/`,
    steps: [
      "Use a LinkedIn profile you can sign in to, or create one with an email address you control.",
      "Fill in the name, headline, photo and custom public URL described in the brief.",
      NO_POSTING,
    ],
  },
  {
    id: "facebook",
    label: "Facebook",
    hosts: ["facebook.com", "fb.com", "m.facebook.com"],
    handleRule: /^[A-Za-z0-9.]{5,50}$/,
    handleHint: "At least 5 letters, numbers or dots.",
    profileUrl: (handle) => `https://www.facebook.com/${handle}`,
    steps: [
      "Use a Facebook profile or Page you manage, or create one with an email address you control.",
      "Set the name, username, photo and description described in the brief.",
      NO_POSTING,
    ],
  },
];

const OTHER = (label: string): AccountPlatform => ({
  id: "other",
  label: label || "the platform",
  hosts: [],
  handleRule: /^[A-Za-z0-9._-]{2,60}$/,
  handleHint: "Letters, numbers, dots, dashes or underscores.",
  profileUrl: () => "",
  steps: [
    `Use a ${label || "account"} you can sign in to, or create one with an email address you control.`,
    "Set the name, username and profile details described in the brief.",
    NO_POSTING,
  ],
});

/** Maps a gig's platform ("Instagram", "YouTube Shorts", "IG Reels"…) to its account rules. */
export function accountPlatformFor(gigPlatform?: string): AccountPlatform {
  const raw = String(gigPlatform ?? "").trim();
  const value = raw.toLowerCase();
  if (/insta|\big\b|reels/.test(value)) return PLATFORMS[0];
  if (/youtube|\byt\b|shorts/.test(value)) return PLATFORMS[1];
  if (/tiktok|tik tok/.test(value)) return PLATFORMS[2];
  if (/^x$|twitter|\bx\b/.test(value)) return PLATFORMS[3];
  if (/linkedin/.test(value)) return PLATFORMS[4];
  if (/facebook|\bfb\b/.test(value)) return PLATFORMS[5];
  return OTHER(raw);
}

/** Accepts "@name", "name" or a pasted profile link and returns the bare handle. */
export function normalizeHandle(value: string, platform: AccountPlatform) {
  let handle = value.trim();
  try {
    if (/^https?:\/\//i.test(handle) || platform.hosts.some((host) => handle.toLowerCase().startsWith(host) || handle.toLowerCase().startsWith(`www.${host}`))) {
      const url = new URL(/^https?:\/\//i.test(handle) ? handle : `https://${handle}`);
      handle = url.pathname.split("/").filter(Boolean).find((part) => !["channel", "c", "in", "user"].includes(part)) ?? "";
    }
  } catch {
    // not a URL; treat as a handle
  }
  handle = handle.replace(/^@+/, "").trim();
  return platform.id === "instagram" ? handle.toLowerCase() : handle;
}

export function isPlatformProfileUrl(value: string, platform: AccountPlatform) {
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    if (!platform.hosts.length) return true;
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    return platform.hosts.includes(host);
  } catch {
    return false;
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const ACCOUNT_LIMITS = { password: 256, phone: 30, notes: 600, email: 254, url: 300 } as const;
export const INSTAGRAM_USERNAME_ALREADY_LINKED = "instagram_username_already_linked";
export const INSTAGRAM_USERNAME_ALREADY_LINKED_MESSAGE = "This Instagram account is already linked to another Reelencer account.";

/**
 * Field errors for a submission (empty object = valid). Shared so the form and the API agree.
 * `passwordOptional` is for resubmissions, where leaving the password blank keeps the saved one.
 * `loginOptional` drops the email and password requirements (bio-code verification); values given are still checked.
 */
export function validateAccountSetup(input: AccountSetupInput, platform: AccountPlatform, options: { passwordOptional?: boolean; loginOptional?: boolean } = {}) {
  const errors: Partial<Record<keyof AccountSetupInput, string>> = {};
  const handle = normalizeHandle(input.handle, platform);
  if (!handle) errors.handle = `Enter the username of the ${platform.label} account you'll post from.`;
  else if (!platform.handleRule.test(handle)) errors.handle = platform.handleHint;

  const profileUrl = input.profileUrl.trim();
  if (!profileUrl) errors.profileUrl = "Paste the link to the new profile.";
  else if (profileUrl.length > ACCOUNT_LIMITS.url || !isPlatformProfileUrl(profileUrl, platform))
    errors.profileUrl = platform.hosts.length ? `Use a ${platform.label} link (${platform.hosts[0]}/…).` : "Enter a valid link starting with https://";

  const email = input.email.trim();
  if (!email) {
    if (!options.loginOptional) errors.email = "Enter the email the account was created with.";
  }
  else if (email.length > ACCOUNT_LIMITS.email || !EMAIL.test(email)) errors.email = "Enter a valid email address.";

  if (!input.password) {
    if (!options.passwordOptional && !options.loginOptional) errors.password = "Enter the account password.";
  } else if (input.password.length < 6) errors.password = "That looks too short for a real password.";
  else if (input.password.length > ACCOUNT_LIMITS.password) errors.password = "Password is too long.";

  const phone = String(input.phone ?? "").trim();
  if (phone && (phone.length > ACCOUNT_LIMITS.phone || !/^\+?[\d\s()-]{6,}$/.test(phone))) errors.phone = "Enter a valid phone number, or leave it empty.";
  if (String(input.notes ?? "").length > ACCOUNT_LIMITS.notes) errors.notes = `Keep notes under ${ACCOUNT_LIMITS.notes} characters.`;
  return errors;
}

// Admin instructions travel with the gig as a `Meta::account_setup=` requirement line (URI-encoded, multi-line).
const INSTRUCTIONS_KEY = "meta::account_setup=";

export function parseAccountInstructions(requirements: unknown): string {
  if (!Array.isArray(requirements)) return "";
  const line = requirements.find((item) => String(item ?? "").toLowerCase().startsWith(INSTRUCTIONS_KEY));
  if (!line) return "";
  try {
    return decodeURIComponent(String(line).slice(INSTRUCTIONS_KEY.length)).trim();
  } catch {
    return "";
  }
}

export function encodeAccountInstructions(text: string) {
  const clean = text.replace(/\r\n/g, "\n").trim().slice(0, 2000);
  return clean ? `Meta::account_setup=${encodeURIComponent(clean)}` : null;
}

/** Splits admin instructions into display steps ("1. Do x" / "- Do y" / one per line). */
export const instructionLines = (text: string) =>
  text
    .split(/\n+/)
    .map((line) => line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, "").trim())
    .filter(Boolean);

/** "₹2,800 per approved post" / "₹40,000 a month": how the creator is paid for posting on the account. */
export function payoutPhrase(payout?: string, payoutType?: string) {
  const amount = String(payout ?? "").trim();
  if (!amount) return "";
  const type = String(payoutType ?? "").trim().toLowerCase();
  if (type === "per 1k views") return `${amount} per 1,000 views on approved reels`;
  if (type === "per post") return `${amount} per approved post`;
  if (type === "per task") return `${amount} per approved task`;
  if (type === "monthly") return `${amount} a month`;
  return amount;
}

/** Where the account form sits on the gig page: the setup email links here and the panel scrolls into view. */
export const ACCOUNT_SETUP_ANCHOR = "account-setup";

export const isContentPostingType = (gigType?: string) => String(gigType ?? "").trim().toLowerCase() === "content posting";

/**
 * A linked account the team permanently removed from this application, kept on the proposal so the creator sees why
 * and can link a fresh one. `primary` is the account set up for the gig (removing it reopens the setup form); extra
 * accounts approved through requests don't reopen it.
 */
export type RemovedAccountRecord = {
  removalId: string;
  handle: string;
  platform: string;
  /** lib/linkedAccountRemovalCopy.ts reason id. */
  reason: string;
  removedAt: string;
  /** The handle can't be linked again. */
  blockRelink: boolean;
  primary: boolean;
};

/** Removals kept per application; older ones stay in the team's removal history. */
export const REMOVED_ACCOUNTS_KEPT = 10;

export function readRemovedAccounts(raw: unknown): RemovedAccountRecord[] {
  if (!Array.isArray(raw)) return [];
  const records = raw.flatMap((item): RemovedAccountRecord[] => {
    if (!item || typeof item !== "object") return [];
    const v = item as Record<string, unknown>;
    if (typeof v.removalId !== "string" || typeof v.handle !== "string" || !v.handle) return [];
    const removedAt = typeof v.removedAt === "string" && Number.isFinite(Date.parse(v.removedAt)) ? v.removedAt : new Date(0).toISOString();
    return [{
      removalId: v.removalId, handle: v.handle.replace(/^@+/, ""), platform: typeof v.platform === "string" ? v.platform : "",
      reason: typeof v.reason === "string" ? v.reason : "other", removedAt, blockRelink: v.blockRelink !== false, primary: v.primary !== false,
    }];
  }).sort((a, b) => Date.parse(a.removedAt) - Date.parse(b.removedAt)).slice(-REMOVED_ACCOUNTS_KEPT);
  // The gig's own account removed again (linked back after an unblock) is still the gig's own account.
  const gigHandles = new Set(records.filter((r) => r.primary).map((r) => handleKey(r.handle)));
  return records.map((r) => (r.primary || !gigHandles.has(handleKey(r.handle)) ? r : { ...r, primary: true }));
}

const handleKey = (handle: string) => handle.trim().replace(/^@+/, "").toLowerCase();

/**
 * Approved application whose gig account the team removed: the setup reopens so the creator can link a fresh,
 * dedicated account in the same way they linked the first one.
 */
export function needsRelink(application: { status?: unknown; proposal?: { accountSetup?: { status?: string } | null; removedAccounts?: unknown } | null }) {
  if (String(application.status ?? "") !== "Accepted") return false;
  if (application.proposal?.accountSetup?.status === "Verified") return false;
  return readRemovedAccounts(application.proposal?.removedAccounts).some((removed) => removed.primary);
}

/** The most recent primary removal, the one the relink form explains. */
export function latestPrimaryRemoval(raw: unknown) {
  return readRemovedAccounts(raw).filter((removed) => removed.primary).at(-1) ?? null;
}

/** A removed, blocked handle the creator is trying to reuse (same platform). */
export function blockedRemovedHandle(raw: unknown, handle: string, platformLabel: string) {
  const key = handleKey(handle);
  if (!key) return null;
  return readRemovedAccounts(raw).find((removed) => removed.blockRelink && handleKey(removed.handle) === key
    && (!removed.platform || !platformLabel || removed.platform.toLowerCase() === platformLabel.toLowerCase())) ?? null;
}


export type RemovalHistoryRow = { id: string; handle: string; platform: string; reason: string; block_relink: boolean; removed_at: string };

/**
 * Which removals an application hasn't recorded yet, and whether its saved setup is the removed gig account (then it
 * goes, so the gig page offers a fresh setup). A setup of the same handle sent after the removal is a new link and
 * stays. Returns null when there's nothing to change.
 */
export function planRemovalRecords(
  proposal: { accountSetup?: { handle: string; submittedAt: string } | null; removedAccounts?: unknown },
  removals: RemovalHistoryRow[],
): { added: RemovedAccountRecord[]; clearSetup: boolean } | null {
  const known = new Set(readRemovedAccounts(proposal.removedAccounts).map((r) => r.removalId));
  const missing = [...removals].filter((r) => !known.has(r.id)).sort((a, b) => Date.parse(a.removed_at) - Date.parse(b.removed_at));
  if (!missing.length) return null;
  let setup = proposal.accountSetup ?? null;
  let clearSetup = false;
  // Handles already known as the gig's own account: removed again later, they still are.
  const gigHandles = new Set(readRemovedAccounts(proposal.removedAccounts).filter((r) => r.primary).map((r) => handleKey(r.handle)));
  const added = missing.map((removal): RemovedAccountRecord => {
    const matchesSetup = !!setup && handleKey(setup.handle) === handleKey(removal.handle) && Date.parse(setup.submittedAt) <= Date.parse(removal.removed_at);
    if (matchesSetup) { setup = null; clearSetup = true; }
    const primary = matchesSetup || gigHandles.has(handleKey(removal.handle));
    if (primary) gigHandles.add(handleKey(removal.handle));
    return { removalId: removal.id, handle: removal.handle.replace(/^@+/, ""), platform: removal.platform, reason: removal.reason, removedAt: removal.removed_at, blockRelink: removal.block_relink, primary };
  });
  return { added, clearSetup };
}

/** Same comparable form as the database's social_platform_key. */
export const removalPlatformKey = (platform: string) => platform.trim().replace(/\s+/g, "").toLowerCase();
export const removalBlockKey = (platform: string, handle: string) => `${removalPlatformKey(platform)}|${handleKey(handle)}`;

/**
 * Brings each record's "can't be linked again" in line with the live blocks (any removal of that handle on that
 * platform still blocked, anywhere on Reelencer). An unblock lifts it; a block from another removal adds it.
 */
export function syncRemovalBlocks(records: RemovedAccountRecord[], blocked: Set<string>) {
  let changed = false;
  const next = records.map((record) => {
    const blockRelink = blocked.has(removalBlockKey(record.platform, record.handle));
    if (blockRelink === record.blockRelink) return record;
    changed = true;
    return { ...record, blockRelink };
  });
  return { records: next, changed };
}

/** Whether a removed handle is blocked, across every removal of it the creator has. */
export function handleBlocked(records: Array<Pick<RemovedAccountRecord, "handle" | "blockRelink">>, handle: string) {
  const target = handleKey(handle);
  return records.some((record) => record.blockRelink && handleKey(record.handle) === target);
}

/** A replacement account the team turned down: the creator stays approved and links a different one. */
export type RejectedAccountRecord = { handle: string; platform: string; reason: string; message: string; rejectedAt: string };
export const REJECTED_ACCOUNTS_KEPT = 10;

export function readRejectedAccounts(raw: unknown): RejectedAccountRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): RejectedAccountRecord[] => {
    if (!item || typeof item !== "object") return [];
    const v = item as Record<string, unknown>;
    if (typeof v.handle !== "string" || !v.handle || typeof v.rejectedAt !== "string" || !Number.isFinite(Date.parse(v.rejectedAt))) return [];
    return [{
      handle: v.handle.replace(/^@+/, ""), platform: typeof v.platform === "string" ? v.platform : "", reason: typeof v.reason === "string" ? v.reason : "other",
      message: typeof v.message === "string" ? v.message : "", rejectedAt: v.rejectedAt,
    }];
  }).sort((a, b) => Date.parse(a.rejectedAt) - Date.parse(b.rejectedAt)).slice(-REJECTED_ACCOUNTS_KEPT);
}

/** A handle the team already turned down for this gig (same platform): it can't be sent again. */
export function rejectedHandle(raw: unknown, handle: string, platformLabel: string) {
  const key = handleKey(handle);
  if (!key) return null;
  return readRejectedAccounts(raw).find((r) => handleKey(r.handle) === key
    && (!r.platform || !platformLabel || r.platform.toLowerCase() === platformLabel.toLowerCase())) ?? null;
}

export const rejectedHandleMessage = (handle: string) =>
  `@${handle.replace(/^@+/, "")} was turned down for this gig and can't be sent again. Link a different account, dedicated only to this gig's content.`;

export const removedHandleMessage = (handle: string) =>
  `@${handle.replace(/^@+/, "")} has been blocked by the Reelencer team and can't be linked again. Link a fresh account, dedicated only to this gig's content.`;
