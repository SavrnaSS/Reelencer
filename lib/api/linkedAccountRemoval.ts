import "server-only";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { databaseError } from "./errors";

// Permanent removal of a linked social account (see 202611280005_linked_account_removal.sql). The database does the
// work in one transaction: it refuses while a claim is pending, keeps payout history and wallet credits, and records
// the removal (blocking the handle from being linked again unless the team says otherwise).

export const REMOVAL_REASONS = ["off_brief", "duplicate", "fraud", "creator_request", "wrong_account", "other"] as const;
export type RemovalReason = (typeof REMOVAL_REASONS)[number];

export type RemovalPreview = {
  accountId: string; handle: string; platform: string; status: string; workerCode: string; gigId: string; linkedAt: string;
  reels: number; measurements: number; checkIns: number; claims: number; pendingClaims: number;
  claimsCreditedINR: number; reelCreditsINR: number; otherAccounts: number; previouslyRemoved: number;
  approvedReels: number; rejectedReels: number; waitingReels: number; lastReelAt: string | null;
};

export type RemovedAccount = {
  id: string; accountId: string; handle: string; platform: string; workerCode: string; gigId: string | null; reason: RemovalReason; note: string;
  blockRelink: boolean; reels: number; claims: number; creditedINR: number; removedAt: string; removedBy: string | null; unblockedAt: string | null;
};

export async function removalPreview(actorId: string, accountId: string): Promise<RemovalPreview> {
  const { data, error } = await supabaseAdmin().rpc("linked_account_removal_preview", { p_actor: actorId, p_account: accountId });
  databaseError(error);
  const v = data as Record<string, unknown>;
  const n = (key: string) => Number(v[key] ?? 0);
  return {
    accountId: String(v.accountId), handle: String(v.handle), platform: String(v.platform), status: String(v.status), workerCode: String(v.workerCode ?? ""),
    gigId: String(v.gigId ?? ""), linkedAt: String(v.linkedAt ?? ""), reels: n("reels"), measurements: n("measurements"), checkIns: n("checkIns"),
    claims: n("claims"), pendingClaims: n("pendingClaims"), claimsCreditedINR: n("claimsCreditedINR"), reelCreditsINR: n("reelCreditsINR"),
    otherAccounts: n("otherAccounts"), previouslyRemoved: n("previouslyRemoved"),
    approvedReels: n("approvedReels"), rejectedReels: n("rejectedReels"), waitingReels: n("waitingReels"), lastReelAt: v.lastReelAt ? String(v.lastReelAt) : null,
  };
}

export async function removeLinkedAccount(actorId: string, input: { accountId: string; confirmHandle: string; reason: RemovalReason; note?: string; blockRelink: boolean }) {
  const { data, error } = await supabaseAdmin().rpc("remove_linked_account", {
    p_actor: actorId, p_account: input.accountId, p_expected_handle: input.confirmHandle, p_reason: input.reason,
    p_note: (input.note ?? "").trim().slice(0, 500), p_block_relink: input.blockRelink,
  });
  databaseError(error);
  return data as { removalId: string; accountId: string; handle: string; reels: number; measurements: number; checkIns: number; claims: number; creditedINR: number; blockRelink: boolean };
}

/** Recent removals, newest first, for the team's history and unblocking. */
export async function listRemovedAccounts(limit = 100): Promise<RemovedAccount[]> {
  const { data, error } = await supabaseAdmin().from("removed_social_accounts").select("*").order("removed_at", { ascending: false }).limit(limit);
  databaseError(error);
  return (data ?? []).map((r) => ({
    id: r.id, accountId: r.account_id, handle: r.handle, platform: r.platform, workerCode: r.worker_code, gigId: r.gig_id, reason: r.reason, note: r.note,
    blockRelink: r.block_relink, reels: r.reels, claims: r.claims, creditedINR: Number(r.credited_inr), removedAt: r.removed_at, removedBy: r.removed_by,
    unblockedAt: r.unblocked_at,
  }));
}

export async function unblockRemovedAccount(actorId: string, removalId: string) {
  const { data, error } = await supabaseAdmin().rpc("unblock_removed_social_account", { p_actor: actorId, p_removal: removalId });
  databaseError(error);
  return data as { removalId: string; blockRelink: false };
}
