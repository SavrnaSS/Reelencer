import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { encodeClientGuide, guidePartWith, guideStats, guideTabLabel, instagramSearchUrl, localDayKey, parseClientGuide, parseClientGuideText, personalizeMessage, CLIENT_GUIDE_MAX } from "../../lib/clientGuide";

const pasted = readFileSync("tests/backend/fixtures/avokartoClientGuide.txt", "utf8");

test("a guide pasted from WhatsApp becomes parts, copyable keywords, a copyable DM and a website link", () => {
  const guide = parseClientGuide(pasted)!;
  assert.deepEqual(guide.parts.map((p) => p.title), ["Client Acquisition Process", "Communication Guidelines"]);
  assert.deepEqual(guide.parts.map((p) => guideTabLabel(p.title)), ["Client Acquisition", "Communication"]);

  const [find, talk] = guide.parts;
  const finding = find.sections.find((s) => s.heading === "Finding Potential Clients")!;
  const keywords = finding.blocks.find((b) => b.kind === "keywords");
  assert.deepEqual(keywords?.kind === "keywords" && keywords.items.slice(0, 2), ["AI dropshipping store", "AI dropshipping"]);
  assert.equal(keywords?.kind === "keywords" && keywords.items.length, 7);
  const daily = find.sections.find((s) => s.heading === "Daily Responsibilities")!;
  assert.equal(daily.blocks[0].kind, "checklist", "a daily list becomes a checklist, never keywords");

  const dm = talk.sections.find((s) => s.heading === "Reference DM")!.blocks[0];
  assert.equal(dm.kind, "message");
  assert.match(dm.kind === "message" ? dm.text : "", /^Hey! We're from Avokarto\.com.*exploring it\?$/);
  const link = talk.sections.flatMap((s) => s.blocks).find((b) => b.kind === "link");
  assert.deepEqual(link, { kind: "link", label: "Official Website", url: "https://avokarto.com" });
  assert.ok(!JSON.stringify(guide).includes("**"), "markdown markers never reach the page");
});

test("the guide round-trips through its requirement line and is size-checked", () => {
  const line = encodeClientGuide(pasted)!;
  assert.ok(line.startsWith("Meta::client_guide="));
  assert.equal(parseClientGuideText(["Brief::x", line]), pasted.trim());
  assert.equal(encodeClientGuide("   "), null);
  assert.throws(() => encodeClientGuide("x".repeat(CLIENT_GUIDE_MAX + 1)), /under/);
  assert.equal(parseClientGuideText(["Meta::client_guide=%E0%A4%A"]), "", "a broken line is ignored");
  assert.equal(parseClientGuide(""), null);
});

test("unsafe links stay text and plain notes still render", () => {
  const guide = parseClientGuide("Website: javascript:alert(1)\n[click](http://insecure.test)\nJust message them politely.")!;
  const blocks = guide.parts[0].sections[0].blocks;
  assert.equal(blocks.some((b) => b.kind === "link"), false);
  assert.equal(guide.parts[0].title, "Client guide");
  assert.equal(blocks[0].kind, "text");
});

test("stats, Instagram search links, greetings and day keys", () => {
  assert.deepEqual(guideStats(parseClientGuide(pasted)), { parts: 2, keywords: 7, messages: 1, links: 1, checklist: 5 });
  assert.deepEqual(guideStats(null), { parts: 0, keywords: 0, messages: 0, links: 0, checklist: 0 });
  assert.equal(instagramSearchUrl(" AI Shopify store "), "https://www.instagram.com/explore/search/keyword/?q=AI%20Shopify%20store");
  assert.equal(personalizeMessage("Hey! We're from Avokarto.com.", "Riya"), "Hey Riya! We're from Avokarto.com.");
  assert.equal(personalizeMessage("Hi, quick question", " Arjun <script> "), "Hi Arjun script! quick question");
  assert.equal(personalizeMessage("We're from Avokarto.com.", "Riya"), "Hi Riya, we're from Avokarto.com.");
  assert.equal(personalizeMessage("Hey! x", "   "), "Hey! x");
  assert.equal(localDayKey(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

test("the card's steps find the tab holding the keywords and the message", () => {
  const guide = parseClientGuide(pasted);
  assert.equal(guidePartWith(guide, "keywords"), 0);
  assert.equal(guidePartWith(guide, "message"), 1);
  assert.equal(guidePartWith(guide, "checklist"), 0);
  assert.equal(guidePartWith(null, "message"), -1);
});
