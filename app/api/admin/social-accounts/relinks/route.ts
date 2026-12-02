import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticate } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { NO_STORE_HEADERS } from "@/lib/api/gigApplications";
import { withApi } from "@/lib/api/route";
import { approveRelinkedAccount, checkAccountOwnership, reconcileRemovedAccounts, requestAccountChanges } from "@/lib/api/accountSetup";
import { endRelinkApproval, listRelinkQueue, rejectRelinkedAccount, remindRelink } from "@/lib/api/accountRelink";
import { RELINK_REJECT_REASONS } from "@/lib/relinkRejection";

// Admin queue of replacement accounts: approved creators whose gig account was permanently removed.
// GET lists them; POST approves the new account, asks for a change, re-reads its bio, or reminds the creator.

export const GET = withApi({ auth: "admin" }, async (req) => {
  const actor = await authenticate(req);
  // Removals made before applications recorded them (or whose recording failed) join the queue here.
  await reconcileRemovedAccounts(actor.user.id).catch(() => 0);
  return NextResponse.json(await listRelinkQueue(), { headers: NO_STORE_HEADERS });
});

const actions = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), applicationId: z.uuid() }),
  z.object({ action: z.literal("changes"), applicationId: z.uuid(), note: z.string().trim().min(5, "Tell the creator what to change.").max(1000) }),
  z.object({ action: z.literal("recheck"), applicationId: z.uuid() }),
  z.object({ action: z.literal("remind"), applicationId: z.uuid() }),
  z.object({
    action: z.literal("reject"),
    applicationId: z.uuid(),
    /** account: turn this account down, the creator links another. gig: end their approval for the gig. */
    mode: z.enum(["account", "gig"]),
    reason: z.enum(RELINK_REJECT_REASONS.map((r) => r.id) as [string, ...string[]]),
    note: z.string().trim().max(1000).optional(),
  }).refine((v) => v.reason !== "other" || (v.note?.length ?? 0) >= 5, { message: "Write a short note for the creator.", path: ["note"] }),
]);

export const POST = withApi({ auth: "admin", rateLimit: 120 }, async (req) => {
  const actor = await authenticate(req);
  const parsed = actions.safeParse(await req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? "Invalid request.", "invalid_input");
  const body = parsed.data;
  const me = { userId: actor.user.id };
  const result =
    body.action === "approve" ? await approveRelinkedAccount(me, body.applicationId)
    : body.action === "changes" ? await requestAccountChanges(me, body.applicationId, body.note)
    : body.action === "recheck" ? await checkAccountOwnership({ ...me, aliases: [], isAdmin: true }, body.applicationId)
    : body.action === "reject"
      ? body.mode === "gig"
        ? await endRelinkApproval(me, body.applicationId, { reason: body.reason, note: body.note })
        : await rejectRelinkedAccount(me, body.applicationId, { reason: body.reason, note: body.note })
    : await remindRelink(me, body.applicationId);
  return NextResponse.json(result, { headers: NO_STORE_HEADERS });
});
