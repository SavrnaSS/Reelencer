import "server-only";
import { ApiError } from "@/lib/api/errors";

/*
 * Payoneer Checkout (hosted payment page), server side.
 *
 * - Create a payment session: POST {host}/api/lists with integration "HOSTED"; the customer is sent to redirect.url.
 * - Status: GET {host}/api/lists/{longId}; status.code "charged" means the payment succeeded.
 * - Auth: HTTP Basic with the merchant code as the username and the payment token as the password.
 * - Notifications are not signed, so they only tell us *which* session to re-check; the status always comes from a
 *   fresh GET with our own credentials.
 *
 * Environment:
 *   PAYONEER_MERCHANT_CODE, PAYONEER_PAYMENT_TOKEN, PAYONEER_DIVISION   (required to take payments)
 *   PAYONEER_ENV                 sandbox (default) | live
 *   PAYONEER_CURRENCY            ISO code charged by Payoneer (default INR)
 *   PAYONEER_INR_PER_UNIT        required when the currency isn't INR, e.g. 84 for USD (amounts are converted up)
 *   PAYONEER_NOTIFICATION_SECRET random string; added to the notification URL and checked on every notification
 */

export type ProviderStatus = "pending" | "succeeded" | "failed" | "cancelled" | "expired";

export type PayoneerConfig = {
  merchantCode: string; paymentToken: string; division: string; host: string; live: boolean;
  currency: string; inrPerUnit: number; notificationSecret: string;
};

const read = (name: string) => String(process.env[name] ?? "").trim();

/** The configuration, or null when Payoneer isn't set up. Throws when it's set up inconsistently. */
export function payoneerConfig(): PayoneerConfig | null {
  const merchantCode = read("PAYONEER_MERCHANT_CODE");
  const paymentToken = read("PAYONEER_PAYMENT_TOKEN");
  const division = read("PAYONEER_DIVISION");
  if (!merchantCode && !paymentToken && !division) return null;
  if (!merchantCode || !paymentToken || !division) {
    throw new ApiError(503, "Payments are partly configured. Set PAYONEER_MERCHANT_CODE, PAYONEER_PAYMENT_TOKEN and PAYONEER_DIVISION.", "payments_misconfigured");
  }
  const live = read("PAYONEER_ENV").toLowerCase() === "live";
  const currency = (read("PAYONEER_CURRENCY") || "INR").toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new ApiError(503, "PAYONEER_CURRENCY must be a 3-letter currency code.", "payments_misconfigured");
  const inrPerUnit = currency === "INR" ? 1 : Number(read("PAYONEER_INR_PER_UNIT"));
  if (!Number.isFinite(inrPerUnit) || inrPerUnit <= 0) {
    throw new ApiError(503, `Set PAYONEER_INR_PER_UNIT (rupees per 1 ${currency}) to charge in ${currency}.`, "payments_misconfigured");
  }
  const notificationSecret = read("PAYONEER_NOTIFICATION_SECRET");
  if (live && notificationSecret.length < 24) {
    throw new ApiError(503, "Set PAYONEER_NOTIFICATION_SECRET (24+ random characters) before taking live payments.", "payments_misconfigured");
  }
  return {
    merchantCode, paymentToken, division, live, currency, inrPerUnit, notificationSecret,
    host: live ? "https://api.live.oscato.com" : "https://api.sandbox.oscato.com",
  };
}

/** The amount charged in the provider currency: converted from rupees and always rounded up to the cent. */
export function providerAmount(amountINR: number, config: Pick<PayoneerConfig, "currency" | "inrPerUnit">) {
  if (config.currency === "INR") return Math.round(amountINR * 100) / 100;
  return Math.ceil((amountINR / config.inrPerUnit) * 100) / 100;
}

/**
 * Payoneer's session/charge status → ours. "charged" is the only success. Fraud holds and anything waiting on the
 * customer or network stay pending; terminal declines are failed.
 */
export function mapPayoneerStatus(code: string, reason = ""): ProviderStatus {
  const c = code.toLowerCase();
  const r = reason.toLowerCase();
  if (c === "charged" || c === "paid_out") return r.includes("fraud") ? "pending" : "succeeded";
  if (c === "expired") return "expired";
  if (c === "aborted" || c === "canceled" || c === "cancelled") return "cancelled";
  if (c === "failed" || c === "declined" || c === "rejected" || c === "charged_back") return "failed";
  return "pending";
}

function authHeader(config: PayoneerConfig) {
  return `Basic ${Buffer.from(`${config.merchantCode}:${config.paymentToken}`).toString("base64")}`;
}

