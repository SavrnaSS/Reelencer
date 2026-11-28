import { NextResponse, type NextRequest } from "next/server";
import { handleProviderNotification, notificationAuthorized } from "@/lib/api/campaignPayments";

export const runtime = "nodejs";

// Payoneer Checkout status notifications (callback.notificationUrl, set per checkout to
// https://<site>/api/webhooks/payoneer?token=<PAYONEER_NOTIFICATION_SECRET>). Notifications aren't signed, so the body
// is only used to find *which* payment changed; its status is always re-fetched from Payoneer with our credentials.
// JSON and form-encoded bodies are both accepted. Unknown payments are acknowledged so the provider stops retrying.

const MAX_BYTES = 64 * 1024;
const headers = { "Cache-Control": "no-store" };

function pick(source: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const value = key.split(".").reduce<unknown>((obj, part) => (obj && typeof obj === "object" ? (obj as Record<string, unknown>)[part] : undefined), source);
    if (typeof value === "string" && value) return value;
  }
  return null;
}

export async function POST(req: NextRequest) {
  if (!notificationAuthorized(req.nextUrl.searchParams.get("token"))) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401, headers });
  }
  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) return NextResponse.json({ ok: false, error: "Too large." }, { status: 413, headers });
  const text = (await req.text()).slice(0, MAX_BYTES);
  let fields: Record<string, unknown> = {};
  try {
    fields = (req.headers.get("content-type") ?? "").includes("json")
      ? (JSON.parse(text || "{}") as Record<string, unknown>)
      : Object.fromEntries(new URLSearchParams(text));
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid body." }, { status: 400, headers });
  }
  // Query parameters too: some notification setups append the ids to the URL.
  for (const [key, value] of req.nextUrl.searchParams) if (key !== "token" && !(key in fields)) fields[key] = value;

  try {
    const result = await handleProviderNotification(req, {
      sessionId: pick(fields, "longId", "listId", "identification.longId"),
      transactionId: pick(fields, "transactionId", "identification.transactionId"),
    });
    return NextResponse.json({ ok: true, ...result }, { headers });
  } catch (error) {
    // A non-2xx makes the provider retry later, which is what we want while our side is temporarily unavailable.
    console.error(JSON.stringify({ event: "payoneer_notification_failed", type: error instanceof Error ? error.name : "UnknownError" }));
    return NextResponse.json({ ok: false, error: "Temporarily unavailable." }, { status: 503, headers });
  }
}
