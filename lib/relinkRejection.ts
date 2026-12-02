// Turning down a replacement account (the fresh account a creator links after the team removed the gig's previous
// one). Two outcomes, the same choice the platform makes when it rejects an application:
//  - "account": this account isn't accepted; the creator stays approved and links a different one. The handle is
//    refused for this gig from then on.
//  - "gig": the creator's approval for the gig ends (the application is rejected).
// Pure module: reasons and creator-facing copy shared by the admin queue, the API and tests.

export type RelinkRejectMode = "account" | "gig";

export type RelinkRejectReason = { id: string; label: string; creator: string; modes: RelinkRejectMode[] };

export const RELINK_REJECT_REASONS: RelinkRejectReason[] = [
  { id: "same_account", label: "Same or similar to the removed account", creator: "It looks like the same account, or a copy of the one that was removed.", modes: ["account", "gig"] },
  { id: "not_dedicated", label: "Personal or unrelated content", creator: "It carries personal or unrelated posts. A gig account has to be dedicated to gig content only.", modes: ["account"] },
  { id: "ownership", label: "Ownership couldn't be confirmed", creator: "We couldn't confirm the account is yours: the code wasn't in the bio when we checked.", modes: ["account"] },
  { id: "inauthentic", label: "Private, empty or inauthentic", creator: "The profile is private, empty, or shows signs of bought followers or engagement.", modes: ["account", "gig"] },
  { id: "used_elsewhere", label: "Already used by someone else", creator: "This account is already linked to another creator or gig on Reelencer.", modes: ["account"] },
  { id: "repeat_violations", label: "Repeated violations of the gig norms", creator: "Accounts linked to this gig were removed or turned down more than once for not following the gig norms.", modes: ["gig"] },
  { id: "no_account", label: "No suitable account linked", creator: "No account that meets the gig norms was linked in time.", modes: ["gig"] },
  { id: "other", label: "Other", creator: "", modes: ["account", "gig"] },
];

export const reasonsFor = (mode: RelinkRejectMode) => RELINK_REJECT_REASONS.filter((reason) => reason.modes.includes(mode));
export const rejectReason = (id: string) => RELINK_REJECT_REASONS.find((reason) => reason.id === id) ?? RELINK_REJECT_REASONS.at(-1)!;

/** The reason as the creator reads it: the preset line, then the team's note. "Other" needs a note. */
export function rejectionMessage(reasonId: string, note?: string) {
  const preset = rejectReason(reasonId).creator;
  const extra = String(note ?? "").trim();
  return [preset, extra].filter(Boolean).join(" ");
}
