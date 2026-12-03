// Client tasks: on a Project gig paid per task, an approved creator sends the email of each client they brought in.
// The team checks each one and approves (paid to the wallet) or rejects it. Pure module: rules, copy and the
// authenticity signals shared by the creator panel, the admin queue, the API and tests.

export type ClientTaskStatus = "Pending" | "Approved" | "Rejected";

export type ClientTask = {
  id: string;
  clientEmail: string;
  clientName?: string;
  proofUrl?: string;
  note?: string;
  status: ClientTaskStatus;
  reason?: string;
  reviewNote?: string;
  rewardINR?: number;
  submittedAt: string;
  reviewedAt?: string;
};

export const CLIENT_TASK_LIMITS = { batch: 20, perDay: 50, name: 120, proof: 500, note: 500 } as const;

/** Project gigs paid per task are the ones whose work is sending clients for review. */
export function isClientTaskGig(gig: { gigType?: unknown; gig_type?: unknown; payoutType?: unknown; payout_type?: unknown } | null | undefined) {
  if (!gig) return false;
  const type = String(gig.gigType ?? gig.gig_type ?? "").trim().toLowerCase();
  const basis = String(gig.payoutType ?? gig.payout_type ?? "").trim().toLowerCase();
  return type === "project" && basis === "per task";
}

const EMAIL = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/;

/** "  <Client.One@Shop.com>" or "mailto:..." → "client.one@shop.com". */
export function normalizeClientEmail(raw: string) {
  return String(raw ?? "").trim().replace(/^mailto:/i, "").replace(/^<|>$/g, "").trim().toLowerCase();
}

export const isValidClientEmail = (email: string) => email.length >= 6 && email.length <= 254 && EMAIL.test(email);

export const emailDomain = (email: string) => email.slice(email.lastIndexOf("@") + 1);

// Throwaway inboxes: a real client signing up for a service doesn't use one.
const DISPOSABLE = new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.net", "sharklasers.com", "10minutemail.com", "10minutemail.net",
  "tempmail.com", "temp-mail.org", "temp-mail.io", "tempmail.net", "tempmailo.com", "tempr.email", "throwawaymail.com",
  "yopmail.com", "yopmail.net", "getnada.com", "nada.email", "trashmail.com", "trashmail.de", "dispostable.com",
  "maildrop.cc", "mailnesia.com", "mohmal.com", "emailondeck.com", "fakeinbox.com", "mintemail.com", "spamgourmet.com",
  "mailcatch.com", "moakt.com", "tmail.ws", "tmpmail.org", "tmpmail.net", "burnermail.io", "inboxkitten.com",
  "1secmail.com", "1secmail.org", "1secmail.net", "mail.tm", "emailfake.com", "fakemail.net", "discard.email",
]);
export const isDisposableEmail = (email: string) => {
  const domain = emailDomain(email);
  return DISPOSABLE.has(domain) || [...DISPOSABLE].some((d) => domain.endsWith(`.${d}`));
};

// Big free providers: many clients sharing one is normal, so it's no signal.
const FREE_PROVIDERS = new Set(["gmail.com", "googlemail.com", "yahoo.com", "yahoo.in", "yahoo.co.in", "outlook.com", "hotmail.com", "live.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com", "rediffmail.com", "zoho.com", "gmx.com", "yandex.com", "mail.com"]);
export const isFreeProvider = (email: string) => FREE_PROVIDERS.has(emailDomain(email));

// Domains clients mistype most; "gmial.com" or "gmail.con" is almost always one of these.
const COMMON_DOMAINS = ["gmail.com", "yahoo.com", "yahoo.co.in", "yahoo.in", "outlook.com", "hotmail.com", "icloud.com", "live.com", "rediffmail.com", "protonmail.com", "aol.com", "zoho.com"];

/** Edit distance where swapping two neighbouring letters ("gmial") counts as one edit. */
function editDistance(a: string, b: string) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

// Real providers that sit one letter away from a common one ("mail.com" vs "gmail.com"): never "corrected".
const REAL_LOOKALIKES = new Set(["mail.com", "gmx.com", "live.in", "outlook.in", "ymail.com", "email.com", "yahoo.co.uk", "hotmail.co.uk"]);

/** "riya@gmial.com" → "riya@gmail.com": a likely typo in a well-known domain, or null when it looks right. */
export function suggestEmailFix(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 1) return null;
  const domain = email.slice(at + 1);
  if (!domain || COMMON_DOMAINS.includes(domain) || FREE_PROVIDERS.has(domain) || REAL_LOOKALIKES.has(domain)) return null;
  // A mistyped ending first: gmail.con, yahoo.cmo, outlook.om.
  const fixedEnding = domain.replace(/\.(con|cmo|comm|cm|om|vom|xom|coom)$/, ".com");
  const local = email.slice(0, at);
  if (fixedEnding !== domain && COMMON_DOMAINS.includes(fixedEnding)) return `${local}@${fixedEnding}`;
  const match = COMMON_DOMAINS.find((candidate) => editDistance(fixedEnding, candidate) === 1);
  return match ? `${local}@${match}` : null;
}

