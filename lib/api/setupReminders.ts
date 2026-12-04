import "server-only";
import { ApiError, databaseError } from "@/lib/api/errors";
import { ACCOUNT_SETUP_ANCHOR, readStoredAccountSetup } from "@/lib/accountSetup";
import { accountVerifyCode, loadApplication, writeProposal } from "@/lib/api/accountSetup";
import { decodeWorkerName, resolveNotificationContext, sendLifecycleNotification } from "@/lib/api/gigApplications";
import { firstName } from "@/lib/email/brandEmail";
import { buildSetupReminderEmail, readSetupReminders, setupReminderState } from "@/lib/setupReminder";

// The team reminds creators who applied to a Content Posting gig but haven't linked their account (or haven't made
// a requested change). One application or a selection; each is checked on its own, so a mixed selection simply
// skips the ones that can't be reminded and says why.

export const SETUP_REMINDER_BATCH = 25;

export type ReminderResult =
  | { id: string; sent: true; stage: number; remindedAt: string; recipient?: string | null }
  | { id: string; sent: false; code: string; error: string };

export async function remindAccountSetup(actor: { userId: string }, applicationIds: string[]): Promise<{ results: ReminderResult[] }> {
  const ids = Array.from(new Set(applicationIds.map(String))).slice(0, SETUP_REMINDER_BATCH);
  const requirementsByGig = new Map<string, unknown>();
  const results: ReminderResult[] = [];
  for (const id of ids) {
    try {
      const { sb, row, gig } = await loadApplication(id);
      const proposal = decodeWorkerName(row.worker_name).proposal ?? {};
      const setup = readStoredAccountSetup(proposal.accountSetup);
      const state = setupReminderState({ status: String(row.status), gigType: String(gig.gig_type ?? ""), setupStatus: setup?.status ?? null, reminders: proposal.setupReminders });
      if (!state.eligible) { results.push({ id, sent: false, code: state.code, error: state.reason }); continue; }

      const gigId = String(gig.id);
      if (!requirementsByGig.has(gigId)) {
        const { data, error } = await sb.from("gigs").select("requirements").eq("id", gigId).maybeSingle();
        databaseError(error);
        requirementsByGig.set(gigId, data?.requirements ?? []);
      }
      const { to, context } = await resolveNotificationContext(sb, row);
      if (!to || !context) { results.push({ id, sent: false, code: "no_email", error: "No email address for this creator." }); continue; }

      const email = buildSetupReminderEmail({
        firstName: firstName(context.recipient) || undefined,
        gig: { title: String(gig.title ?? ""), company: String(gig.company ?? ""), platform: String(gig.platform ?? ""), payout: String(gig.payout ?? ""), payoutType: String(gig.payout_type ?? ""), requirements: requirementsByGig.get(gigId) },
        code: accountVerifyCode(id),
        appliedAt: String(row.applied_at),
        stage: state.stage,
        kind: state.kind,
        changeNote: setup?.reviewNote,
        handle: setup?.handle,
      });
      // Recorded before sending, so a double click or a retry can't send two in a row.
      const remindedAt = new Date().toISOString();
      const reminders = readSetupReminders(proposal.setupReminders);
      const written = await writeProposal(sb, actor.userId, row, { ...proposal, setupReminders: { count: reminders.count + 1, lastAt: remindedAt } });
      const mail = await sendLifecycleNotification(to, context, { ...email, stepsBeforeCta: true, ctaHref: `${context.gigUrl}#${ACCOUNT_SETUP_ANCHOR}` }).catch(
        (error: unknown) => ({ sent: false as const, recipient: to, reason: error instanceof Error ? error.message : "The email couldn't be sent." }),
      );
      // Not sent: give the reminder back, so it doesn't count against the limit or start the 24-hour wait.
      if (!mail.sent) await writeProposal(sb, actor.userId, written, { ...proposal, setupReminders: reminders }).catch(() => null);
      results.push(mail.sent ? { id, sent: true, stage: state.stage, remindedAt, recipient: mail.recipient } : { id, sent: false, code: "mail_failed", error: mail.reason ?? "The email couldn't be sent." });
    } catch (error) {
      results.push({ id, sent: false, code: error instanceof ApiError ? error.code : "failed", error: error instanceof Error ? error.message : "Reminder failed." });
    }
  }
  return { results };
}
