// What the team picks when permanently removing a linked account, and what the creator is told about it.
// Pure module: the admin dialog uses it to preview the creator's email, and the server uses it to send that email,
// so the preview and the email can't drift apart.

export const REMOVAL_REASON_IDS = ["off_brief", "duplicate", "fraud", "creator_request", "wrong_account", "other"] as const;
export type RemovalReasonId = (typeof REMOVAL_REASON_IDS)[number];

export type RemovalReasonOption = { id: RemovalReasonId; label: string; hint: string };
export const REMOVAL_REASON_OPTIONS: RemovalReasonOption[] = [
  { id: "off_brief", label: "Doesn't comply with gig norms", hint: "Reels after linking don't follow the gig's brief or content rules." },
  { id: "fraud", label: "Inauthentic activity", hint: "Bought views or followers, a borrowed account, or engagement manipulation." },
  { id: "duplicate", label: "Duplicate link", hint: "The same account is linked more than once." },
  { id: "wrong_account", label: "Linked by mistake", hint: "Linked to the wrong creator or gig." },
  { id: "creator_request", label: "Creator asked", hint: "The creator asked us to remove it." },
  { id: "other", label: "Other policy issue", hint: "Explain in the note; it's not shown to the creator." },
];

/** Specific findings behind a reason. The creator sees the `creator` line, so it's written to them. */
export type RemovalFinding = { id: string; label: string; creator: string };
export const REMOVAL_FINDINGS: Partial<Record<RemovalReasonId, RemovalFinding[]>> = {
  off_brief: [
    { id: "unrelated", label: "Unrelated content", creator: "Reels posted after linking aren't about the gig's topic or product." },
    { id: "personal", label: "Personal or mixed-use account", creator: "The account mixes personal posts with gig reels. Gigs need an account dedicated to gig content." },
    { id: "brief", label: "Missed brief requirements", creator: "Reels miss required parts of the brief, such as the format, length, hook, caption, hashtags or tags." },
    { id: "niche", label: "Audience doesn't fit", creator: "The account's niche and audience don't match the audience this gig is made for." },
    { id: "reposted", label: "Reposted or low quality", creator: "Reels are reposts, re-uploads or below the gig's quality bar." },
    { id: "no_reels", label: "No gig reels posted", creator: "No reels made for this gig were posted after the account was linked." },
  ],
  fraud: [
    { id: "bought", label: "Bought views or followers", creator: "Views or followers on the account appear to come from paid or automated sources." },
    { id: "borrowed", label: "Not the creator's own account", creator: "The account doesn't appear to be owned and run by you." },
    { id: "engagement", label: "Engagement manipulation", creator: "Engagement appears to come from pods, giveaways or other artificial boosting." },
  ],
};

export function findingsFor(reason: RemovalReasonId | null | undefined) {
  return (reason && REMOVAL_FINDINGS[reason]) || [];
}

/** Keeps only findings that belong to the reason, in their listed order. */
export function pickFindings(reason: RemovalReasonId, ids: readonly string[] | undefined) {
  const wanted = new Set(ids ?? []);
  return findingsFor(reason).filter((f) => wanted.has(f.id));
}

export type RemovalNoticeInput = {
  handle: string;
  platform: string;
  gigTitle: string;
  reason: RemovalReasonId;
  findings?: readonly string[];
  blockRelink: boolean;
  /** Wallet credits that stay with the creator. */
  creditedINR: number;
  reels: number;
  approvedReels: number;
  rejectedReels: number;
  linkedAt?: string | null;
  removedAt?: string | Date;
  /** The gig's own account was removed, so the gig page offers the setup again for a fresh account. Default true. */
  relinkOnGig?: boolean;
};

export type RemovalNotice = {
  subject: string;
  preheader: string;
  eyebrow: string;
  title: string;
  tone: "closed" | "warning" | "neutral";
  /** The one-line reason, e.g. "Linked account @x doesn't comply with the gig norms for Y." */
  headline: string;
  intro: string;
  highlights: Array<{ label: string; value: string }>;
  sections: Array<{ label: string; value: string }>;
  stepsTitle?: string;
  steps: Array<{ title: string; body: string }>;
  /** Point the main button at the gig page's account setup (true) or at the creator's accounts (false). */
  ctaToGig: boolean;
  ctaLabel: string;
  note: string;
};

const at = (handle: string) => `@${handle.replace(/^@+/, "")}`;
const money = (n: number) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const day = (value: string | Date | null | undefined) => {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
};

/** One sentence of evidence from the review record, or "" when there's nothing useful to say. */
function evidence(input: RemovalNoticeInput) {
  const since = day(input.linkedAt);
  const from = since ? `Since it was linked on ${since}` : "Since it was linked";
  if (input.reels === 0) return `${from}, no reels were submitted for this gig.`;
  if (input.approvedReels === 0 && input.rejectedReels > 0)
    return `${from}, ${input.rejectedReels} of ${input.reels} reel${input.reels === 1 ? " was" : "s were"} rejected in review and none met the gig's requirements.`;
  if (input.rejectedReels > input.approvedReels)
    return `${from}, ${input.rejectedReels} of ${input.reels} reels were rejected in review for not meeting the gig's requirements.`;
  return "";
}

