"use client";

import { useEffect, useRef, useState } from "react";
import { cx, Icon as UiIcon } from "./dashboardUi";

type Props = {
  link: string;
  company: string;
  joined: boolean;
  joinedAt?: string;
  /** Saves the creator's "I've joined" confirmation; rejects with a readable message on failure. */
  onConfirmJoined: () => Promise<void>;
};

const BENEFITS = [
  {
    title: "Accurate instructions",
    body: "Step-by-step briefs straight from the hiring team.",
    icon: "M6 4.5h8M6 8.5h8M6 12.5h5M4 2.5h12a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1Z",
  },
  {
    title: "Approaching USA clients",
    body: "A guide on how to reach out to and work with US clients.",
    icon: "M10 17.5a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15ZM2.5 10h15M10 2.5c2 2.2 3 4.7 3 7.5s-1 5.3-3 7.5c-2-2.2-3-4.7-3-7.5s1-5.3 3-7.5Z",
  },
  {
    title: "Updates first",
    body: "Screening results, deadlines and changes as they happen.",
    icon: "M10 2.5a5 5 0 0 0-5 5v3l-1.5 3h13L15 10.5v-3a5 5 0 0 0-5-5ZM8.3 16a1.8 1.8 0 0 0 3.4 0",
  },
  {
    title: "Direct support",
    body: "Ask questions and get answers from the team.",
    icon: "M3.5 5.5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9l-3.5 3v-3h0a2 2 0 0 1-2-2v-6Z",
  },
] as const;

export function WhatsAppGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.21h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2Zm0 18.15h-.01a8.23 8.23 0 0 1-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.2 8.2 0 0 1-1.26-4.38c0-4.54 3.7-8.23 8.25-8.23 2.2 0 4.27.86 5.82 2.42a8.18 8.18 0 0 1 2.41 5.82c0 4.54-3.7 8.23-8.22 8.23Zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.13-.17.25-.64.81-.78.97-.14.17-.29.19-.54.06-.25-.12-1.05-.39-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.02-.38.11-.51.11-.11.25-.29.37-.43.12-.15.17-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.43h-.48c-.17 0-.43.06-.66.31-.22.25-.86.85-.86 2.07 0 1.22.89 2.4 1.01 2.56.12.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.14-1.18-.06-.1-.22-.16-.47-.28Z" />
    </svg>
  );
}

/**
 * The hiring team's WhatsApp group invite, shown on the application as soon as an admin adds the link.
 * Explains what the group is for, opens it, and lets the creator confirm they joined.
 */
