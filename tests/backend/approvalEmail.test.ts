import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildApprovalEmail } from "../../lib/approvalEmail";
import { encodeClientGuide } from "../../lib/clientGuide";
import { renderBrandEmail } from "../../lib/email/brandEmail";

const guideLine = encodeClientGuide(readFileSync("tests/backend/fixtures/avokartoClientGuide.txt", "utf8"))!;
const clientGig = { title: "Client acquisition - DM Process", company: "Avokarto.com", gigType: "Project", payout: "₹150", payoutType: "Per task", requirements: ["Brief::x", guideLine] };

test("a client-task approval names the pay, quotes the guide and lays out the first client", () => {
  const email = buildApprovalEmail({ firstName: "Sumit", gig: clientGig, groupLink: "https://chat.whatsapp.com/abc", groupJoined: false, note: "Welcome aboard!" });
  assert.equal(email.subject, "You're approved: earn ₹150 for every Avokarto.com client");
  assert.equal(email.title, "You're in, Sumit! Start earning ₹150 for every client");
  assert.deepEqual(email.highlights[0], { label: "You earn", value: "₹150 per verified client" });
  assert.equal(email.highlights[1].value, "7 keywords · ready message · daily checklist");
  assert.deepEqual(email.steps.map((s) => s.title), ["Join the WhatsApp group", "Find people who want this", "Send them a friendly message", "Add their email once they sign up", "Get paid for each verified client"]);
  assert.match(email.steps[1].body, /"AI dropshipping store", "AI dropshipping", "Automated dropshipping store" and 4 more keywords/);
  assert.match(email.steps[2].body, /\("Hey! We're from Avokarto\.com.*…"\)/);
  assert.deepEqual(email.sections, [{ label: "A note from Avokarto.com", value: "Welcome aboard!" }]);
  assert.equal(email.secondaryCtaHref, "https://chat.whatsapp.com/abc");
  assert.equal(email.stepsTitle, "Your first client in 5 steps");

  const joined = buildApprovalEmail({ gig: clientGig, groupLink: "https://chat.whatsapp.com/abc", groupJoined: true });
  assert.equal(joined.steps.length, 4, "no join step once they're in the group");
  assert.equal(joined.stepsTitle, "Your first client in 4 steps");
  assert.equal(joined.secondaryCtaHref, undefined);
  assert.equal(joined.title, "You're in! Start earning ₹150 for every client");
});

test("without a guide the client email still explains the work; other gig types get their own version", () => {
  const plain = buildApprovalEmail({ gig: { ...clientGig, requirements: [] }, groupLink: "javascript:alert(1)" });
  assert.equal(plain.highlights[1].value, "On your gig page");
  assert.equal(plain.secondaryCtaHref, undefined, "unsafe links are never used");
  assert.match(plain.steps[0].body, /on your gig page/);

  const posting = buildApprovalEmail({ firstName: "Riya", gig: { title: "Reels", company: "Lumi", gigType: "Content Posting", payout: "₹300", payoutType: "Per post" } });
  assert.equal(posting.subject, "You're approved: start posting for Lumi");
  assert.match(posting.steps.map((s) => s.title).join("|"), /Post and submit each reel/);

  const other = buildApprovalEmail({ gig: { title: "Edit videos", company: "Studio", gigType: "Workspace", payout: "₹500", payoutType: "Per task" } });
  assert.equal(other.title, "You're in! Studio approved your application");
  assert.deepEqual(other.highlights[1], { label: "Payout", value: "₹500 per task" });
});

test("the email renders with every step and no raw markdown", () => {
  const email = buildApprovalEmail({ firstName: "Sumit", gig: clientGig, groupLink: "https://chat.whatsapp.com/abc" });
  const { html, text } = renderBrandEmail({ siteUrl: "https://reelencer.com", ...email, tone: "success", stepsBeforeCta: true, cta: { label: email.ctaLabel, href: "https://reelencer.com/dashboard" } });
  for (const step of email.steps) assert.ok(text.includes(step.title));
  assert.ok(!html.includes("**") && !text.includes("**"));
  assert.ok(html.includes("Open my client guide"));
});