/** The one-line reason the creator reads, in the email and on their dashboard. Unknown reasons read as "other". */
export function removalHeadline(reason: string, rawHandle: string, gigTitle: string) {
  const handle = at(rawHandle);
  const gig = gigTitle || "your gig";
  const headlines: Record<RemovalReasonId, string> = {
    off_brief: `Linked account ${handle} doesn't comply with the gig norms for ${gig}.`,
    fraud: `Linked account ${handle} doesn't meet Reelencer's authenticity policy.`,
    duplicate: `${handle} was linked more than once, so the duplicate link was removed.`,
    wrong_account: `${handle} was linked to the wrong gig or profile by mistake.`,
    creator_request: `As you asked, we've removed ${handle} from ${gig}.`,
    other: `After a review, ${handle} can no longer be used for ${gig}.`,
  };
  return headlines[(REMOVAL_REASON_IDS as readonly string[]).includes(reason) ? (reason as RemovalReasonId) : "other"];
}

/** Everything the creator's removal email says, per reason. */
export function removalNotice(input: RemovalNoticeInput): RemovalNotice {
  const handle = at(input.handle);
  const gig = input.gigTitle || "your gig";
  const findings = pickFindings(input.reason, input.findings);
  const blocked = input.blockRelink;
  const removedOn = day(input.removedAt ?? new Date());
  const onGig = input.relinkOnGig !== false;
  const linkWhere = onGig
    ? "Open the gig on your dashboard and add it under Account setup, the same way you linked your first account."
    : "Add it from Accounts in your dashboard.";

  const headline = removalHeadline(input.reason, input.handle, gig);
  const policy = input.reason === "off_brief" || input.reason === "fraud" || input.reason === "other";

  // The intro already states the headline; this section adds the specifics (or repeats it when there are none).
  const proof = input.reason === "off_brief" ? evidence(input) : "";
  const whyLines = [...findings.map((f) => `• ${f.creator}`), ...(proof ? [proof] : [])];
  if (!whyLines.length) whyLines.push(headline);

  const intro = policy
    ? `${headline} Our review team has permanently removed it from the gig. It no longer shows in your dashboard, and its reels aren't tracked or paid from now on.`
    : `${headline} It no longer shows in your dashboard, and its reels aren't tracked for this gig from now on.`;

  const kept = input.creditedINR > 0
    ? `${money(input.creditedINR)} already credited from this account stays in your wallet. Past payouts and earnings claims aren't affected.`
    : "Your wallet, past payouts and earnings claims aren't affected.";

  const sections = [
    { label: "Why it was removed", value: whyLines.join("\n") },
    { label: "What you keep", value: kept },
  ];

  const relink = blocked
    ? `${handle} can't be linked to Reelencer gigs again.`
    : `${handle} can be linked again once it meets the gig's norms.`;

  let steps: RemovalNotice["steps"] = [];
  let stepsTitle: string | undefined;
  if (input.reason === "off_brief" || input.reason === "other") {
    stepsTitle = "Want to keep working on this gig?";
    steps = [
      {
        title: "Use a dedicated account",
        body: `Link an account you use only for gig content: no personal posts, reposts or unrelated reels. ${blocked ? `${handle} can't be linked again, so this needs to be a different account.` : "It can be a fresh account or a cleaned-up one."}`,
      },
      {
        title: "Make every reel to the gig norms",
        body: "Read the gig brief before you post and follow it in every reel: the topic, format, length, hook, caption, hashtags and tags. Reels that miss it are rejected and aren't paid.",
      },
      {
        title: "Link it and start posting",
        body: `${linkWhere} Once our team approves it, your gig reels are tracked and paid as usual.`,
      },
    ];
  } else if (input.reason === "fraud") {
    stepsTitle = "If you want to work with us in future";
    steps = [
      { title: "Use only your own, authentic account", body: "Link an account you own and run yourself, with real views and followers. Paid, automated or boosted engagement isn't allowed on any gig." },
      { title: "Follow the gig norms", body: `Post reels made for the gig, following its brief. ${linkWhere} Our team reviews every new account before reels are paid.` },
    ];
  } else if (input.reason === "wrong_account") {
    stepsTitle = "What to do next";
    steps = [{ title: "Link the right account", body: `${linkWhere} Our team will approve it like any new link.` }];
  } else if (input.reason === "duplicate") {
    stepsTitle = "What to do next";
    steps = [{ title: "Nothing, if your other link is active", body: `Keep posting from the remaining link of ${handle}. If you can't see it in Accounts, reply to this email.` }];
  }

  return {
    subject: policy ? `${handle} has been removed from ${gig}` : `${handle} was removed from ${gig}`,
    preheader: headline,
    eyebrow: policy ? "Account removed" : "Account update",
    title: policy ? `We've permanently removed ${handle}` : `${handle} has been removed`,
    tone: policy ? "closed" : "neutral",
    headline,
    intro,
    highlights: [
      { label: "Account", value: `${handle} · ${input.platform}` },
      { label: "Gig", value: gig },
      { label: "Removed on", value: removedOn },
      { label: "Linking again", value: blocked ? "Not allowed" : "Allowed" },
    ],
    sections: [...sections, { label: "This account", value: relink }],
    stepsTitle,
    steps,
    ctaToGig: onGig && input.reason !== "duplicate",
    ctaLabel: onGig && input.reason !== "duplicate" ? "Link a new account" : "Open my accounts",
    note: policy
      ? "If you think this was a mistake, reply to this email within 7 days with the account handle and anything we should know, and our team will take another look."
      : "If you didn't expect this, reply to this email and our team will help.",
  };
}
