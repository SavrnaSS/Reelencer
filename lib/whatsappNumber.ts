// The WhatsApp number a creator gives when applying, so the hiring team can guide them on their reels.
// Typed however people type numbers ("98765 43210", "+91-98765-43210", "09876543210", "919876543210") and stored
// in one form: E.164 ("+919876543210"). Pure module: the apply form, the API and the admin console share it.

export type DialCode = { code: string; country: string; flag: string; /** National number length(s) and first digits. */ pattern: RegExp; example: string };

/** The countries creators apply from most; anything else can be typed with its own + code. */
export const DIAL_CODES: DialCode[] = [
  { code: "91", country: "India", flag: "🇮🇳", pattern: /^[6-9]\d{9}$/, example: "98765 43210" },
  { code: "1", country: "US / Canada", flag: "🇺🇸", pattern: /^[2-9]\d{9}$/, example: "415 555 0132" },
  { code: "44", country: "UK", flag: "🇬🇧", pattern: /^7\d{9}$/, example: "7400 123456" },
  { code: "971", country: "UAE", flag: "🇦🇪", pattern: /^5\d{8}$/, example: "50 123 4567" },
  { code: "880", country: "Bangladesh", flag: "🇧🇩", pattern: /^1\d{9}$/, example: "1812 345678" },
  { code: "977", country: "Nepal", flag: "🇳🇵", pattern: /^9\d{9}$/, example: "984 1234567" },
  { code: "94", country: "Sri Lanka", flag: "🇱🇰", pattern: /^7\d{8}$/, example: "71 234 5678" },
  { code: "92", country: "Pakistan", flag: "🇵🇰", pattern: /^3\d{9}$/, example: "301 2345678" },
  { code: "61", country: "Australia", flag: "🇦🇺", pattern: /^4\d{8}$/, example: "412 345 678" },
  { code: "65", country: "Singapore", flag: "🇸🇬", pattern: /^[89]\d{7}$/, example: "8123 4567" },
  { code: "60", country: "Malaysia", flag: "🇲🇾", pattern: /^1\d{8,9}$/, example: "12 345 6789" },
  { code: "966", country: "Saudi Arabia", flag: "🇸🇦", pattern: /^5\d{8}$/, example: "51 234 5678" },
];
export const DEFAULT_DIAL_CODE = "91";

const byLongestCode = [...DIAL_CODES].sort((a, b) => b.code.length - a.code.length);
const findDial = (code: string) => DIAL_CODES.find((d) => d.code === code);

export type ParsedNumber = { ok: true; e164: string; dial: string; national: string } | { ok: false; error: string };

/**
 * Reads what the creator typed with the selected country code. A leading + (or 00) means the number carries its
 * own code, which wins over the selection. Known countries are checked against their mobile format; any other
 * code accepts 6 to 14 digits (E.164 allows 15 in all).
 */
export function parseWhatsappNumber(input: string, selectedDial: string = DEFAULT_DIAL_CODE): ParsedNumber {
  const raw = String(input ?? "").trim();
  if (!raw) return { ok: false, error: "Enter your WhatsApp number." };
  if (/[a-z]/i.test(raw)) return { ok: false, error: "Use digits only, like 98765 43210." };
  const international = /^(?:\+|00)/.test(raw);
  let digits = raw.replace(/^00/, "").replace(/\D/g, "");
  let dial = String(selectedDial || DEFAULT_DIAL_CODE).replace(/\D/g, "") || DEFAULT_DIAL_CODE;

  if (international) {
    const known = byLongestCode.find((d) => digits.startsWith(d.code));
    if (known) { dial = known.code; digits = digits.slice(known.code.length); }
    else {
      if (digits.length < 8 || digits.length > 15) return { ok: false, error: "That number looks too short or too long." };
      return { ok: true, e164: `+${digits}`, dial: "", national: digits };
    }
  } else {
    // Pasted with the selected code but no +, or with the domestic trunk 0.
    const country = findDial(dial);
    if (country && digits.startsWith(dial) && !country.pattern.test(digits) && country.pattern.test(digits.slice(dial.length))) digits = digits.slice(dial.length);
    if (digits.startsWith("0") && country && !country.pattern.test(digits)) digits = digits.replace(/^0+/, "");
  }

  const country = findDial(dial);
  if (country) {
    if (!country.pattern.test(digits)) {
      return { ok: false, error: digits.length < country.example.replace(/\D/g, "").length ? "That number looks too short." : digits.length > country.example.replace(/\D/g, "").length ? "That number looks too long." : `Enter a ${country.country} mobile number, like ${country.example}.` };
    }
  } else if (digits.length < 6 || digits.length + dial.length > 15) {
    return { ok: false, error: "That number looks too short or too long." };
  }
  return { ok: true, e164: `+${dial}${digits}`, dial, national: digits };
}

/** A stored number, if it is one: "+919876543210". Anything else is dropped. */
export function storedWhatsappNumber(value: unknown): string | undefined {
  const text = String(value ?? "").trim();
  return /^\+[1-9]\d{7,14}$/.test(text) ? text : undefined;
}

/** "+919876543210" → "+91 98765 43210" for people to read. */
export function formatWhatsappNumber(e164: string) {
  const known = byLongestCode.find((d) => e164.startsWith(`+${d.code}`));
  if (!known) return e164;
  const national = e164.slice(known.code.length + 1);
  const grouped = known.code === "91" ? national.replace(/^(\d{5})(\d{5})$/, "$1 $2")
    : known.code === "1" ? national.replace(/^(\d{3})(\d{3})(\d{4})$/, "$1 $2 $3")
    : national.replace(/^(\d{3,4})(\d+)$/, "$1 $2");
  return `+${known.code} ${grouped}`;
}

/** Opens a chat with the number in WhatsApp (wa.me takes the digits only). */
export const whatsappChatUrl = (e164: string, text?: string) =>
  `https://wa.me/${e164.replace(/\D/g, "")}${text ? `?text=${encodeURIComponent(text)}` : ""}`;

/** Splits a stored number back into the form's two fields. */
export function splitWhatsappNumber(e164: string | undefined): { dial: string; national: string } {
  if (!e164) return { dial: DEFAULT_DIAL_CODE, national: "" };
  const known = byLongestCode.find((d) => e164.startsWith(`+${d.code}`));
  return known ? { dial: known.code, national: e164.slice(known.code.length + 1) } : { dial: DEFAULT_DIAL_CODE, national: e164 };
}
