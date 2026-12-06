import { MIN_PAYOUT_REQUEST_INR } from "@/lib/payoutPolicy";
import { INSTAGRAM_USERNAME_ALREADY_LINKED, INSTAGRAM_USERNAME_ALREADY_LINKED_MESSAGE } from "@/lib/accountSetup";
import { LEGAL } from "@/lib/legal";

export class ApiError extends Error {
  constructor(public status: number, message: string, public code = "request_failed") {
    super(message);
    this.name = "ApiError";
  }
}

export function databaseError(error: { code?: string; message?: string } | null) {
  if (!error) return;
  // A table the code expects is missing: a migration has not been applied yet.
  if (error.code === "PGRST205" || error.code === "42P01") throw new ApiError(503, "A required database update has not been applied yet.", "schema_outdated");
  if (error.code === "23505") throw new ApiError(409, "This record already exists.", "conflict");
  if (error.code === "23503") throw new ApiError(409, "This record is still in use or references a missing record.", "conflict");
  if (["23514", "22P02", "22007"].includes(error.code ?? "")) throw new ApiError(400, "Invalid field value.", "invalid_input");
  if (error.code === "P0001") {
    // Only allow explicitly defined transaction errors to leave the server.
    const messages: Record<string, [number, string]> = {
      not_found: [404, "Record not found."],
      forbidden: [403, "Access denied."],
      invalid_transition: [409, "The record has changed or this action is no longer available."],
      [INSTAGRAM_USERNAME_ALREADY_LINKED]: [409, `${INSTAGRAM_USERNAME_ALREADY_LINKED_MESSAGE} If you think this is a mistake, contact ${LEGAL.email}.`],
      profile_already_linked: [409, "This profile is already linked to another account. Ask the team to review it."],
      profile_account_limit: [409, "An account slot is needed before this profile can be linked again. Ask the team to review your linked accounts."],
      identity_mismatch: [409, "That username belongs to a different account from the one originally linked."],
      lease_expired: [409, "This account is being refreshed. Try again in a moment."],
      active_batch: [409, "A payout is in progress. Your payout details can be changed once it's finished."],
      weekly_limit: [429, "You can withdraw manually once every 7 days. Anything left is also withdrawn automatically each month."],
      kyc_required: [400, "One-time identity verification (KYC) is required for this."],
      new_creator_hold: [403, "This gig opens once you've been assigned another project, or 20 days after you joined."],
      upi_required: [400, "A verified payout method (bank account or UPI ID) is required."],
      invalid_payout_method: [400, "Check your payout details and try again."],
      minimum_amount: [400, `At least ₹${MIN_PAYOUT_REQUEST_INR.toLocaleString("en-IN")} in eligible earnings is required.`],
      invalid_view_rate: [400, "This gig needs a valid INR rate per 1,000 views before earnings can be claimed."],
      no_claimable_views: [409, "No new payable views are available. Approved reels need measured view counts."],
      claim_account_inactive: [409, "This account must be active to submit an earnings claim."],
      claim_reason_required: [400, "Enter a reason for rejecting this claim."],
      claim_evidence_changed: [409, "The reel approval or view counts changed. Review the evidence before approving this claim."],
      claim_review_reason_required: [400, "Describe the evidence checked and the reason for this review decision."],
      claim_authenticity_required: [400, "Complete the authenticity assessment. Adjusted approvals require a mixed assessment and view deductions."],
      invalid_view_adjustment: [400, "Check the excluded view counts. Each deduction must belong to this claim and stay within its claimed views."],
      claim_deduction_reason_required: [400, "Enter an evidence-based reason for every view deduction."],
      payout_plan_inactive: [409, "This payout plan is paused. Turn it on before assigning creators."],
      payout_plan_gig_not_view_based: [400, "Payout plans can only be limited to gigs that pay per 1,000 views."],
      invalid_input: [400, "Check the highlighted fields and try again."],
      claim_no_eligible_views: [400, "No payable earnings remain. Use hard rejection to permanently exclude the covered views."],
      invalid_accounts: [400, "Submit five complete accounts using each assigned email once."],
      invalid_code: [403, "This access code is invalid, expired, blocked, or exhausted."],
      history_exists: [409, "This account has work history and cannot be deleted. Unassign it to stop new work."],
      worker_history_exists: [409, "This worker has work or verification history and cannot be permanently deleted."],
      worker_inactive: [409, "Restore this worker's access before assigning accounts or creating work."],
      worker_deleted: [409, "This worker has been deleted. Refresh applications before continuing."],
      documents_required: [400, "Upload your identity document and selfie before submitting verification."],
      reel_date_required: [409, "Add the reel's posting date before approving its earnings."],
      rate_changed: [409, "This reel already has earnings at a different payout basis. Review its wallet history before changing the rate type."],
      reel_wallet_owner_unknown: [409, "The account owner could not be verified. Correct the linked creator before approving earnings."],
      reel_wallet_basis_changed: [409, "This reel already has earnings at a different payout basis. Review its wallet history before changing the rate type."],
      reel_removed: [409, "This reel was removed. Restore it before changing its review."],
      pending_claim: [409, "This account has an earnings claim waiting for review. Approve or reject it before removing the account."],
      confirmation_mismatch: [400, "Type the account's handle exactly to confirm."],
      invalid_reason: [400, "Choose why the account is being removed."],
      social_account_removed: [409, "This account was permanently removed from Reelencer and is blocked from being linked again. The team can unblock it from Linked accounts."],
      weekly_application_limit: [429, "You've used both of this week's applications. A slot opens 7 days after each application."],
      cpm_not_view_based: [409, "Only reels on a per-1K-views gig have a CPM to adjust."],
      cpm_not_lower: [400, "Set a CPM above ₹0 and below the reel's standard rate, with at most 2 decimals."],
      cpm_reason_required: [400, "Pick at least one reason, so the creator knows what to improve."],
      cpm_after_views_invalid: [400, "Enter the view count the lower CPM starts after (0 for every view)."],
      cpm_note_too_long: [400, "Keep the note to the creator under 300 characters."],
      reel_before_link: [409, "This reel went live before the account was linked. Only reels posted from the day it was linked can be approved."],
      payout_basis_not_plan: [409, "This reel is already paid per 1,000 views. Only reels on a base-pay plan can be switched to CPM."],
      reel_counted_elsewhere: [409, "This reel is already counted on another gig. Each reel counts once."],
      reel_already_reviewed: [409, "Only reels that haven't earned anything can move to another gig. This one has been approved or paid."],
      reel_move_other_profile: [409, "A reel can only move to another gig the same profile is linked to."],
      payout_basis_no_plan: [409, "The plan this reel was on is no longer known, so it can't be switched back. Refresh and check the creator's plan."],
    };
    const match = messages[error.message ?? ""];
    if (match) throw new ApiError(match[0], match[1], error.message);
  }
  throw new ApiError(503, "The data service is unavailable. Please try again.", "database_unavailable");
}
