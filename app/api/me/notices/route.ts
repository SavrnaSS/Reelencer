import { NextResponse, type NextRequest } from "next/server";
import { withApi } from "@/lib/api/route";
import { authenticate } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { clampDismissedAt, isNoticeId, restoreNotice, sanitizeNoticeSnoozes, snoozeNotice } from "@/lib/noticeSnooze";

const METADATA_KEY = "workspaceNoticeSnoozes";

function respond(notices: unknown) {
  // `now` lets the client correct for a skewed device clock.
  return NextResponse.json({ ok: true, notices: sanitizeNoticeSnoozes(notices), now: new Date().toISOString() });
}

async function handleGET(req: NextRequest) {
  const actor = await authenticate(req);
  return respond(actor.user.user_metadata?.[METADATA_KEY]);
}

async function handlePOST(req: NextRequest) {
  const actor = await authenticate(req);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (!isNoticeId(body.notice)) throw new ApiError(400, "Unknown notice.", "invalid_notice");
  if (body.action !== "dismiss" && body.action !== "restore") throw new ApiError(400, "Action must be dismiss or restore.", "invalid_action");

  // Read the freshest metadata so other workspace settings saved meanwhile are kept.
  const admin = supabaseAdmin();
  const { data: fresh, error: readError } = await admin.auth.admin.getUserById(actor.user.id);
  if (readError || !fresh.user) throw new ApiError(503, "Could not load your preferences.");
  const metadata = fresh.user.user_metadata ?? {};
  const current = sanitizeNoticeSnoozes(metadata[METADATA_KEY]);
  const now = Date.now();
  const at = clampDismissedAt(body.notice, body.at, now);
  const saved = current[body.notice];
  // A newer close from another device wins over this (possibly delayed) request.
  if (saved && Date.parse(saved.dismissedAt) > at) return respond(current);
  const next = body.action === "dismiss" ? snoozeNotice(current, body.notice, at) : restoreNotice(current, body.notice);

  const { error } = await admin.auth.admin.updateUserById(actor.user.id, { user_metadata: { ...metadata, [METADATA_KEY]: next } });
  if (error) throw new ApiError(503, "Could not save your preference.");
  return respond(next);
}

export const GET = withApi({ auth: "user" }, handleGET);
export const POST = withApi({ auth: "user", maxBytes: 1024, rateLimit: 30 }, handlePOST);
