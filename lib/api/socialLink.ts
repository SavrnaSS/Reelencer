import "server-only";
import { accountPlatformFor, isPlatformProfileUrl, normalizeHandle, type StoredAccountSetup } from "@/lib/accountSetup";
import { ApiError, databaseError } from "@/lib/api/errors";
import type { supabaseAdmin } from "@/lib/supabaseAdmin";

// Kept free of lib/api/gigApplications so the approval path can call it without a circular import.

type Sb = ReturnType<typeof supabaseAdmin>;
type ApplicationUpdate = { p_actor: string; p_id: string; p_expected: Record<string, unknown>; p_name: string | null; p_status: unknown };
const MISSING_TABLE = new Set(["PGRST205", "42P01"]);

/** Check before reading the bio. The database repeats this check when saving or linking. */
export async function assertInstagramUsernameAvailable(sb: Sb, applicationId: string, platform: string, handle: string) {
  if (accountPlatformFor(platform).id !== "instagram") return;
  const { error } = await sb.rpc("assert_instagram_username_available", { p_application: applicationId, p_handle: handle });
  databaseError(error);
}

export function updateApplicationAccount(sb: Sb, update: ApplicationUpdate, setup: StoredAccountSetup, link: boolean) {
  const platform = accountPlatformFor(setup.platform);
  if (link && platform.id === "instagram" && setup.profileUrl &&
    (!isPlatformProfileUrl(setup.profileUrl, platform) || normalizeHandle(setup.profileUrl, platform) !== normalizeHandle(setup.handle, platform))) {
    throw new ApiError(409, "The Instagram profile link must match the username. Request a corrected link before approving.", "account_setup_mismatch");
  }
  return sb.rpc("update_gig_application_account", {
    ...update, p_platform: setup.platform, p_handle: setup.handle, p_profile_url: setup.profileUrl, p_link: link,
  });
}

/**
 * Repairs a missing link for an older, verified application. New approvals link in the application transaction.
 */
export async function linkSocialAccount(
  sb: Sb,
  input: { applicationId: string; gigId: string; workerCode: string; setup: StoredAccountSetup; actorId?: string | null },
) {
  const row = {
    application_id: input.applicationId,
    gig_id: input.gigId,
    worker_code: input.workerCode,
    platform: input.setup.platform || "Social",
    handle: input.setup.handle,
    profile_url: input.setup.profileUrl ?? "",
    linked_by: input.actorId ?? null,
    updated_at: new Date().toISOString(),
  };
  // Re-approving never re-activates an account the team paused or unlinked.
  let { error } = await sb.from("linked_social_accounts").upsert(row, { onConflict: "application_id,request_key", ignoreDuplicates: true });
  // Before the additional-accounts migration (202610100001) the unique key is the application alone.
  if (error?.code === "42P10" || error?.code === "42703") ({ error } = await sb.from("linked_social_accounts").upsert(row, { onConflict: "application_id", ignoreDuplicates: true }));
  if (error) {
    if (MISSING_TABLE.has(error.code ?? "")) return false;
    // The team permanently removed and blocked this handle.
    if (error.message?.includes("social_account_removed")) return false;
    databaseError(error);
  }
  return true;
}
