import test from "node:test";
import assert from "node:assert/strict";
import { pickFindings, removalNotice } from "@/lib/linkedAccountRemovalCopy";

const base = {
  handle: "astuuanimates", platform: "Instagram", gigTitle: "Anime reaction reels", blockRelink: true, creditedINR: 0,
  reels: 5, approvedReels: 0, rejectedReels: 4, linkedAt: "2026-11-28T12:15:00Z", removedAt: "2026-12-02T10:00:00Z",
};

test("a gig-norms removal names the account, the findings, the review record and how to come back", () => {
  const notice = removalNotice({ ...base, reason: "off_brief", findings: ["personal", "brief", "bought"] });
  assert.equal(notice.headline, "Linked account @astuuanimates doesn't comply with the gig norms for Anime reaction reels.");
  assert.equal(notice.subject, "@astuuanimates has been removed from Anime reaction reels");
  const why = notice.sections[0].value;
  assert.match(why, /dedicated to gig content/);
  assert.match(why, /format, length, hook/);
  assert.doesNotMatch(why, /paid or automated/, "a fraud finding doesn't leak into a gig-norms removal");
  assert.match(why, /4 of 5 reels were rejected in review/);
  assert.deepEqual(notice.steps.map((s) => s.title), ["Use a dedicated account", "Make every reel to the gig norms", "Link it and start posting"]);
  assert.match(notice.steps[0].body, /can't be linked again/);
  assert.equal(notice.ctaToGig, true);
  assert.equal(notice.highlights.find((h) => h.label === "Linking again")?.value, "Not allowed");
});

test("wallet credits are reassured, and non-policy removals read as an update", () => {
  const notice = removalNotice({ ...base, reason: "wrong_account", blockRelink: false, creditedINR: 1250 });
  assert.equal(notice.eyebrow, "Account update");
  assert.match(notice.sections[1].value, /₹1,250 already credited/);
  assert.equal(notice.steps[0].title, "Link the right account");
  assert.equal(notice.ctaToGig, true, "the right account is linked from the gig's setup");
  assert.equal(removalNotice({ ...base, reason: "duplicate" }).ctaToGig, false, "a duplicate leaves the other link in place");
});

test("findings are limited to the reason's own list", () => {
  assert.deepEqual(pickFindings("fraud", ["bought", "personal", "nope"]).map((f) => f.id), ["bought"]);
  assert.deepEqual(pickFindings("duplicate", ["bought"]), []);
});

test("the email points at the gig's fresh setup only when the gig's own account was removed", () => {
  const onGig = removalNotice({ ...base, reason: "off_brief" });
  assert.equal(onGig.ctaToGig, true);
  assert.equal(onGig.ctaLabel, "Link a new account");
  assert.match(onGig.steps[2].body, /under Account setup, the same way you linked your first account/);
  const extra = removalNotice({ ...base, reason: "off_brief", relinkOnGig: false });
  assert.equal(extra.ctaToGig, false);
  assert.match(extra.steps[2].body, /from Accounts in your dashboard/);
});