export default function WhatsAppGroupInvite({ link, company, joined, joinedAt, onConfirmJoined }: Props) {
  const [opened, setOpened] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [returned, setReturned] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);

  // After the creator comes back from WhatsApp, nudge them to confirm they joined.
  useEffect(() => {
    if (!opened || joined) return;
    const onVisible = () => {
      if (document.visibilityState === "visible") setReturned(true);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [opened, joined]);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const confirm = async () => {
    setSaving(true);
    setError(null);
    try {
      await onConfirmJoined();
    } catch (reason) {
      setError(reason instanceof Error && reason.message ? reason.message : "Couldn't save that. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Copy isn't available here. Use Join group instead.");
    }
  };

  const joinedLabel = joinedAt && Number.isFinite(Date.parse(joinedAt))
    ? new Date(joinedAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })
    : null;

  if (joined) {
    return (
      <section aria-label="WhatsApp group" className="flex flex-col gap-3 rounded-xl border border-[#cfe6d6] bg-[#f3faf5] p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#25d366] text-white">
            <WhatsAppGlyph className="h-[18px] w-[18px]" />
            <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-[#1f7a46] text-white ring-2 ring-[#f3faf5]">
              <UiIcon.Check className="h-2.5 w-2.5" />
            </span>
          </span>
          <div className="min-w-0">
            <p className="text-[13.5px] font-semibold text-[#14361f]">You&apos;re in the onboarding group</p>
            <p className="text-[12.5px] leading-5 text-[#4b6152]">
              Instructions and the USA client guide are shared there{joinedLabel ? ` · joined ${joinedLabel}` : ""}.
            </p>
          </div>
        </div>
        <a
          href={link}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-[#b9dcc4] bg-white px-3 text-[12.5px] font-semibold text-[#1f5131] transition hover:bg-[#eaf6ee] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25d366]/40"
        >
          Open group <UiIcon.External />
        </a>
      </section>
    );
  }

  return (
    <section aria-labelledby="whatsapp-invite-title" className="@container/wa overflow-hidden rounded-2xl border border-[#cfe6d6] bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04),0_6px_20px_-8px_rgba(37,211,102,0.25)]">
      {/* Header */}
      <div className="relative overflow-hidden bg-linear-to-br from-[#effaf2] via-[#f6fcf8] to-white px-4 py-4 @[560px]/wa:px-5">
        <div className="pointer-events-none absolute -right-10 -top-12 h-36 w-36 rounded-full bg-[#25d366]/10 blur-2xl" aria-hidden="true" />
        <div className="relative flex items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#25d366] text-white shadow-[0_6px_14px_-6px_rgba(37,211,102,0.8)]">
            <WhatsAppGlyph className="h-6 w-6" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h3 id="whatsapp-invite-title" className="text-[15px] font-semibold leading-5 tracking-[-0.01em] text-[#14211a]">
                You&apos;re invited to the onboarding group
              </h3>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2 py-0.5 text-[10.5px] font-semibold text-[#1f7a46] ring-1 ring-inset ring-[#cfe6d6]">
                <span className="relative flex h-1.5 w-1.5" aria-hidden="true">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[#25d366] opacity-60 motion-reduce:hidden" />
                  <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[#25d366]" />
                </span>
                New invite
              </span>
            </div>
            <p className="mt-1 text-[12.5px] leading-5 text-[#4b544e]">
              {company} shared a WhatsApp group for this gig. Accurate instructions and a guide on how to approach USA clients will be provided there.
            </p>
          </div>
        </div>
      </div>

      {/* What the group is for */}
      <ul className="grid grid-cols-1 gap-2 px-4 pt-3.5 @[420px]/wa:grid-cols-2 @[820px]/wa:grid-cols-4 @[560px]/wa:px-5" aria-label="What you'll get in the group">
        {BENEFITS.map((item) => (
          <li key={item.title} className="flex min-w-0 items-start gap-2.5 rounded-xl border border-[#eef1ed] bg-[#fafbf9] p-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-[#1f7a46] ring-1 ring-inset ring-[#e3ebe5]">
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
                <path d={item.icon} />
              </svg>
            </span>
            <span className="min-w-0">
              <span className="block text-[12.5px] font-semibold leading-4 text-[#1a201c]">{item.title}</span>
              <span className="mt-0.5 block text-[11.5px] leading-4 text-[#6b746e]">{item.body}</span>
            </span>
          </li>
        ))}
      </ul>

      {/* Actions */}
      <div className="px-4 pb-4 pt-3.5 @[560px]/wa:px-5">
        {returned && !error ? (
          <p role="status" className="mb-2.5 flex items-center gap-2 rounded-lg bg-[#eef8f1] px-3 py-2 text-[12px] font-medium text-[#1f5131]">
            <UiIcon.Check className="h-3.5 w-3.5 shrink-0" />
            Joined the group? Confirm below so the team knows you&apos;re in.
          </p>
        ) : null}
        <div className="flex flex-col gap-2 @[480px]/wa:flex-row @[480px]/wa:items-center">
          <a
            href={link}
            target="_blank"
            rel="noreferrer noopener"
            onClick={() => setOpened(true)}
            className={cx(
              "inline-flex h-11 items-center justify-center gap-2 rounded-xl px-4 text-[13.5px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25d366]/50 active:scale-[0.98] @[480px]/wa:h-10",
              returned ? "border border-[#cfe6d6] bg-white text-[#1f5131] hover:bg-[#f3faf5]" : "bg-[#1f9d55] text-white shadow-[0_6px_14px_-8px_rgba(31,157,85,0.9)] hover:bg-[#1a8a4a]"
            )}
          >
            <WhatsAppGlyph className="h-4 w-4" />
            {opened ? "Open group again" : "Join WhatsApp group"}
          </a>
          <button
            type="button"
            onClick={confirm}
            disabled={saving}
            aria-busy={saving}
            className={cx(
              "inline-flex h-11 items-center justify-center gap-1.5 rounded-xl px-4 text-[13.5px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/40 active:scale-[0.98] disabled:cursor-wait disabled:opacity-70 @[480px]/wa:h-10",
              returned ? "bg-[#1f2b24] text-white hover:bg-[#2b3a31]" : "border border-[#d9ddd8] bg-white text-[#1a201c] hover:bg-[#f7f8f6]"
            )}
          >
            {saving ? (
              <svg viewBox="0 0 20 20" className="h-4 w-4 animate-spin" fill="none" aria-hidden="true">
                <circle cx="10" cy="10" r="7" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.2" />
                <path d="M17 10a7 7 0 0 0-7-7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
              </svg>
            ) : (
              <UiIcon.Check className="h-4 w-4" />
            )}
            {saving ? "Saving…" : "I've joined"}
          </button>
          <button
            type="button"
            onClick={copy}
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl px-3 text-[12.5px] font-semibold text-[#4b544e] transition hover:bg-[#f3f4f2] hover:text-[#1a201c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/30 @[480px]/wa:ml-auto"
            aria-live="polite"
          >
            {copied ? <UiIcon.Check className="h-3.5 w-3.5 text-[#2e7d4f]" /> : (
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
                <path d="M7 7V4.5A1.5 1.5 0 0 1 8.5 3h7A1.5 1.5 0 0 1 17 4.5v7a1.5 1.5 0 0 1-1.5 1.5H13M4.5 7h7A1.5 1.5 0 0 1 13 8.5v7a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 15.5v-7A1.5 1.5 0 0 1 4.5 7Z" />
              </svg>
            )}
            {copied ? "Link copied" : "Copy link"}
          </button>
        </div>
        {error ? (
          <p role="alert" className="mt-2.5 text-[12px] font-medium text-[#b42318]">
            {error}
          </p>
        ) : null}
        <p className="mt-3 flex items-start gap-1.5 text-[11.5px] leading-[17px] text-[#7a827c]">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true">
            <path d="M10 2.5 4 4.8v4.6c0 3.7 2.6 6.6 6 8.1 3.4-1.5 6-4.4 6-8.1V4.8L10 2.5Z" />
          </svg>
          Only join through the link shown here, and never share passwords or OTPs in group chats.
        </p>
      </div>
    </section>
  );
}
