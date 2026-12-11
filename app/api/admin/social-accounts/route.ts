import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticate } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { NO_STORE_HEADERS } from "@/lib/api/gigApplications";
import { withApi } from "@/lib/api/route";
import { deleteSnapshot, moveSocialPost, removePost, restorePost, resumePostViews, recordSnapshot, recoveredAccountView, reviewPost, setAccountStatus, setPostCpm, setPostPayoutBasis, syncAccountNow, upsertPost } from "@/lib/api/socialAccounts";
import { reportMissingAccountProfile, restoreAccountProfile } from "@/lib/api/accountProfileRecovery";
import { checkAdminRename, renameLinkedAccountByAdmin, restoreSavedAccountProfile } from "@/lib/api/socialIdentity";
import { resolveSyncConfig } from "@/lib/api/integrations";
import { CPM_REASON_IDS } from "@/lib/cpmAdjustments";
import { REMOVAL_REASONS, listRemovedAccounts, removalPreview, removeLinkedAccount, unblockRemovedAccount } from "@/lib/api/linkedAccountRemoval";

// Admin writes for linked accounts: insight check-ins, per-reel results, pause/unlink.

const count = z.number().int().min(0).max(2_000_000_000).optional();
const actions = z.discriminatedUnion("action", [
  z.object({ action: z.literal("rename_check"), accountId: z.uuid(), handle: z.string().trim().max(200) }),
  z.object({ action: z.literal("rename_account"), accountId: z.uuid(), handle: z.string().trim().min(1).max(200), sameAccountConfirmed: z.literal(true) }),
  z.object({ action: z.literal("report_missing_profile"), accountId: z.uuid(), notFoundConfirmed: z.literal(true) }),
  z.object({ action: z.literal("restore_profile"), accountId: z.uuid(), ownershipConfirmed: z.literal(true), handle: z.string().min(1).max(120), submittedAt: z.string().min(1).max(40) }),
  z.object({ action: z.literal("restore_saved_profile"), accountId: z.uuid(), sameAccountConfirmed: z.literal(true), handle: z.string().min(1).max(120), removedAt: z.string().min(1).max(40).nullable() }),
  z.object({
    action: z.literal("snapshot"),
    accountId: z.uuid(),
    capturedAt: z.string().max(40).optional(),
    periodDays: z.number().int().min(1).max(90).default(7),
    followers: count,
    following: count,
    posts: count,
    reach: count,
    impressions: count,
    profileViews: count,
    engagements: count,
    linkClicks: count,
    note: z.string().max(500).optional(),
  }),
  z.object({
    action: z.literal("post"),
    accountId: z.uuid(),
    url: z.string().trim().min(8).max(500).regex(/^https:\/\//i, "Use an https:// link."),
    caption: z.string().max(300).optional(),
    postedAt: z.string().max(40).optional(),
    views: count,
    reach: count,
    likes: count,
    comments: count,
    shares: count,
    saves: count,
    status: z.enum(["approved", "rejected"]).optional(),
    pinViews: z.boolean().optional(),
  }),
  z.object({ action: z.literal("resume_views"), id: z.uuid() }),
  // Lower one reel's CPM (rate per 1K views); null restores the standard rate.
  z.object({
    action: z.literal("set_cpm"),
    id: z.uuid(),
    rateINR: z.number().positive().max(100_000).multipleOf(0.01).nullable(),
    reasons: z.array(z.enum(CPM_REASON_IDS)).max(CPM_REASON_IDS.length).default([]),
    note: z.string().max(300).optional(),
    /** The lower rate applies to views past this count; 0 means every view. */
    afterViews: z.number().int().min(0).max(1_000_000_000).default(0),
    /** Start at the reel's view count when saved (read in the database); nothing already earned changes. */
    fromNow: z.boolean().default(false),
  }),
  // Pay one reel at the gig's plain CPM instead of the creator's base-pay plan, or put it back on the plan.
  z.object({ action: z.literal("set_payout_basis"), id: z.uuid(), basis: z.enum(["cpm", "plan"]), reason: z.string().max(300).optional() }),
  z.object({ action: z.literal("review_post"), id: z.uuid(), status: z.enum(["approved", "rejected"]), note: z.string().max(500).optional() }),
  z.object({ action: z.literal("delete_snapshot"), id: z.uuid() }),
  z.object({ action: z.literal("sync"), accountId: z.uuid() }),
  // "delete_post" is the older name for removing a reel; both keep a tombstone.
  z.object({ action: z.enum(["remove_post", "delete_post"]), id: z.uuid(), reason: z.string().max(300).optional(), silent: z.boolean().optional() }),
  z.object({ action: z.literal("restore_post"), id: z.uuid() }),
  // Count a reel for another gig the same profile is linked to (only before it earns).
  z.object({ action: z.literal("move_post"), id: z.uuid(), accountId: z.uuid() }),
  z.object({ action: z.literal("status"), accountId: z.uuid(), status: z.enum(["active", "paused", "unlinked"]) }),
  z.object({ action: z.literal("removal_preview"), accountId: z.uuid() }),
  z.object({
    action: z.literal("remove_account"),
    accountId: z.uuid(),
    confirmHandle: z.string().trim().min(1).max(121),
    reason: z.enum(REMOVAL_REASONS),
    findings: z.array(z.string().max(40)).max(10).optional(),
    note: z.string().max(500).optional(),
    blockRelink: z.boolean(),
    notifyCreator: z.boolean().optional(),
  }),
  z.object({ action: z.literal("removed_accounts") }),
  z.object({ action: z.literal("unblock_removed"), removalId: z.uuid() }),
]);

export const POST = withApi({ auth: "admin", rateLimit: 120 }, async (req) => {
  const actor = await authenticate(req);
  const parsed = actions.safeParse(await req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? "Invalid request.", "invalid_input");
  const body = parsed.data;
  switch (body.action) {
    case "rename_check":
      return NextResponse.json({ check: await checkAdminRename(body.accountId, body.handle, await resolveSyncConfig()) }, { headers: NO_STORE_HEADERS });
    case "rename_account":
      return NextResponse.json({ account: await recoveredAccountView(await renameLinkedAccountByAdmin(actor.user.id, body.accountId, body.handle, await resolveSyncConfig()), "admin") }, { headers: NO_STORE_HEADERS });
    case "report_missing_profile":
      return NextResponse.json({ account: await recoveredAccountView(await reportMissingAccountProfile(actor.user.id, body.accountId, body.notFoundConfirmed), "admin") }, { headers: NO_STORE_HEADERS });
    case "restore_profile":
      return NextResponse.json({ account: await recoveredAccountView(await restoreAccountProfile(actor.user.id, body.accountId, body.ownershipConfirmed, body), "admin") }, { headers: NO_STORE_HEADERS });
    case "restore_saved_profile":
      return NextResponse.json({ account: await recoveredAccountView(await restoreSavedAccountProfile(actor.user.id, body.accountId, body.sameAccountConfirmed, body), "admin") }, { headers: NO_STORE_HEADERS });
    case "snapshot": {
      const { action: _action, ...input } = body;
      void _action;
      return NextResponse.json({ snapshot: await recordSnapshot(actor.user.id, input) }, { headers: NO_STORE_HEADERS });
    }
    case "post": {
      const { action: _action, ...input } = body;
      void _action;
      return NextResponse.json({ post: await upsertPost(actor.user.id, input) }, { headers: NO_STORE_HEADERS });
    }
    case "review_post":
      return NextResponse.json(await reviewPost(actor.user.id, body.id, body.status, body.note), { headers: NO_STORE_HEADERS });
    case "sync":
      return NextResponse.json({ account: await syncAccountNow(body.accountId, { aliases: [], isAdmin: true }, "admin") }, { headers: NO_STORE_HEADERS });
    case "delete_snapshot":
      await deleteSnapshot(body.id);
      return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
    case "remove_post":
    case "delete_post":
      return NextResponse.json(await removePost(actor.user.id, body.id, body.reason, body.silent), { headers: NO_STORE_HEADERS });
    case "restore_post":
      return NextResponse.json({ post: await restorePost(body.id) }, { headers: NO_STORE_HEADERS });
    case "move_post":
      return NextResponse.json(await moveSocialPost(actor.user.id, body.id, body.accountId), { headers: NO_STORE_HEADERS });
    case "set_cpm":
      return NextResponse.json(await setPostCpm(actor.user.id, body.id, { rateINR: body.rateINR, reasons: body.reasons, note: body.note, afterViews: body.afterViews, fromNow: body.fromNow }), { headers: NO_STORE_HEADERS });
    case "set_payout_basis":
      return NextResponse.json(await setPostPayoutBasis(actor.user.id, body.id, body.basis, body.reason), { headers: NO_STORE_HEADERS });
    case "resume_views":
      return NextResponse.json({ post: await resumePostViews(actor.user.id, body.id) }, { headers: NO_STORE_HEADERS });
    case "status":
      await setAccountStatus(body.accountId, body.status);
      return NextResponse.json({ ok: true }, { headers: NO_STORE_HEADERS });
    case "removal_preview":
      return NextResponse.json({ preview: await removalPreview(actor.user.id, body.accountId) }, { headers: NO_STORE_HEADERS });
    case "remove_account":
      return NextResponse.json({ removed: await removeLinkedAccount(actor.user.id, body) }, { headers: NO_STORE_HEADERS });
    case "removed_accounts":
      return NextResponse.json({ removed: await listRemovedAccounts() }, { headers: NO_STORE_HEADERS });
    case "unblock_removed":
      return NextResponse.json(await unblockRemovedAccount(actor.user.id, body.removalId), { headers: NO_STORE_HEADERS });
  }
});
