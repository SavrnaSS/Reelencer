// Reminders for creators who applied to a Content Posting gig but haven't linked their account yet (or haven't made
// the change the team asked for). Each one is written for the person and the gig: their name, how long ago they
// applied, the brand's own account brief, their bio code and the pay. The wording moves on with each reminder, from
// a friendly nudge to a clear last call, and the team can send at most one a day and three in all, so nobody is
// spammed. Pure module: the admin console (who can be reminded, what goes out) and the server share it.

import { accountPlatformFor, canReadBio, instructionLines, isContentPostingType, parseAccountInstructions, payoutPhrase } from "./accountSetup";

export const SETUP_REMINDER_COOLDOWN_HOURS = 24;
export const SETUP_REMINDER_MAX = 3;

export type SetupReminders = { count: number; lastAt: string | null };

export function readSetupReminders(value: unknown): SetupReminders {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const count = Number(record.count);
  const lastAt = typeof record.lastAt === "string" && !Number.isNaN(Date.parse(record.lastAt)) ? record.lastAt : null;
  return { count: Number.isFinite(count) && count > 0 ? Math.min(Math.floor(count), 99) : 0, lastAt };
}

export type ReminderCandidate = {
  status: string;
  gigType?: string | null;
  /** The account the creator sent, if any. */
  setupStatus?: string | null;
  reminders?: unknown;
};

export type ReminderState =
  | { eligible: true; stage: number; kind: "link" | "changes" }
  | { eligible: false; reason: string; code: "not_posting" | "decided" | "submitted" | "max" | "cooldown"; nextAt?: string };

/** Whether the team can remind this creator now, and which reminder it would be. */
export function setupReminderState(app: ReminderCandidate, now = Date.now()): ReminderState {
  if (!isContentPostingType(String(app.gigType ?? ""))) return { eligible: false, code: "not_posting", reason: "Only Content Posting gigs need an account." };
  if (app.status !== "Applied" && app.status !== "Pending") return { eligible: false, code: "decided", reason: "The application has already been decided." };
  const changes = app.setupStatus === "ChangesRequested";
  if (app.setupStatus && !changes) return { eligible: false, code: "submitted", reason: "The creator already sent their account." };
  const reminders = readSetupReminders(app.reminders);
  if (reminders.count >= SETUP_REMINDER_MAX) return { eligible: false, code: "max", reason: `All ${SETUP_REMINDER_MAX} reminders have been sent.` };
  if (reminders.lastAt) {
    const nextAt = Date.parse(reminders.lastAt) + SETUP_REMINDER_COOLDOWN_HOURS * 3_600_000;
    if (nextAt > now) return { eligible: false, code: "cooldown", nextAt: new Date(nextAt).toISOString(), reason: `Next reminder possible in ${Math.ceil((nextAt - now) / 3_600_000)}h.` };
  }
  return { eligible: true, stage: reminders.count + 1, kind: changes ? "changes" : "link" };
}

