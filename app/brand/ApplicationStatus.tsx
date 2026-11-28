"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { readApplicationToken } from "@/lib/brandIntent";
import { cx, formatRelative } from "@/app/dashboard/dashboardUi";
import { LimeButton, studio, type ApplicationStatusView } from "./brandUi";

type StageState = "done" | "current" | "todo" | "stopped";

/** formatRelative for use mid-sentence ("Approved just now", "Approved 2h ago"). */
const inSentence = (value: string | null) => {
  const text = formatRelative(value);
  return text === "Just now" ? "just now" : text;
};

/** Where an application stands, as a four-stage timeline in the hero's form card. */
export default function ApplicationStatus({ application, signedIn, onApplyAgain, onRefresh, refreshing, preview = false }: {
  application: ApplicationStatusView; signedIn: boolean; onApplyAgain: () => void; onRefresh: () => void; refreshing: boolean; preview?: boolean;
}) {
  const router = useRouter();
  const [sending, setSending] = useState(false);
  const [linkSent, setLinkSent] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  // The status link's token, saved on this device when they applied or opened the emailed link.
  const hasToken = useSyncExternalStore(() => () => undefined, () => preview || !!readApplicationToken(), () => false);

  async function emailLink() {
    setSending(true);
    setLinkError(null);
    try {
      if (!preview) {
        const response = await fetch("/api/brand/applications/access", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: readApplicationToken() }),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.error ?? "We couldn't send the link. Please try again.");
      }
      setLinkSent(true);
    } catch (cause) {
      setLinkError(cause instanceof Error ? cause.message : "We couldn't send the link. Please try again.");
    } finally {
      setSending(false);
    }
  }
  const { status } = application;
  const first = application.contactName.trim().split(/\s+/)[0] || "there";
  const stages: Array<{ title: string; body: string; state: StageState }> = [
    { title: "Submitted", body: `${application.companyName} · ${formatRelative(application.submittedAt)}`, state: "done" },
    {
      title: status === "rejected" ? "Not approved" : status === "approved" ? "Brand approved" : "Brand review",
      body: status === "pending"
        ? "We're reviewing your brand. Most reviews take less than one working day."
        : status === "rejected"
          ? (application.reviewNote || "We weren't able to approve this application.")
          : `Approved ${inSentence(application.reviewedAt)}.`,
      state: status === "pending" ? "current" : status === "rejected" ? "stopped" : "done",
    },
    {
      title: "Account ready",
      body: status === "approved"
        ? `Sign-in link sent to ${application.email}.`
        : "We create it for you on approval. No password needed.",
      state: status === "approved" ? "done" : "todo",
    },
    {
      title: application.hasCampaign ? "First campaign goes live" : "Launch your first campaign",
      body: application.hasCampaign
        ? `${application.campaignTitle ?? "Your campaign"} opens to creators once it's approved.`
        : "Set the pay model, budget and brief in Brand Studio. It takes a few minutes.",
      state: status === "approved" ? "current" : "todo",
    },
  ];

  const headline = status === "pending" ? "Application received" : status === "approved" ? "Welcome to Brand Studio" : "We couldn't approve this one";
  const sub = status === "pending"
    ? `Thanks, ${first}. We'll email ${application.email} as soon as ${application.companyName} has been reviewed.`
    : status === "approved"
      ? `${application.companyName} is approved and your account is ready. Open the sign-in link we sent to ${application.email}, or get a new one below.`
      : "Thanks for your interest. Review the note below, then update your details and apply again.";

  return (
    <div className={cx(studio.glass, studio.fadeUp, "rounded-[14px] p-4 min-[420px]:p-5 sm:p-7")} role="status" aria-live="polite">
      <div className="flex items-center justify-between gap-3">
        <span className={cx(
          "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold",
          status === "pending" && "bg-[#fdf0d2] text-[#6b4a05]",
          status === "approved" && "bg-[#eef6ec] text-[#14381f]",
          status === "rejected" && "bg-[#fde4e1] text-[#8e1f1a]",
        )}>
          <span className={cx("h-1.5 w-1.5 rounded-full", status === "pending" ? "animate-pulse bg-[#d99a06]" : status === "approved" ? "bg-[#2f9e4f]" : "bg-[#d03b3b]")} aria-hidden />
          {status === "pending" ? "Under review" : status === "approved" ? "Approved" : "Not approved"}
        </span>
        {status === "pending" ? (
          <button type="button" onClick={onRefresh} disabled={refreshing} className="text-[12.5px] font-bold text-[#2b5d4a] hover:underline disabled:opacity-50">{refreshing ? "Checking…" : "Refresh status"}</button>
        ) : null}
      </div>
      <h2 className="mt-4 text-[22px] font-extrabold tracking-[-0.02em] text-[#0b1914] sm:text-[26px]">{headline}</h2>
      <p className="mt-1.5 max-w-[48ch] text-[13.5px] leading-5 text-[#7a8f84]">{sub}</p>

      <ol className="mt-6">
        {stages.map((stage, index) => (
          <li key={stage.title} className="relative flex gap-3.5 pb-5 last:pb-0">
            {index < stages.length - 1 ? (
              <span aria-hidden className={cx("absolute left-[13px] top-7 h-[calc(100%-1.5rem)] w-0.5 rounded-full", stage.state === "done" ? "bg-[#2f7d3a]" : "bg-[#0f2d24]/[0.08]")} />
            ) : null}
            <span className={cx(
              "relative z-10 grid h-7 w-7 shrink-0 place-items-center rounded-full text-[12px] font-black",
              stage.state === "done" && "bg-[#17251d] text-white",
              stage.state === "current" && "bg-white text-[#2f7d3a] ring-2 ring-[#2f7d3a]",
              stage.state === "todo" && "bg-[#0f2d24]/[0.05] text-[#8a9b91]",
              stage.state === "stopped" && "bg-[#fde4e1] text-[#b42318]",
            )}>
              {stage.state === "done" ? "✓" : stage.state === "stopped" ? "!" : index + 1}
              
            </span>
            <div className="min-w-0 pt-0.5">
              <div className={cx("text-[14px] font-bold", stage.state === "todo" ? "text-[#8a9b91]" : "text-[#0f2d24]")}>{stage.title}</div>
              <p className={cx("mt-0.5 text-[12.5px] leading-5", stage.state === "stopped" ? "text-[#8e1f1a]" : "text-[#6b8577]")}>{stage.body}</p>
            </div>
          </li>
        ))}
      </ol>

      {status === "approved" && signedIn ? (
        <div className="mt-6 rounded-2xl border border-[#f3d889] bg-[#fdf6e0] px-4 py-3 text-[12.5px] leading-5 text-[#6b4a05]">
          <span className="font-bold">You&apos;re signed in with a different account.</span> Sign out, then sign in as {application.email} to open Brand Studio.
        </div>
      ) : null}
      {linkSent ? (
        <p className="mt-6 rounded-2xl bg-[#eef6ec] px-4 py-3 text-[12.5px] font-semibold leading-5 text-[#14381f]" role="status">
          Sign-in link sent to {application.email}. It works once and expires soon, so open it on this device.
        </p>
      ) : null}
      {linkError ? <p className="mt-6 rounded-2xl bg-[#fdf2f1] px-4 py-3 text-[12.5px] font-medium text-[#b42318]" role="alert">{linkError}</p> : null}

      <div className="mt-6 flex flex-col gap-3 border-t border-[#0f2d24]/[0.07] pt-5 sm:flex-row sm:items-center">
        {status === "approved" && !signedIn ? (
          <>
            {hasToken ? (
              <LimeButton className="w-full sm:w-auto" disabled={sending} onClick={() => void emailLink()}>{sending ? "Sending…" : linkSent ? "Send another link" : "Email me a sign-in link"}</LimeButton>
            ) : null}
            <button type="button" onClick={() => router.push(`/login?next=${encodeURIComponent("/brand")}`)} className={hasToken ? "text-center text-[12.5px] font-bold text-[#2b5d4a] hover:underline sm:text-left" : "hidden"}>
              Sign in with a password
            </button>
            {!hasToken ? <LimeButton className="w-full sm:w-auto" onClick={() => router.push(`/login?next=${encodeURIComponent("/brand")}`)}>Sign in</LimeButton> : null}
          </>
        ) : null}
        {status === "approved" && signedIn ? (
          <LimeButton className="w-full sm:w-auto" onClick={() => router.push("/logout")}>Sign out</LimeButton>
        ) : null}
        {status === "rejected" ? <LimeButton className="w-full sm:w-auto" onClick={onApplyAgain}>Start a new application</LimeButton> : null}
        <a href="mailto:support@reelencer.com?subject=Brand%20Studio%20application" className="text-center text-[12.5px] font-bold text-[#2b5d4a] hover:underline sm:text-left">
          Questions? Contact our team
        </a>
      </div>
    </div>
  );
}