async function call(config: PayoneerConfig, path: string, init: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(`${config.host}/api${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: authHeader(config),
        Accept: "application/vnd.optile.payment.enterprise-v1-extensible+json",
        "Content-Type": "application/vnd.optile.payment.enterprise-v1-extensible+json",
        ...(init.headers ?? {}),
      },
      cache: "no-store",
    });
    const body = await response.json().catch(() => null) as Record<string, unknown> | null;
    if (!response.ok) {
      // Never surface provider internals; log a compact reason for operators.
      console.error(JSON.stringify({ event: "payoneer_error", path: path.replace(/\/lists\/[^/]+/, "/lists/:id"), status: response.status, resultCode: body?.resultCode ?? null }));
      if (response.status === 401) throw new ApiError(503, "The payment provider rejected our credentials. The team has been notified.", "payments_unavailable");
      if (response.status === 422) throw new ApiError(400, "The payment provider couldn't accept these billing details or this currency. Check your billing address and try again.", "payment_rejected");
      throw new ApiError(503, "The payment provider is unavailable. Please try again in a minute.", "payments_unavailable");
    }
    return body ?? {};
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, "The payment provider is unavailable. Please try again in a minute.", "payments_unavailable");
  } finally {
    clearTimeout(timer);
  }
}

export type Billing = { legalName: string; email: string; street: string; city: string; zip: string; state?: string; country: string; gstin?: string };
export type Redirect = { url: string; method: "GET" | "POST"; parameters: Array<{ name: string; value: string }> };

function readRedirect(body: Record<string, unknown>): Redirect {
  const redirect = (body.redirect ?? {}) as Record<string, unknown>;
  const url = typeof redirect.url === "string" ? redirect.url : typeof (body.links as Record<string, unknown> | undefined)?.redirect === "string" ? String((body.links as Record<string, unknown>).redirect) : "";
  if (!/^https:\/\//i.test(url)) throw new ApiError(503, "The payment provider didn't return a payment page. Please try again.", "payments_unavailable");
  const parameters = Array.isArray(redirect.parameters)
    ? (redirect.parameters as Array<Record<string, unknown>>).filter((p) => typeof p.name === "string").map((p) => ({ name: String(p.name), value: String(p.value ?? "") }))
    : [];
  return { url, method: String(redirect.method ?? "GET").toUpperCase() === "POST" ? "POST" : "GET", parameters };
}

/** Starts a hosted checkout. Returns the provider session id and where to send the customer. */
export async function createPaymentSession(config: PayoneerConfig, input: {
  transactionId: string; amount: number; reference: string; productName: string; customerNumber: string;
  billing: Billing; returnUrl: string; cancelUrl: string; notificationUrl: string | null;
}) {
  const [firstName, ...rest] = input.billing.legalName.trim().split(/\s+/);
  const address = {
    street: input.billing.street, city: input.billing.city, zip: input.billing.zip, country: input.billing.country,
    ...(input.billing.state ? { state: input.billing.state } : {}),
    name: { firstName: firstName || input.billing.legalName, lastName: rest.join(" ") || firstName || input.billing.legalName },
  };
  const body = {
    transactionId: input.transactionId,
    integration: "HOSTED",
    operationType: "CHARGE",
    division: config.division,
    country: input.billing.country,
    channel: "WEB_ORDER",
    customer: { number: input.customerNumber, email: input.billing.email, addresses: { billing: address } },
    payment: { amount: input.amount, currency: config.currency, reference: input.reference.slice(0, 120) },
    products: [{ name: input.productName.slice(0, 120), amount: input.amount, quantity: 1, type: "SERVICE", currency: config.currency }],
    style: { language: "en_US", hostedVersion: "v5" },
    callback: {
      returnUrl: input.returnUrl,
      cancelUrl: input.cancelUrl,
      ...(input.notificationUrl ? { notificationUrl: input.notificationUrl } : {}),
    },
  };
  const response = await call(config, "/lists", { method: "POST", body: JSON.stringify(body) });
  const identification = (response.identification ?? {}) as Record<string, unknown>;
  const longId = typeof identification.longId === "string" ? identification.longId : "";
  if (!longId) throw new ApiError(503, "The payment provider didn't return a session. Please try again.", "payments_unavailable");
  return { sessionId: longId, redirect: readRedirect(response) };
}

/** The confirmed state of a session, fetched with our credentials. */
export async function getPaymentSession(config: PayoneerConfig, sessionId: string) {
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(sessionId)) throw new ApiError(400, "Invalid payment session.", "invalid_input");
  const response = await call(config, `/lists/${encodeURIComponent(sessionId)}`, { method: "GET" });
  const status = (response.status ?? {}) as Record<string, unknown>;
  const code = String(status.code ?? "");
  const reason = String(status.reason ?? "");
  return { code, reason, status: mapPayoneerStatus(code, reason) };
}