/** "1 hour", "3 hours", "yesterday", "4 days", "2 weeks": how long ago they applied. */
export function sinceApplied(appliedAt: string, now = Date.now()) {
  const hours = Math.max(0, (now - Date.parse(appliedAt)) / 3_600_000);
  if (!Number.isFinite(hours)) return null;
  if (hours < 1) return "less than an hour";
  if (hours < 24) return `${Math.round(hours)} hour${Math.round(hours) === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  if (days === 1) return "a day";
  if (days < 14) return `${days} days`;
  return `${Math.round(days / 7)} weeks`;
}

export type ReminderGig = { title: string; company: string; platform?: string | null; payout?: string | null; payoutType?: string | null; requirements?: unknown };

export type SetupReminderEmail = {
  eyebrow: string;
  subject: string;
  tone: "neutral" | "warning";
  title: string;
  preheader: string;
  intro: string;
  code?: { label: string; value: string; hint?: string };
  highlights: Array<{ label: string; value: string }>;
  stepsTitle: string;
  steps: Array<{ title: string; body: string }>;
  sections: Array<{ label: string; value: string }>;
  ctaLabel: string;
  ctaNote: string;
};

export type SetupReminderInput = {
  firstName?: string;
  gig: ReminderGig;
  /** The application's bio code. */
  code: string;
  appliedAt: string;
  /** 1, 2 or 3: the first nudge, the follow-up, the last call. */
  stage: number;
  kind: "link" | "changes";
  /** The team's note when they asked for a change to the account. */
  changeNote?: string | null;
  /** The handle they sent, when the team asked for a change. */
  handle?: string | null;
  now?: number;
};

export function buildSetupReminderEmail(input: SetupReminderInput): SetupReminderEmail {
  const name = input.firstName?.trim();
  const { gig } = input;
  const title = gig.title.trim() || "your gig";
  const company = gig.company.trim() || "the brand";
  const platform = accountPlatformFor(String(gig.platform ?? ""));
  const readable = canReadBio(platform);
  const pay = payoutPhrase(String(gig.payout ?? ""), String(gig.payoutType ?? ""));
  const brief = instructionLines(parseAccountInstructions(gig.requirements)).slice(0, 4);
  const since = sinceApplied(input.appliedAt, input.now);
  const stage = Math.min(Math.max(1, Math.floor(input.stage)), SETUP_REMINDER_MAX);
  const last = stage >= SETUP_REMINDER_MAX;
  const hi = (text: string) => (name ? `${name}, ${text.charAt(0).toLowerCase()}${text.slice(1)}` : text);
  const highlights = [
    { label: "Gig", value: title },
    ...(pay ? [{ label: "You'd earn", value: pay.charAt(0).toUpperCase() + pay.slice(1) }] : []),
    { label: "Time needed", value: "About 5 minutes" },
  ];
  const footerSafety = { label: "Good to know", value: "We'll never ask for your password. Only your username and the code in your bio." };

  if (input.kind === "changes") {
    const handle = input.handle ? `@${input.handle.replace(/^@/, "")}` : "your account";
    return {
      eyebrow: last ? "Last reminder" : "Reminder",
      subject: last ? `Last reminder: update ${handle} for ${title}` : `${title}: one change to ${handle} and you're in review`,
      tone: last ? "warning" : "neutral",
      title: hi(`One small change to ${handle}`),
      preheader: input.changeNote?.trim() ? `The team asked: ${clip(input.changeNote.trim(), 90)}` : `The team asked for a change before reviewing ${handle}.`,
      intro: `The ${company} team looked at ${handle} for ${title} and asked for a change before they can review it. Once it's done, your application goes straight back into review.`,
      highlights,
      stepsTitle: "To finish",
      steps: [
        { title: "Make the change", body: input.changeNote?.trim() || "Open the gig page to see what the team asked for." },
        { title: "Keep the code in your bio", body: `${input.code} should stay in the ${platform.label} bio until the team approves the account.` },
        { title: "Send it again", body: `Open ${title} on your dashboard and tap Submit under Account setup.` },
      ],
      sections: [
        ...(last ? [{ label: "Why we're writing again", value: `This is our last reminder. Applications with a ready account are reviewed first.` }] : []),
        footerSafety,
      ],
      ctaLabel: "Update my account",
      ctaNote: "Opens your gig page on Reelencer",
    };
  }

  const opener =
    stage === 1
      ? `You applied to ${title}${since ? ` ${since} ago` : ""}, and your spot is waiting on one step: linking the ${platform.label} account you'll post from.`
      : stage === 2
        ? `Your application for ${title} is still open, but the ${company} team can't review it until your ${platform.label} account is linked. It's the only step left.`
        : `This is our last reminder about ${title}. The team reviews applications with a linked account first, and yours is still missing it.`;
  return {
    eyebrow: last ? "Last reminder" : stage === 2 ? "Still interested?" : "One step left",
    subject:
      stage === 1 ? `${title}: one step left to finish your application`
      : stage === 2 ? `Still interested in ${title}? Your account isn't linked yet`
      : `Last reminder: link your account for ${title}`,
    tone: last ? "warning" : "neutral",
    title: stage === 1 ? hi(`Your ${company} spot is waiting`) : stage === 2 ? hi("Still want this gig?") : hi("Last call for this gig"),
    preheader: `Create a dedicated ${platform.label} account, add ${input.code} to its bio and share the username. About 5 minutes.`,
    intro: opener,
    code: { label: "Your profile code", value: input.code, hint: "Only for this gig. Add it anywhere in the new account's bio." },
    highlights,
    stepsTitle: "Finish in about 5 minutes",
    steps: [
      { title: `Create a fresh ${platform.label} account`, body: `Only for ${title}: a personal or existing account can't be linked. Keep it public.` },
      { title: "Add the code to the bio", body: `Paste ${input.code} anywhere in the bio and save.` },
      { title: "Share the username", body: `Open ${title} on your dashboard and enter it under Account setup. ${readable ? "We spot the code on our own." : "The team checks the code."}` },
    ],
    sections: [
      ...(brief.length ? [{ label: `From ${company}'s brief`, value: brief.map((line) => `• ${line}`).join("\n") }] : []),
      ...(stage > 1
        ? [{ label: "Changed your mind?", value: last ? "No problem. You can ignore this email: it's the last one about this gig." : "No problem. You can ignore this email. We'll write about it once more at most." }]
        : []),
      footerSafety,
    ],
    ctaLabel: "Link my account",
    ctaNote: "Opens your gig page on Reelencer",
  };
}

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : value);
