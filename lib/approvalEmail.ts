// The "you're approved" email, written for the gig the creator was approved for: what the work is, what it pays,
// and the exact first steps, instead of a generic "your application moved forward". Client-task gigs quote their
// own guide (search keywords, the opening of the ready message); posting gigs explain posting and pay; everything
// else gets a friendly, gig-named version. Pure module: the mailer calls it and tests read it.

import { guideStats, parseClientGuide, parseClientGuideText } from "./clientGuide";
import { isClientTaskGig, CLIENT_TASK_LIMITS } from "./clientTasks";
import { isContentPostingType, payoutPhrase } from "./accountSetup";

export type ApprovalGig = {
  title: string;
  company: string;
  gigType?: string | null;
  payout?: string | null;
  payoutType?: string | null;
  requirements?: unknown;
};

export type ApprovalEmailInput = {
  firstName?: string;
  gig: ApprovalGig;
  /** The onboarding WhatsApp group, when the team issued one. */
  groupLink?: string | null;
  groupJoined?: boolean;
  /** The hiring team's own note on this approval. */
  note?: string | null;
};

export type ApprovalEmail = {
  eyebrow: string;
  subject: string;
  title: string;
  preheader: string;
  intro: string;
  highlights: Array<{ label: string; value: string }>;
  sections: Array<{ label: string; value: string }>;
  stepsTitle: string;
  steps: Array<{ title: string; body: string }>;
  ctaLabel: string;
  ctaNote?: string;
  secondaryCtaLabel?: string;
  secondaryCtaHref?: string;
};

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1).replace(/\s+\S*$/, "")}…` : value);
const quoteList = (items: string[]) => items.map((item) => `"${item}"`).join(", ");
const safeLink = (link?: string | null) => (link && /^https:\/\/\S+$/i.test(link.trim()) ? link.trim() : null);

export function buildApprovalEmail({ firstName, gig, groupLink, groupJoined, note }: ApprovalEmailInput): ApprovalEmail {
  const name = firstName?.trim();
  const company = gig.company.trim() || "The hiring team";
  const link = safeLink(groupLink);
  const groupStep = link && !groupJoined
    ? [{ title: "Join the WhatsApp group", body: `${company} shares updates and answers questions there. Tap "I've joined" on the gig once you're in.` }]
    : [];
  const teamNote = String(note ?? "").trim();
  const sections = teamNote ? [{ label: `A note from ${company}`, value: teamNote }] : [];
  const groupCta = link && !groupJoined ? { secondaryCtaLabel: "Join the WhatsApp group", secondaryCtaHref: link } : {};
  const youre = name ? `You're in, ${name}!` : "You're in!";

  if (isClientTaskGig(gig)) {
    const pay = String(gig.payout ?? "").trim();
    const guide = parseClientGuide(parseClientGuideText(gig.requirements));
    const stats = guideStats(guide);
    const blocks = guide?.parts.flatMap((p) => p.sections.flatMap((s) => s.blocks)) ?? [];
    const keywords = blocks.flatMap((b) => (b.kind === "keywords" ? b.items : []));
    const message = blocks.find((b) => b.kind === "message");
    const steps = [
      ...groupStep,
      guide
        ? {
            title: "Find people who want this",
            body: keywords.length
              ? `Search Instagram for ${quoteList(keywords.slice(0, 3))}${keywords.length > 3 ? ` and ${keywords.length - 3} more keywords` : ""}, open busy reels and look for people asking questions in the comments.`
              : `Follow the client guide on your gig page to find people interested in ${company}.`,
          }
        : { title: "Find people who want this", body: `${company} shares how to find clients${link ? " in the WhatsApp group" : " on your gig page"}.` },
      {
        title: "Send them a friendly message",
        body: message && message.kind === "message"
          ? `Start from the ready message ("${clip(message.text, 90)}") and make it personal. It's one tap to copy on your gig page.`
          : "Keep it short, personal and honest. No bulk messages and no promises of earnings.",
      },
      {
        title: "Add their email once they sign up",
        body: `When they join ${company} with their own email, add it under Your clients on the gig page. Up to ${CLIENT_TASK_LIMITS.perDay} a day.`,
      },
      { title: "Get paid for each verified client", body: `${pay || "Your payout"} goes to your Reelencer wallet as soon as the team verifies the sign-up. You'll get an email for each one.` },
    ];
    return {
      eyebrow: "Application approved",
      subject: `You're approved: earn ${pay || "per client"} for every ${company} client`,
      title: `${youre} Start earning ${pay || "per client"} for every client`,
      preheader: `${company} approved you. Here's how to find your first client today.`,
      intro: `${company} approved you for ${gig.title}. Your job is simple: find people interested in ${company}, help them sign up, and get paid for each one the team verifies.`,
      highlights: [
        { label: "You earn", value: pay ? `${pay} per verified client` : "Per verified client" },
        { label: "Your guide", value: guide ? [stats.keywords && `${stats.keywords} keywords`, stats.messages && "ready message", stats.checklist && "daily checklist"].filter(Boolean).join(" · ") || "On your gig page" : link ? "In the WhatsApp group" : "On your gig page" },
      ],
      sections,
      stepsTitle: `Your first client in ${steps.length} steps`,
      steps,
      ctaLabel: "Open my client guide",
      ctaNote: "Everything is on your gig page: the guide, your clients and what you've earned.",
      ...groupCta,
    };
  }

  if (isContentPostingType(gig.gigType ?? "")) {
    const pay = payoutPhrase(gig.payout ?? undefined, gig.payoutType ?? undefined);
    return {
      eyebrow: "Application approved",
      subject: `You're approved: start posting for ${company}`,
      title: `${youre} Time to post your first reel`,
      preheader: `${company} approved you for ${gig.title}. Here's how you get paid.`,
      intro: `${company} approved you for ${gig.title}. Your account is linked, so the reels you post on it now count toward your earnings.`,
      highlights: [
        { label: "You earn", value: pay ? pay.charAt(0).toUpperCase() + pay.slice(1) : "Per approved reel" },
        { label: "Account", value: "Linked and verified" },
      ],
      sections,
      stepsTitle: "How to get paid",
      steps: [
        ...groupStep,
        { title: "Follow the brief", body: "The brief, sample videos and any reference files are on your gig page." },
        { title: "Post and submit each reel", body: "Post on your linked account, then send the reel's link from Linked accounts so it counts." },
        { title: "Get paid", body: "Approved reels are credited to your Reelencer wallet in the next payout cycle." },
      ],
      ctaLabel: "Open the brief",
      ...groupCta,
    };
  }

  return {
    eyebrow: "Application approved",
    subject: `You're approved: ${gig.title}`,
    title: `${youre} ${company} approved your application`,
    preheader: `Here's what to do next for ${gig.title}.`,
    intro: `${company} approved you for ${gig.title}. Your gig page has everything you need to start.`,
    highlights: [
      { label: "Gig", value: gig.title },
      ...(gig.payout ? [{ label: "Payout", value: `${gig.payout}${gig.payoutType ? ` ${String(gig.payoutType).toLowerCase()}` : ""}` }] : []),
    ],
    sections,
    stepsTitle: "What to do next",
    steps: [
      ...groupStep,
      { title: "Open your gig page", body: "Your next steps, the brief and updates from the team are all there." },
      { title: "Do the work", body: "Follow the brief and send your work for review from the gig page." },
      { title: "Get paid", body: "Approved work is paid to your Reelencer wallet." },
    ],
    ctaLabel: "Start now",
    ...groupCta,
  };
}

