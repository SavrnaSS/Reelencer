// The client guide on a Project gig paid per task: how approved creators find, approach and convert clients.
// The team pastes it into the gig form exactly as they share it on WhatsApp (📌 titles, **headings**, • bullets,
// [label](url) links). It travels with the gig as a `Meta::client_guide=` requirement line (URI-encoded,
// multi-line), and the creator's Your clients card turns it into tabs, copyable search keywords and a copyable
// reference message. Pure module: shared by the admin form, the creator card and tests.

const GUIDE_KEY = "meta::client_guide=";
export const CLIENT_GUIDE_MAX = 6000;
/** Requirement lines are capped at 12,000 characters by the gigs API; emoji-heavy text grows when encoded. */
const ENCODED_MAX = 12000;

export type GuideBlock =
  | { kind: "text"; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "keywords"; items: string[] }
  /** A list under a "Daily …" / "Checklist" heading: the creator ticks it off each day. */
  | { kind: "checklist"; items: string[] }
  | { kind: "message"; text: string }
  | { kind: "link"; label: string; url: string };
export type GuideSection = { heading?: string; blocks: GuideBlock[] };
export type GuidePart = { title: string; sections: GuideSection[] };
export type ClientGuide = { parts: GuidePart[] };

export function parseClientGuideText(requirements: unknown): string {
  if (!Array.isArray(requirements)) return "";
  const line = requirements.find((item) => String(item ?? "").toLowerCase().startsWith(GUIDE_KEY));
  if (!line) return "";
  try {
    return decodeURIComponent(String(line).slice(GUIDE_KEY.length)).trim();
  } catch {
    return "";
  }
}

/** Returns the requirement line, null when the guide is empty, or throws when it is too long to save. */
export function encodeClientGuide(text: string) {
  const clean = text.replace(/\r\n?/g, "\n").trim();
  if (!clean) return null;
  if (clean.length > CLIENT_GUIDE_MAX) throw new Error(`Keep the client guide under ${CLIENT_GUIDE_MAX.toLocaleString("en-IN")} characters.`);
  const line = `Meta::client_guide=${encodeURIComponent(clean)}`;
  if (line.length > ENCODED_MAX) throw new Error("The client guide is too long to save. Shorten it or use fewer emoji.");
  return line;
}

const SAFE_URL = /^https:\/\/[^\s<>"']+$/i;
export const isSafeGuideUrl = (url: string) => SAFE_URL.test(url) && url.length <= 500;

/** Removes markdown emphasis and link syntax, keeping the visible words. */
export function plainGuideText(value: string) {
  return value
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label: string, url: string) => (label.trim() === url.trim() ? url : `${label} (${url})`))
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/(^|\s)\*([^*\s][^*]*)\*(?=\s|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

// A leading emoji or pictograph ("📌", "🌐 ") is decoration, not part of a title.
const LEADING_SYMBOLS = /^(?:[\p{Extended_Pictographic}\p{Emoji_Presentation}️‍]+\s*)+/u;
const stripSymbols = (value: string) => value.replace(LEADING_SYMBOLS, "").trim();
const BULLET = /^\s*(?:[•●▪◦‣\-*–]|\d{1,2}[.)])\s+/;
const HEADING_HASH = /^#{1,4}\s+/;

/** "Avokarto | Client Acquisition Process" → "Client Acquisition Process". */
function partTitle(raw: string) {
  const text = plainGuideText(stripSymbols(raw.replace(HEADING_HASH, "")));
  const piped = text.split(/\s+[|·–—]\s+/);
  return (piped.length > 1 ? piped.slice(1).join(" · ") : text).replace(/:$/, "").trim();
}

function asHeading(line: string): string | null {
  const bare = stripSymbols(line);
  const bold = /^\*\*([^*]{2,80})\*\*:?$/.exec(bare);
  if (bold) return bold[1].replace(/:$/, "").trim();
  if (/^#{2,4}\s+/.test(bare)) return plainGuideText(bare.replace(/^#+\s+/, "")).replace(/:$/, "");
  return null;
}

/** A labelled link on its own line: "🌐 **Official Website:** [https://x.com](https://x.com)" or "Website: https://x.com". */
function asLink(line: string): { label: string; url: string } | null {
  const bare = stripSymbols(line);
  const md = /^(?:\*\*)?([^*[\]]{1,40}?):?(?:\*\*)?:?\s*\[([^\]]+)\]\((https:\/\/[^)\s]+)\)\s*$/.exec(bare);
  if (md && isSafeGuideUrl(md[3])) return { label: md[1].replace(/:$/, "").trim(), url: md[3] };
  const plain = /^(?:\*\*)?([^*:]{1,40}):(?:\*\*)?\s*(https:\/\/\S+)$/.exec(bare);
  if (plain && isSafeGuideUrl(plain[2])) return { label: plain[1].trim(), url: plain[2] };
  const lone = /^\[?(https:\/\/[^\]\s)]+)\]?(?:\(https:\/\/[^)\s]+\))?$/.exec(bare);
  if (lone && isSafeGuideUrl(lone[1])) return { label: "Website", url: lone[1] };
  return null;
}

const isMessageHeading = (heading?: string) => !!heading && /\b(dm|message|script|pitch|template)\b/i.test(heading);
const isChecklistHeading = (heading?: string) => !!heading && /\b(daily|every ?day|checklist|to-?do|routine)\b/i.test(heading);
const isKeywordContext = (text?: string) => !!text && /\b(keywords?|search(?:es)?|hashtags?)\b/i.test(text);

/**
 * Turns the pasted guide into parts (each 📌 or `# ` title starts one), sections (a **bold** or `## ` line) and
 * blocks. Paragraphs under a heading about a DM or message become a copyable message; a bullet list that follows
 * a mention of keywords or searching becomes tap-to-copy keywords. Never throws.
 */