/** Why a creator can't send this email, before it reaches the server. */
export function clientEmailProblem(email: string, ownEmail?: string | null): string | null {
  if (!email) return "Enter the client's email.";
  if (!isValidClientEmail(email)) return "That isn't a valid email address.";
  if (isDisposableEmail(email)) return "Temporary inboxes aren't accepted. Use the email the client signed up with.";
  if (ownEmail && normalizeClientEmail(ownEmail) === email) return "That's your own email. Send the client's email.";
  return null;
}

/** Pasted text (a column from a sheet, a comma list, a message) → unique emails, plus what didn't look like one. */
export function parseClientEmails(text: string) {
  const seen = new Set<string>();
  const emails: string[] = [];
  const invalid: string[] = [];
  for (const token of String(text ?? "").split(/[\s,;]+/)) {
    const email = normalizeClientEmail(token);
    if (!email) continue;
    if (!isValidClientEmail(email)) { invalid.push(token.trim()); continue; }
    if (seen.has(email)) continue;
    seen.add(email);
    emails.push(email);
  }
  return { emails, invalid };
}

export type ClientTaskRejectReason = { id: string; label: string; creator: string };
export const CLIENT_TASK_REJECT_REASONS: ClientTaskRejectReason[] = [
  { id: "not_found", label: "No sign-up found", creator: "We couldn't find a sign-up with this email on the client's side." },
  { id: "not_onboarded", label: "Signed up, not onboarded", creator: "The client signed up but didn't finish onboarding, so it doesn't count yet." },
  { id: "existing_customer", label: "Already a customer", creator: "This client was already a customer before you reached out." },
  { id: "self_referral", label: "Self-referral", creator: "The client looks like you or someone acting for you. Self-referrals aren't eligible." },
  { id: "fake", label: "Fake or throwaway email", creator: "The email looks fake or temporary, so the sign-up can't be verified." },
  { id: "duplicate", label: "Duplicate client", creator: "This client was already counted under another email or submission." },
  { id: "other", label: "Other", creator: "" },
];
export const clientTaskRejectReason = (id?: string | null) => CLIENT_TASK_REJECT_REASONS.find((r) => r.id === id) ?? CLIENT_TASK_REJECT_REASONS.at(-1)!;
/** The reason as the creator reads it: the preset line, then the team's note. */
export function clientTaskRejectionMessage(reasonId?: string | null, note?: string | null) {
  return [clientTaskRejectReason(reasonId).creator, String(note ?? "").trim()].filter(Boolean).join(" ");
}

export type ClientTaskSummary = { total: number; pending: number; approved: number; rejected: number; earnedINR: number; pendingINR: number };
export function summarizeClientTasks(tasks: Pick<ClientTask, "status" | "rewardINR">[], rateINR: number | null): ClientTaskSummary {
  const summary: ClientTaskSummary = { total: tasks.length, pending: 0, approved: 0, rejected: 0, earnedINR: 0, pendingINR: 0 };
  for (const task of tasks) {
    if (task.status === "Approved") { summary.approved++; summary.earnedINR += Number(task.rewardINR ?? rateINR ?? 0); }
    else if (task.status === "Rejected") summary.rejected++;
    else { summary.pending++; summary.pendingINR += rateINR ?? 0; }
  }
  summary.earnedINR = Math.round(summary.earnedINR * 100) / 100;
  summary.pendingINR = Math.round(summary.pendingINR * 100) / 100;
  return summary;
}

/** A plain rupee payout ("₹150", "INR 1,200") as a number; anything else isn't a per-task rate. */
export function parseTaskRate(payout: unknown): number | null {
  const text = String(payout ?? "").trim();
  if (!/^(₹|INR)?\s*(\d+|\d{1,3}(,\d{2,3})+)(\.\d{1,2})?$/i.test(text)) return null;
  const value = Number(text.replace(/[^\d.]/g, ""));
  return Number.isFinite(value) && value > 0 ? value : null;
}

export type ClientTaskSignal = { id: string; tone: "pass" | "warn" | "fail"; label: string; detail: string };

export type ClientTaskSignalContext = {
  /** The creator's own login email. */
  creatorEmail?: string | null;
  /** Every submission from this creator on this gig, this one included. */
  creatorTasks: Pick<ClientTask, "id" | "clientEmail" | "status" | "submittedAt">[];
  /** The client email belongs to a Reelencer account. */
  isReelencerAccount?: boolean;
};