export type InviteEmailInput = {
  firstName?: string;
  gig: ApprovalGig;
  groupLink?: string | null;
  /** Whether the application is already approved, or still in screening. */
  approved: boolean;
  /** The hiring team's note: the automatic invite's note, or the recruiter note on a manual one. */
  note?: string | null;
  /** Sent automatically right after applying (otherwise the team issued the link by hand). */
  automatic?: boolean;
};

/**
 * The WhatsApp group invite, written for the gig: what the group is for on this kind of work, where the
 * application stands, and the two taps that matter (join, then "I've joined"). The same safety line on every one.
 */
export function buildWhatsappInviteEmail({ firstName, gig, groupLink, approved, note, automatic }: InviteEmailInput): ApprovalEmail {
  const name = firstName?.trim();
  const company = gig.company.trim() || "The hiring team";
  const link = safeLink(groupLink);
  const clientWork = isClientTaskGig(gig);
  const posting = isContentPostingType(gig.gigType ?? "");
  const pay = String(gig.payout ?? "").trim();
  const guide = clientWork ? parseClientGuide(parseClientGuideText(gig.requirements)) : null;
  const teamNote = String(note ?? "").trim();

  const purpose = clientWork
    ? `tips on finding clients, answers when a client asks something you're unsure about, and updates from ${company}`
    : posting
      ? `the posting brief, schedule changes and updates from ${company}`
      : `instructions and updates from ${company}`;
  const after = approved
    ? clientWork
      ? { title: "Start finding clients", body: guide ? "Your client guide is on your gig page: search keywords, a ready message to copy, and a daily checklist." : "Open your gig page for your next steps, then add each client's email under Your clients." }
      : { title: "Start the work", body: "Your next steps and the brief are on your gig page." }
    : {
        title: "We'll email you the decision",
        body: clientWork && guide
          ? "Once you're approved, your gig page unlocks the full client guide: search keywords, a ready message and a daily checklist."
          : "You'll hear from us as soon as the hiring team reviews your application.",
      };
  const greeting = name ? `${name}, join` : "Join";

  return {
    eyebrow: "WhatsApp group invite",
    subject: approved ? `Your ${company} WhatsApp group is ready` : `Join the ${company} WhatsApp group for ${gig.title}`,
    title: `${greeting} the ${company} group`,
    preheader: clientWork && pay ? `Get tips for earning ${pay} per client, straight from ${company}.` : `Updates for ${gig.title}, straight from ${company}.`,
    intro: automatic
      ? `Thanks for applying to ${gig.title}! While the team reviews your application, join the group for ${purpose}.`
      : `${company} added you to the group for ${gig.title}. It's where you'll get ${purpose}.`,
    highlights: [
      { label: "Application", value: approved ? "Approved" : "In review" },
      ...(clientWork && pay ? [{ label: "You'll earn", value: `${pay} per verified client` }] : posting && gig.payout ? [{ label: "Payout", value: payoutPhrase(gig.payout ?? undefined, gig.payoutType ?? undefined) || String(gig.payout) }] : []),
    ],
    sections: [
      ...(teamNote ? [{ label: `A note from ${company}`, value: teamNote }] : []),
      { label: "Stay safe", value: "Only join through the button in this email. Reelencer and the team will never ask for your password or an OTP in a group." },
    ],
    stepsTitle: "Two taps, then you're set",
    steps: [
      { title: "Join the group", body: link ? "Tap the button below to open WhatsApp." : "The link will appear on your gig page as soon as the team adds it." },
      { title: "Tap \"I've joined\"", body: "On your application, so the team knows you're in." },
      after,
    ],
    ctaLabel: link ? "Join the WhatsApp group" : "Open my application",
    ctaNote: link ? "The link opens WhatsApp on your phone." : undefined,
    secondaryCtaLabel: approved ? "Open my gig page" : "View my application",
  };
}