export function parseClientGuide(text: string): ClientGuide | null {
  const source = String(text ?? "").replace(/\r\n?/g, "\n").slice(0, CLIENT_GUIDE_MAX);
  if (!source.trim()) return null;
  const parts: GuidePart[] = [];
  let part: GuidePart | null = null;
  let section: GuideSection | null = null;
  let paragraph: string[] = [];
  let list: string[] = [];

  const currentSection = () => {
    if (!part) { part = { title: "", sections: [] }; parts.push(part); }
    if (!section) { section = { blocks: [] }; part.sections.push(section); }
    return section;
  };
  const flushParagraph = () => {
    if (!paragraph.length) return;
    const textValue = plainGuideText(paragraph.join(" "));
    paragraph = [];
    if (!textValue) return;
    const target = currentSection();
    target.blocks.push(isMessageHeading(target.heading) ? { kind: "message", text: textValue } : { kind: "text", text: textValue });
  };
  const flushList = () => {
    if (!list.length) return;
    const items = list.map(plainGuideText).filter(Boolean);
    list = [];
    if (!items.length) return;
    const target = currentSection();
    const previous = target.blocks[target.blocks.length - 1];
    const keywords = isKeywordContext(previous?.kind === "text" ? previous.text : undefined) || isKeywordContext(target.heading);
    if (keywords && items.every((item) => item.length <= 48 && !/[.!?]$/.test(item))) target.blocks.push({ kind: "keywords", items });
    else target.blocks.push(isChecklistHeading(target.heading) ? { kind: "checklist", items } : { kind: "list", items });
  };
  const flush = () => { flushParagraph(); flushList(); };

  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (!line) { flush(); continue; }
    if (/^📌/u.test(line) || /^#\s+/.test(line)) {
      flush();
      part = { title: partTitle(line.replace(/^📌\s*/u, "")), sections: [] };
      parts.push(part);
      section = null;
      continue;
    }
    const heading = asHeading(line);
    if (heading) {
      flush();
      if (!part) { part = { title: "", sections: [] }; parts.push(part); }
      section = { heading, blocks: [] };
      part.sections.push(section);
      continue;
    }
    const link = asLink(line);
    if (link) { flush(); currentSection().blocks.push({ kind: "link", ...link }); continue; }
    if (/^>\s?/.test(line)) {
      flush();
      const message = plainGuideText(line.replace(/^>\s?/, ""));
      if (message) currentSection().blocks.push({ kind: "message", text: message });
      continue;
    }
    if (BULLET.test(line)) { flushParagraph(); list.push(line.replace(BULLET, "")); continue; }
    flushList();
    paragraph.push(line);
  }
  flush();

  const cleaned = parts
    .map((p) => ({ ...p, sections: p.sections.filter((s) => s.blocks.length || s.heading) }))
    .filter((p) => p.sections.some((s) => s.blocks.length));
  cleaned.forEach((p, index) => { if (!p.title) p.title = cleaned.length > 1 ? `Part ${index + 1}` : "Client guide"; });
  return cleaned.length ? { parts: cleaned } : null;
}

/** A short tab label: "Client Acquisition Process" → "Client Acquisition", "Communication Guidelines" → "Communication". */
export function guideTabLabel(title: string) {
  const words = title.split(/\s+/).filter(Boolean);
  const trimmed = words.length > 1 && /^(process|guidelines?|guide|rules|steps)$/i.test(words[words.length - 1]) ? words.slice(0, -1) : words;
  return trimmed.join(" ") || title;
}

export type GuideStats = { parts: number; keywords: number; messages: number; links: number; checklist: number };

/** What a guide gives creators, for the admin form's live summary and the creator's folded row. */
export function guideStats(guide: ClientGuide | null): GuideStats {
  const stats: GuideStats = { parts: guide?.parts.length ?? 0, keywords: 0, messages: 0, links: 0, checklist: 0 };
  for (const block of guide?.parts.flatMap((p) => p.sections.flatMap((s) => s.blocks)) ?? []) {
    if (block.kind === "keywords") stats.keywords += block.items.length;
    else if (block.kind === "message") stats.messages += 1;
    else if (block.kind === "link") stats.links += 1;
    else if (block.kind === "checklist") stats.checklist += block.items.length;
  }
  return stats;
}

/** Instagram's own keyword search, opened in the app on phones. */
export const instagramSearchUrl = (keyword: string) => `https://www.instagram.com/explore/search/keyword/?q=${encodeURIComponent(keyword.trim())}`;

/**
 * Puts the client's name into the message's greeting: "Hey! We're…" → "Hey Riya! We're…". Without a greeting the
 * message starts "Hi Riya, …". Names are trimmed to a first name's worth of plain text.
 */
export function personalizeMessage(message: string, name: string) {
  const clean = name.replace(/[^\p{L}\p{M}\p{N} .'-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40);
  if (!clean) return message;
  const greeting = /^(hey|hi|hello|hii+|namaste)\b\s*[!,.]?\s*/i.exec(message);
  if (greeting) return `${greeting[1]} ${clean}! ${message.slice(greeting[0].length)}`.trim();
  return `Hi ${clean}, ${message.charAt(0).toLowerCase()}${message.slice(1)}`;
}

/** Local day key ("2026-12-04"), so a daily checklist starts fresh each morning. */
export const localDayKey = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

/** The first part (tab) holding a block of this kind, or -1: lets the card's steps open the right tab. */
export const guidePartWith = (guide: ClientGuide | null, kind: GuideBlock["kind"]) =>
  guide ? guide.parts.findIndex((p) => p.sections.some((s) => s.blocks.some((b) => b.kind === kind))) : -1;
