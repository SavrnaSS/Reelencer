// Pure rules for per-gig automatic WhatsApp invites, shared by the admin UI, the API and the delivery job.

export const DEFAULT_INVITE_DELAY_SECONDS = 50;
export const MAX_INVITE_DELAY_SECONDS = 86_400;
export const MAX_INVITE_ATTEMPTS = 5;
/** Invites due within this window are sent by the submitting request itself, so they land on time. */
export const INLINE_DELIVERY_MAX_SECONDS = 50;

export const DELAY_PRESETS = [
  { seconds: 0, label: "Instantly" },
  { seconds: 50, label: "50 sec" },
  { seconds: 300, label: "5 min" },
  { seconds: 3600, label: "1 hour" },
] as const;

const HOSTS = new Set(["chat.whatsapp.com", "wa.me", "whatsapp.com", "www.whatsapp.com"]);

/** Returns a clean https WhatsApp group/chat link, or null when the value isn't one. */
export function normalizeWhatsAppLink(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (!raw || raw.length > 500) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (!HOSTS.has(host) || url.username || url.password || url.port) return null;
  const path = url.pathname.replace(/\/+$/, "");
  if (host === "chat.whatsapp.com" && !/^\/[A-Za-z0-9]{10,64}$/.test(path)) return null;
  if (host === "wa.me" && !/^\/[A-Za-z0-9+]{1,64}$/.test(path)) return null;
  if (host.endsWith("whatsapp.com") && host !== "chat.whatsapp.com" && !/^\/channel\/[A-Za-z0-9]{10,64}$/.test(path)) return null;
  url.protocol = "https:";
  url.hash = "";
  return `${url.origin}${path}${url.search}`;
}

export type AutoInviteInput = { whatsappLink: string; enabled: boolean; delaySeconds: number; note: string };

export class AutoInviteInputError extends Error {}

/** Normalises an untrusted admin request body. */
export function parseAutoInviteInput(raw: unknown): AutoInviteInput {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const whatsappLink = normalizeWhatsAppLink(body.whatsappLink);
  if (!whatsappLink) throw new AutoInviteInputError("Enter a WhatsApp group link like https://chat.whatsapp.com/…");
  const delay = body.delaySeconds === undefined || body.delaySeconds === null || body.delaySeconds === "" ? DEFAULT_INVITE_DELAY_SECONDS : Number(body.delaySeconds);
  if (!Number.isFinite(delay) || delay < 0 || delay > MAX_INVITE_DELAY_SECONDS) throw new AutoInviteInputError("Delay must be between 0 seconds and 24 hours.");
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (note.length > 1000) throw new AutoInviteInputError("Keep the note under 1,000 characters.");
  return { whatsappLink, enabled: body.enabled !== false, delaySeconds: Math.round(delay), note };
}

export type DeliveryApplication = { status: string; whatsappLink?: string | null };
export type DeliveryConfig = { enabled: boolean; whatsappLink: string } | null;
export type DeliveryDecision = { send: true; link: string } | { send: false; reason: "application_removed" | "application_closed" | "already_invited" | "auto_invite_off" };

/** What to do with a due invite, judged at send time (the application or the gig's setting may have changed). */
export function decideDelivery(app: DeliveryApplication | null, config: DeliveryConfig): DeliveryDecision {
  if (!app) return { send: false, reason: "application_removed" };
  if (app.status === "Rejected" || app.status === "Withdrawn") return { send: false, reason: "application_closed" };
  // A link the team already set by hand wins; never overwrite it or email twice.
  if (String(app.whatsappLink ?? "").trim()) return { send: false, reason: "already_invited" };
  const link = config?.enabled ? normalizeWhatsAppLink(config.whatsappLink) : null;
  if (!link) return { send: false, reason: "auto_invite_off" };
  return { send: true, link };
}

/** Back-off before retrying a failed send: 30s, 1m, 2m, 4m. */
export function retryDelayMs(attempts: number) {
  return 30_000 * 2 ** Math.max(0, Math.min(attempts - 1, 6));
}

export const SKIP_REASON_LABEL: Record<string, string> = {
  application_removed: "Application removed",
  application_closed: "Application closed before sending",
  already_invited: "Already had a group link",
  auto_invite_off: "Auto-invite was turned off",
};

export function formatDelay(seconds: number) {
  if (seconds <= 0) return "instantly";
  if (seconds < 60) return `${seconds} sec`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  const hours = seconds / 3600;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} hr`;
}