const localPart = (email: string) => email.slice(0, email.lastIndexOf("@"));
const stem = (email: string) => localPart(email).replace(/[\d._+-]+/g, "");

/** What the reviewer should look at before approving: computed from data the creator can't fake one by one. */
export function clientTaskSignals(task: Pick<ClientTask, "id" | "clientEmail" | "proofUrl" | "submittedAt">, context: ClientTaskSignalContext): ClientTaskSignal[] {
  const email = task.clientEmail;
  const signals: ClientTaskSignal[] = [];
  if (isDisposableEmail(email)) signals.push({ id: "disposable", tone: "fail", label: "Throwaway inbox", detail: `@${emailDomain(email)} hands out temporary inboxes.` });
  const own = normalizeClientEmail(context.creatorEmail ?? "");
  if (own && (own === email || (stem(own).length >= 4 && stem(own) === stem(email)))) {
    signals.push({ id: "self", tone: "fail", label: "Looks like the creator", detail: `Close to the creator's own email (${own}).` });
  }
  if (context.isReelencerAccount) signals.push({ id: "reelencer", tone: "fail", label: "A Reelencer account", detail: "This email belongs to an account on Reelencer, so it may be another creator." });

  const others = context.creatorTasks.filter((t) => t.id !== task.id);
  const domain = emailDomain(email);
  const sameDomain = others.filter((t) => emailDomain(t.clientEmail) === domain).length;
  if (!isFreeProvider(email) && sameDomain >= 3) signals.push({ id: "domain", tone: "warn", label: `${sameDomain + 1} from @${domain}`, detail: `This creator sent ${sameDomain + 1} clients on @${domain}. Check they're different businesses.` });
  const pattern = stem(email);
  const lookalikes = pattern.length >= 3 ? others.filter((t) => emailDomain(t.clientEmail) === domain && stem(t.clientEmail) === pattern).length : 0;
  if (lookalikes >= 1) signals.push({ id: "pattern", tone: "warn", label: "Numbered look-alikes", detail: `${lookalikes + 1} emails like ${pattern}…@${domain} that differ only by numbers or dots.` });

  const at = Date.parse(task.submittedAt);
  const burst = Number.isFinite(at) ? context.creatorTasks.filter((t) => Math.abs(Date.parse(t.submittedAt) - at) <= 10 * 60_000).length : 0;
  if (burst >= 8) signals.push({ id: "burst", tone: "warn", label: `${burst} sent within 10 min`, detail: "A large batch at once. Real sign-ups usually arrive spread out." });
  const decided = others.filter((t) => t.status !== "Pending");
  const rejected = decided.filter((t) => t.status === "Rejected").length;
  if (decided.length >= 5 && rejected / decided.length >= 0.4) signals.push({ id: "history", tone: "warn", label: `${Math.round((rejected / decided.length) * 100)}% rejected before`, detail: `${rejected} of this creator's ${decided.length} reviewed clients were rejected.` });
  if (!task.proofUrl) signals.push({ id: "proof", tone: "warn", label: "No proof link", detail: "No screenshot or link was attached. Verify the sign-up on the client's side." });
  if (!signals.length) signals.push({ id: "clear", tone: "pass", label: "No red flags", detail: "Nothing unusual. Confirm the sign-up on the client's side before approving." });
  return signals;
}

export const clientTaskRisk = (signals: ClientTaskSignal[]) => signals.some((s) => s.tone === "fail") ? "high" : signals.filter((s) => s.tone === "warn" && s.id !== "proof").length ? "medium" : "low";

/** Server error codes from the database functions, in words a creator understands. */
export const CLIENT_TASK_ERRORS: Record<string, { status: number; message: string }> = {
  invalid_email: { status: 400, message: "That isn't a valid email address." },
  own_email: { status: 400, message: "That's your own email. Send the client's email." },
  already_submitted: { status: 409, message: "You've already sent this client." },
  duplicate_client: { status: 409, message: "This client was already sent for this gig." },
  daily_limit: { status: 429, message: `You can send up to ${CLIENT_TASK_LIMITS.perDay} clients a day. Try again tomorrow.` },
  not_approved: { status: 409, message: "You can send clients once your application is approved." },
  not_task_gig: { status: 409, message: "This gig doesn't take client submissions." },
  worker_inactive: { status: 403, message: "Your account is paused, so you can't send clients right now." },
  not_found: { status: 404, message: "Application not found." },
  forbidden: { status: 403, message: "Only the team can review clients." },
  already_reviewed: { status: 409, message: "This client was already reviewed, so it can't be removed." },
  already_paid: { status: 409, message: "This client was approved and paid, so it can't be rejected." },
  invalid_inr_rate: { status: 409, message: "The gig's payout isn't a plain rupee amount, so it can't be credited. Fix the gig's payout first." },
};
