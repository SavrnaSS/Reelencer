import test from "node:test";
import assert from "node:assert/strict";
import { chooseReelHome, gigMatchScore, profileSiblings, reelKey, sameProfile, type ReelHome } from "@/lib/reelIdentity";

test("reel keys match the database's for every link form", () => {
  assert.equal(reelKey("https://www.instagram.com/reel/AbC_1-x/?igsh=1"), "ig:AbC_1-x");
  assert.equal(reelKey("https://m.instagram.com/someone/p/AbC_1-x"), "ig:AbC_1-x");
  assert.equal(reelKey(" https://instagram.com/reels/AbC_1-x/ "), "ig:AbC_1-x");
  assert.equal(reelKey("https://www.youtube.com/watch?feature=share&v=dQw4w9WgXcQ"), "yt:dQw4w9WgXcQ");
  assert.equal(reelKey("https://youtu.be/dQw4w9WgXcQ?t=3"), "yt:dQw4w9WgXcQ");
  assert.equal(reelKey("https://youtube.com/shorts/dQw4w9WgXcQ"), "yt:dQw4w9WgXcQ");
  assert.equal(reelKey("https://www.tiktok.com/@me/video/123456"), "tt:123456");
  assert.equal(reelKey("https://Example.com/Clip/9/?x=1#t"), "url:https://example.com/clip/9");
});

const link = (id: string, extra: Partial<ReelHome> = {}): ReelHome => ({
  id, platform: "Instagram", handle: "same.profile", workerCode: "WKR-1", status: "active", linkedAt: "2026-12-01T06:00:00Z", ...extra,
});

test("the same profile is one platform, one creator and one username or account ID", () => {
  assert.equal(sameProfile(link("a"), link("b", { handle: "@Same.Profile" })), true);
  assert.equal(sameProfile(link("a"), link("b", { platform: "YouTube" })), false);
  assert.equal(sameProfile(link("a"), link("b", { workerCode: "WKR-2" })), false);
  assert.equal(sameProfile(link("a", { platformUserId: "77" }), link("b", { handle: "renamed", platformUserId: "77" })), true);
  const siblings = profileSiblings([link("a"), link("b"), link("c", { handle: "other" })]);
  assert.deepEqual(siblings.get("a")?.map((l) => l.id), ["b"]);
  assert.deepEqual(siblings.get("c"), []);
});

test("a caption naming the brand outweighs words from a title", () => {
  assert.ok(gigMatchScore("Loving my new #Avokarto haul!", { company: "Avokarto" }) >= 3);
  assert.ok(gigMatchScore("thanks @avo.karto", { company: "Avo Karto" }) >= 3);
  assert.equal(gigMatchScore("Morning routine", { company: "Avokarto", title: "Record an indoor reaction video" }), 0);
  assert.equal(gigMatchScore(undefined, { company: "Avokarto" }), 0);
  // Generic words never decide.
  assert.equal(gigMatchScore("Official reel for the brand", { company: "Official Brand Media" }), 0);
});

test("a new reel lands on one link, the same answer from every sibling", () => {
  const a = link("a", { linkedAt: "2026-11-01T06:00:00Z", company: "Avokarto", gigTitle: "Avokarto reels" });
  const b = link("b", { linkedAt: "2026-12-01T06:00:00Z", company: "Zestly", gigTitle: "Zestly reels" });
  const paused = link("p", { linkedAt: "2026-12-05T06:00:00Z", status: "paused" });
  const links = [a, b, paused];
  // No brand in the caption: the gig linked most recently before it went live.
  assert.equal(chooseReelHome(links, { postedAt: "2026-12-03T10:00:00Z", caption: "day in my life" })?.id, "b");
  assert.equal(chooseReelHome([b, a], { postedAt: "2026-12-03T10:00:00Z" })?.id, "b", "order doesn't matter");
  // Before B was linked only A's window includes it.
  assert.equal(chooseReelHome(links, { postedAt: "2026-11-20T10:00:00Z", caption: "Zestly" })?.id, "a");
  // The caption names A's brand.
  assert.equal(chooseReelHome(links, { postedAt: "2026-12-03T10:00:00Z", caption: "my #avokarto order" })?.id, "a");
  // Nothing eligible.
  assert.equal(chooseReelHome([paused], { postedAt: "2026-12-06T10:00:00Z" }), undefined);
});

test("brand matching reads captions the way creators write them", () => {
  const named = (caption: string, company: string) => gigMatchScore(caption, { company }) >= 3;
  // Named: word, hashtag, mention, joined or split, with suffixes, any case or accents.
  assert.ok(named("Trying Ola for my commute", "Ola"));
  assert.ok(named("#OLA ride day", "Ola Cabs"), "a multi-word brand named by its distinctive start");
  assert.ok(named("coffee time ☕ #bluetokai", "Blue Tokai"));
  assert.ok(named("thanks @blue.tokai", "Blue Tokai Coffee Roasters"));
  assert.ok(named("my #avokartohaul is here", "Avokarto"));
  assert.ok(named("@avokarto_official 💚", "Avokarto Pvt Ltd"));
  assert.ok(named("Café vibes with Zéstly", "Zestly"));
  // Not named: inside another word, a generic word, or one common word of a longer name.
  assert.ok(!named("hot chocolate season", "Ola"));
  assert.ok(!named("blue sky morning", "Blue Tokai"));
  assert.ok(!named("our new app is live", "App"));
  assert.ok(!named("best video ever", "Best Video Media"));
  assert.ok(!named("", "Ola"));
});

test("attribution across a creator's gigs behaves sensibly in everyday cases", () => {
  const day = (d: number) => `2026-12-${String(d).padStart(2, "0")}T06:00:00Z`;
  const ola = link("ola", { linkedAt: day(1), company: "Ola", gigTitle: "Record a commute reel" });
  const tokai = link("tokai", { linkedAt: day(4), company: "Blue Tokai", gigTitle: "Morning coffee reel" });
  const zest = link("zest", { linkedAt: day(8), company: "Zestly", gigTitle: "Healthy snack reaction" });
  const all = [ola, tokai, zest];
  const home = (caption: string, posted: number) => chooseReelHome(all, { caption, postedAt: day(posted).replace("06:00", "12:00") })?.id;
  // The brand in the caption decides, as long as that gig was linked when the reel went live.
  assert.equal(home("Office run with #Ola", 10), "ola");
  assert.equal(home("pour-over with @blue.tokai", 10), "tokai");
  assert.equal(home("Zestly snack test", 3), "ola", "Zestly wasn't linked yet on the 3rd");
  // No brand: the campaign current when it was posted.
  assert.equal(home("weekend vlog", 2), "ola");
  assert.equal(home("weekend vlog", 5), "tokai");
  assert.equal(home("weekend vlog", 12), "zest");
  // A word inside another word never steals a reel.
  assert.equal(home("hot chocolate season", 12), "zest");
  // Two brands named equally: the more recently linked gig.
  assert.equal(home("#ola and #bluetokai morning", 12), "tokai");
  // A gig that's paused or unlinked never receives new reels.
  assert.equal(chooseReelHome([ola, { ...zest, status: "paused" }], { caption: "Zestly", postedAt: day(12) })?.id, "ola");
  // Same input, same answer from every link, whatever order they come in.
  for (const order of [[zest, tokai, ola], [tokai, ola, zest]]) assert.equal(chooseReelHome(order, { caption: "weekend vlog", postedAt: day(5) })?.id, "tokai");
});
