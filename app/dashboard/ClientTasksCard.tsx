"use client";

import { apiFetch as fetch } from "@/lib/api/client";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  CLIENT_TASK_LIMITS, clientEmailProblem, normalizeClientEmail, parseClientEmails, suggestEmailFix,
  type ClientTask, type ClientTaskStatus, type ClientTaskSummary,
} from "@/lib/clientTasks";
import { Button, Icon as UiIcon, Skeleton, cx, formatMoney, formatRelative as relativeTime } from "./dashboardUi";
import { WhatsAppGlyph } from "./WhatsAppGroupInvite";
import ClientGuidePanel, { type ClientGuideHandle } from "./ClientGuidePanel";
import { guidePartWith, guideStats, parseClientGuide } from "@/lib/clientGuide";

// The creator's side of client tasks: after approval on a Project gig paid per task, they find clients using the
// guide shared in the onboarding WhatsApp group, send each client's email here, and get paid per verified client.

export const CLIENT_TASKS_ANCHOR = "client-tasks";

type Data = {
  approved: boolean; rateINR: number | null; tasks: ClientTask[]; summary: ClientTaskSummary;
  limits: typeof CLIENT_TASK_LIMITS & { remainingToday: number };
};
type Result = { email: string; ok: boolean; error?: string; code?: string };
/** Failures worth trying again later; a duplicate or a refused email never goes through, so it leaves the box. */
const RETRYABLE = new Set(["daily_limit", "not_approved", "worker_inactive", "request_failed"]);
type Filter = "all" | ClientTaskStatus;

const fieldClass =
  "h-11 w-full min-w-0 rounded-lg border bg-white px-3 text-[16px] text-[#1a201c] shadow-[0_1px_2px_rgba(26,32,28,0.04)] outline-none transition placeholder:text-[#9aa29c] focus:ring-2 sm:text-[14px]";
const fieldTone = (error?: string | null) => (error ? "border-[#e7a19a] focus:border-[#d03b3b] focus:ring-[#d03b3b]/15" : "border-[#d9ddd8] focus:border-[#7fa58c] focus:ring-[#2e7d4f]/20");
const STATUS: Record<ClientTaskStatus, { label: string; chip: string; dot: string; hint: string }> = {
  Pending: { label: "In review", chip: "bg-[#fff6e5] text-[#8a5a12]", dot: "bg-[#d39b2a]", hint: "The team is checking the sign-up. You'll get an email once it's reviewed." },
  Approved: { label: "Approved", chip: "bg-[#ebf5ee] text-[#1f6b3d]", dot: "bg-[#2e7d4f]", hint: "Verified and paid to your wallet." },
  Rejected: { label: "Not accepted", chip: "bg-[#fdecea] text-[#b42318]", dot: "bg-[#d04437]", hint: "Not paid. The reason is under each client." },
};
const PAGE = 8;
/** "Just now" reads oddly mid-sentence ("Sent Just now"). */
const formatRelative = (value?: string) => {
  const text = relativeTime(value);
  return text === "Just now" ? "just now" : text;
};
const Spinner = () => <span className="h-3.5 w-3.5 animate-spin rounded-[999px] border-2 border-white/40 border-t-white" aria-hidden="true" />;

export default function ClientTasksCard({ applicationId, gig, ownEmail, groupLink, groupJoined, guideText, onSummary }: {
  applicationId: string;
  gig: { title: string; company: string };
  ownEmail?: string | null;
  /** The onboarding WhatsApp group, where the hiring team shares how to find and approach clients. */
  groupLink?: string | null;
  groupJoined?: boolean;
  /** The gig's client guide as the team wrote it (how to find clients, what to say); shown when set. */
  guideText?: string | null;
  /** Lets the gig page show real progress in its next steps. */
  onSummary?: (summary: ClientTaskSummary, rateINR: number | null) => void;
}) {
  const uid = useId();
  const [data, setData] = useState<Data | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<"one" | "many">("one");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [proof, setProof] = useState("");
  const [note, setNote] = useState("");
  const [details, setDetails] = useState(false);
  const [paste, setPaste] = useState("");
  const [touched, setTouched] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [results, setResults] = useState<Result[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [removing, setRemoving] = useState<{ id: string; busy: boolean; error?: string } | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const summaryRef = useRef(onSummary);
  useEffect(() => { summaryRef.current = onSummary; }, [onSummary]);

  const apply = useCallback((next: Data) => {
    setData(next);
    summaryRef.current?.(next.summary, next.rateINR);
  }, []);
  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/gig-tasks?applicationId=${encodeURIComponent(applicationId)}`, { cache: "no-store" });
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error(payload?.error || "Couldn't load your clients.");
      apply(payload as Data);
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Couldn't load your clients.");
    }
  }, [applicationId, apply]);
  useEffect(() => { void load(); }, [load]);
  // Reviews land while the page is open: read again when the creator comes back to the tab.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [load]);

  const sent = useMemo(() => new Set((data?.tasks ?? []).map((t) => t.clientEmail)), [data]);
  const remaining = data?.limits.remainingToday ?? CLIENT_TASK_LIMITS.perDay;
  const rate = data?.rateINR ?? null;
  const pay = rate ? formatMoney(rate) : null;
  const firstRun = !!data && data.summary.total === 0;

  // One client: live checks as they type, shown once they've left the field or tried to send.
  const normalized = normalizeClientEmail(email);
  const emailProblem = !normalized ? (touched ? "Enter the client's email." : null)
    : sent.has(normalized) ? "You've already sent this client."
    : clientEmailProblem(normalized, ownEmail);
  const showEmailProblem = touched || (normalized.includes("@") && normalized.length > 5 && !!emailProblem && !/valid email/.test(emailProblem));
  const typo = normalized && !emailProblem ? suggestEmailFix(normalized) : null;
  const proofProblem = proof.trim() && !/^https:\/\/\S+$/i.test(proof.trim()) ? "Paste a link that starts with https://" : null;

  // Paste a list: every email found, split into new, already sent, and refused before sending.
  const parsed = useMemo(() => parseClientEmails(paste), [paste]);
  const fresh = parsed.emails.filter((e) => !sent.has(e) && !clientEmailProblem(e, ownEmail));
  const already = parsed.emails.filter((e) => sent.has(e));
  const blocked = parsed.emails.filter((e) => !sent.has(e) && clientEmailProblem(e, ownEmail));
  const typos = fresh.filter((e) => suggestEmailFix(e));
  const batch = fresh.slice(0, Math.min(CLIENT_TASK_LIMITS.batch, remaining));

  const send = async (entries: Array<{ email: string; name?: string; proofUrl?: string; note?: string }>) => {
    setSending(true);
    setSendError(null);
    setResults(null);
    try {
      const res = await fetch("/api/gig-tasks", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ applicationId, entries }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error(payload?.error || "Couldn't send. Please try again.");
      const { results: outcome, ...next } = payload as Data & { results: Result[] };
      apply(next);
      setResults(outcome);
      setFilter("all");
      setShown(PAGE);
      return outcome;
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "Couldn't send. Please try again.");
      return null;
    } finally {
      setSending(false);
    }
  };

  const sendOne = async () => {
    setTouched(true);
    if (emailProblem || proofProblem || !normalized) { emailRef.current?.focus(); return; }
    const outcome = await send([{ email: normalized, name: name.trim() || undefined, proofUrl: proof.trim() || undefined, note: note.trim() || undefined }]);
    if (outcome?.[0]?.ok) {
      setEmail(""); setName(""); setProof(""); setNote(""); setTouched(false);
      emailRef.current?.focus();
    }
  };
  const sendMany = async () => {
    if (!batch.length) return;
    const outcome = await send(batch.map((e) => ({ email: e })));
    // Keep only what can still go through in the box.
    if (outcome) {
      const failed = new Set(outcome.filter((r) => !r.ok && RETRYABLE.has(r.code ?? "request_failed")).map((r) => r.email));
      setPaste([...fresh.slice(batch.length), ...batch.filter((e) => failed.has(e))].join("\n"));
    }
  };
  const remove = async (id: string) => {
    setRemoving({ id, busy: true });
    try {
      const res = await fetch("/api/gig-tasks", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ applicationId, id }) });
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error(payload?.error || "Couldn't remove it. Please try again.");
      apply(payload as Data);
      setRemoving(null);
      setResults(null);
    } catch (error) {
      setRemoving({ id, busy: false, error: error instanceof Error ? error.message : "Couldn't remove it." });
    }
  };

  const tasks = data?.tasks ?? [];
  const needle = query.trim().toLowerCase();
  const visible = tasks.filter((t) => (filter === "all" || t.status === filter) && (!needle || t.clientEmail.includes(needle) || (t.clientName ?? "").toLowerCase().includes(needle)));
  const counts: Record<Filter, number> = { all: tasks.length, Pending: data?.summary.pending ?? 0, Approved: data?.summary.approved ?? 0, Rejected: data?.summary.rejected ?? 0 };
  const okCount = results?.filter((r) => r.ok).length ?? 0;
  const failed = results?.filter((r) => !r.ok) ?? [];
  const decided = (data?.summary.approved ?? 0) + (data?.summary.rejected ?? 0);
  const acceptance = decided >= 3 ? Math.round(((data?.summary.approved ?? 0) / decided) * 100) : null;
  const link = groupLink && /^https:\/\/\S+$/i.test(groupLink) ? groupLink : null;
  const guide = useMemo(() => (guideText ? parseClientGuide(guideText) : null), [guideText]);
  const guideNumbers = guideStats(guide);
  const guideRef = useRef<ClientGuideHandle>(null);

  const focusForm = () => {
    setMode("one"); setResults(null);
    window.setTimeout(() => { emailRef.current?.scrollIntoView({ behavior: "smooth", block: "center" }); emailRef.current?.focus({ preventScroll: true }); }, 0);
  };
  const showList = (next: Filter) => {
    setFilter(next); setShown(PAGE);
    document.getElementById(`${uid}-list`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const sentToday = data ? Math.max(0, CLIENT_TASK_LIMITS.perDay - remaining) : 0;
  const summary = data?.summary;
  type Step = { title: string; body: string; done?: boolean; current?: boolean; badge?: string; tone?: "good" | "wait"; onClick?: () => void; href?: string };
  const finishStep: Step = {
    title: "Get paid",
    body: summary?.earnedINR ? `${formatMoney(summary.earnedINR)} earned so far` : summary?.pendingINR ? `${formatMoney(summary.pendingINR)} in review` : `${pay ?? "Paid"} per verified client`,
    tone: summary?.earnedINR ? "good" : summary?.pendingINR ? "wait" : undefined,
    done: !!summary?.approved,
    onClick: summary?.total ? () => showList(summary.approved ? "Approved" : summary.pending ? "Pending" : "all") : undefined,
  };
  const sendStep: Step = {
    title: guide ? "Add their email" : "Send their email here",
    body: sentToday ? `${sentToday} sent today · ${remaining} left` : summary?.total ? "Keep going: every client pays" : guide ? `After they sign up on ${gig.company}` : pay ? `${pay} after the team checks it` : "Paid after the team checks it",
    done: !!summary?.total,
    current: !!summary?.total && !summary.approved,
    badge: "Keep going",
    onClick: focusForm,
  };
  const keywordPart = guidePartWith(guide, "keywords");
  const messagePart = guidePartWith(guide, "message");
  const steps: Step[] = guide
    ? [
        { title: "Find people", body: guideNumbers.keywords ? `Search ${guideNumbers.keywords} keywords on Instagram` : "Follow the guide's search tips", current: firstRun, badge: "Start here", onClick: () => guideRef.current?.openPart(Math.max(keywordPart, 0)) },
        { title: "Send the DM", body: guideNumbers.messages ? "Copy the ready message" : "Use the guide's wording", onClick: () => guideRef.current?.openPart(messagePart >= 0 ? messagePart : guide.parts.length - 1) },
        sendStep,
        finishStep,
      ]
    : [
        { title: "Find a client", body: link ? "Use the guide in the WhatsApp group" : "The team shares how in the onboarding group", current: firstRun, badge: "Start here", href: link ?? undefined },
        { title: "They sign up", body: `With their own email on ${gig.company}` },
        sendStep,
      ];

  return (
    <section id={CLIENT_TASKS_ANCHOR} tabIndex={-1} aria-labelledby={`${uid}-title`} className="@container scroll-mt-24 overflow-clip rounded-2xl border border-[#dfe3de] bg-white shadow-[0_1px_2px_rgba(26,32,28,0.04)] outline-none">
      {/* What this is, what it pays, and the work loop: four live steps that open the guide or the form. */}
      <header className="border-b border-[#e6efe8] bg-[linear-gradient(180deg,#f3faf5,#ffffff)] px-4 pb-4 pt-4 @md:px-5 @md:pt-5">
        <div className="grid gap-3 @lg:grid-cols-[minmax(0,1fr)_auto] @lg:items-start">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#2e7d4f]">
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-3.5 w-3.5" aria-hidden="true"><path d="M3.5 5h13v10h-13zM3.5 5.5 10 11l6.5-5.5" strokeLinejoin="round" /></svg>
              Your clients · {gig.company}
            </p>
            <h3 id={`${uid}-title`} className="mt-1.5 text-[18px] font-semibold leading-tight tracking-[-0.015em] text-[#1a201c] @md:text-[20px]">
              {pay ? <>Earn <span className="text-[#1f6b3d]">{pay}</span> for every client you sign up</> : "Get paid for every client you sign up"}
            </h3>
            <p className="mt-1 text-[13px] leading-5 text-[#616a64]">
              {guide
                ? `Find people interested in ${gig.company} on Instagram, send them the ready message, and add each one's email once they sign up. ${pay ?? "The payment"} goes to your wallet when the team verifies it.`
                : `Add each client's email below. Once the team checks their sign-up, ${pay ?? "the payment"} goes to your wallet.`}
            </p>
          </div>
          <div className="flex items-center gap-2 @lg:flex-col @lg:items-end">
            {data && data.summary.earnedINR > 0 ? (
              <span className="inline-flex items-baseline gap-1 rounded-[999px] bg-[#e3f1e7] px-3 py-1 text-[12px] font-semibold text-[#1f5131]">
                <span className="text-[14px] tabular-nums">{formatMoney(data.summary.earnedINR)}</span> earned
              </span>
            ) : null}
            <Button variant="primary" className="h-10 flex-1 @lg:h-9 @lg:flex-none" onClick={focusForm}>
              + Add a client
            </Button>
          </div>
        </div>
        {/* The work loop. Each step is a shortcut: to the keywords, the message, the email field or the results. */}
        <ol className={cx("mt-3.5 grid gap-1.5 @xl:gap-2", steps.length === 4 ? "grid-cols-2 @3xl:grid-cols-4" : "@xl:grid-cols-3")} aria-label="How it works">
          {steps.map((step, index) => {
            const content = (
              <>
                <span className={cx("mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-[999px] text-[11.5px] font-bold", step.done ? "bg-[#2e7d4f] text-white" : step.current ? "bg-[#1f2b24] text-white ring-4 ring-[#1f2b24]/10" : "bg-[#1f2b24] text-white")} aria-hidden="true">
                  {step.done ? <UiIcon.Check className="h-3 w-3" /> : index + 1}
                </span>
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    <span className="text-[12.5px] font-semibold text-[#1a201c]">{step.title}</span>
                    {step.current ? <span className="rounded-[999px] bg-[#1f2b24] px-1.5 py-px text-[9.5px] font-semibold uppercase tracking-[0.06em] text-white">{step.badge}</span> : null}
                  </span>
                  <span className={cx("mt-0.5 block text-[11.5px] leading-4 [overflow-wrap:anywhere]", step.tone === "good" ? "font-medium text-[#1f6b3d]" : step.tone === "wait" ? "font-medium text-[#8a5a12]" : "text-[#6b746e]")}>{step.body}</span>
                </span>
                {step.onClick || step.href ? <UiIcon.ChevronRight className="mt-1 hidden h-3.5 w-3.5 shrink-0 text-[#9aa29c] transition group-hover:translate-x-0.5 group-hover:text-[#1f6b3d] @md:block" /> : null}
              </>
            );
            const tile = cx("group flex h-full w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left ring-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/45",
              step.current ? "bg-white ring-[#9fcfb0] shadow-[0_1px_2px_rgba(26,32,28,0.06)]" : "bg-white/80 ring-[#e3ece5]",
              (step.onClick || step.href) && "hover:bg-white hover:ring-[#b9d5c0]");
            return (
              <li key={step.title} className="min-w-0">
                {step.href ? (
                  <a href={step.href} target="_blank" rel="noreferrer noopener" className={tile}>{content}</a>
                ) : step.onClick ? (
                  <button type="button" onClick={step.onClick} className={tile}>{content}</button>
                ) : (
                  <div className={tile}>{content}</div>
                )}
              </li>
            );
          })}
        </ol>
      </header>

      {/* Wide screens: the guide and results on the left, the form beside them (kept in view on tall screens).
          Phones: guide, form, results, one after another. Each column is its own container, so it lays out for its width. */}
      <div className="grid gap-4 p-4 @md:p-5 @4xl:grid-cols-[minmax(0,1fr)_minmax(19rem,22rem)] @4xl:items-start @4xl:gap-5">
      <div className="@container min-w-0 @4xl:col-start-1 @4xl:row-start-1">
      {/* The how-to: the gig's own guide when the team added one, otherwise a pointer to the onboarding group. */}
      {guide ? (
        <ClientGuidePanel ref={guideRef} guide={guide} company={gig.company} groupLink={link} groupJoined={groupJoined} defaultOpen={firstRun || !data} applicationId={applicationId} />
      ) : (
      <div className={cx("rounded-xl border border-[#cfe5d6] bg-[#f3faf5]", firstRun || !data ? "p-3 @md:p-3.5" : "px-3 py-2")}>
        <div className={cx("flex gap-3", firstRun || !data ? "flex-col @lg:flex-row @lg:items-center" : "items-center")}>
          <div className={cx("flex min-w-0 flex-1 gap-2.5", firstRun || !data ? "items-start" : "items-center")}>
            <span className={cx("flex shrink-0 items-center justify-center rounded-[999px] bg-[#25d366] text-white", firstRun || !data ? "h-9 w-9" : "h-7 w-7")}>
              <WhatsAppGlyph className={firstRun || !data ? "h-5 w-5" : "h-4 w-4"} />
            </span>
            <div className="min-w-0">
              <p className={cx("font-semibold text-[#173f27]", firstRun || !data ? "text-[13.5px]" : "text-[12.5px] leading-5")}>
                {firstRun || !data ? "Your client guide is in the WhatsApp group" : "WhatsApp client guide"}
              </p>
              {firstRun || !data ? (
                <p className="mt-0.5 text-[12.5px] leading-5 text-[#3d5a47]">
                  {link
                    ? `${gig.company} already shared how to find clients, what to say and the USA client guide in the onboarding group. Read it there before you reach out.`
                    : `${gig.company} shares how to find clients and what to say in the onboarding group. The link appears here as soon as the team adds it.`}
                </p>
              ) : null}
            </div>
          </div>
          {link ? (
            <a
              href={link} target="_blank" rel="noreferrer noopener"
              className={cx("inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/45",
                firstRun || !data ? "h-10 w-full bg-[#1f6b3d] px-4 text-[13px] text-white hover:bg-[#185a33] @lg:w-auto" : "h-8 px-2.5 text-[12.5px] text-[#1f6b3d] hover:bg-[#e3f1e7]")}
            >
              {groupJoined ? "Open group" : "Join group"}<UiIcon.External className="h-3.5 w-3.5" />
            </a>
          ) : null}
        </div>
      </div>
      )}

      </div>

      <div className="@container grid min-w-0 gap-3 @4xl:col-start-2 @4xl:row-span-2 @4xl:row-start-1 @4xl:[@media(min-height:760px)]:sticky @4xl:[@media(min-height:760px)]:top-24">
      {/* Once clients are sent: what's been earned, waiting and turned down. */}
      {firstRun ? null : (
        <dl className="grid grid-cols-3 overflow-hidden rounded-xl border border-[#ebedea] bg-[#fafbf9]">
          {[
            { label: "Earned", value: data ? formatMoney(data.summary.earnedINR) : null, sub: data ? `${data.summary.approved} approved` : "", tone: "text-[#1f5131]", filter: "Approved" as const },
            { label: "In review", value: data ? formatMoney(data.summary.pendingINR) : null, sub: data ? `${data.summary.pending} client${data.summary.pending === 1 ? "" : "s"}` : "", tone: "text-[#8a5a12]", filter: "Pending" as const },
            { label: "Not accepted", value: data ? String(data.summary.rejected) : null, sub: acceptance !== null ? `${acceptance}% accepted` : "not paid", tone: "text-[#1a201c]", filter: "Rejected" as const },
          ].map((stat, index) => (
            <div key={stat.label} className={cx("min-w-0", index > 0 && "border-l border-[#ebedea]")}>
              <button type="button" disabled={!data} onClick={() => { setFilter(stat.filter); setShown(PAGE); document.getElementById(`${uid}-list`)?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }}
                className="block w-full px-3 py-2.5 text-left transition hover:bg-[#f3f5f2] focus-visible:bg-[#f3f5f2] focus-visible:outline-none @md:px-4 @md:py-3">
                <dt className="truncate text-[11.5px] text-[#616a64]">{stat.label}</dt>
                <dd className={cx("mt-0.5 truncate text-[16px] font-semibold tabular-nums @md:text-[18px]", stat.tone)}>{stat.value ?? <Skeleton className="h-5 w-14" />}</dd>
                <dd className="truncate text-[11px] text-[#8a928c]">{stat.sub}</dd>
              </button>
            </div>
          ))}
        </dl>
      )}

      {/* Send clients. */}
      <div className="rounded-xl border border-[#ebedea] p-3 @md:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="tablist" aria-label="How to send" className="flex rounded-lg bg-[#f3f4f1] p-0.5">
            {([["one", "One client"], ["many", "Paste a list"]] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={mode === id} onClick={() => { setMode(id); setResults(null); setSendError(null); }}
                className={cx("h-8 rounded-md px-3 text-[12.5px] font-semibold transition", mode === id ? "bg-white text-[#1a201c] shadow-[0_1px_2px_rgba(26,32,28,0.1)]" : "text-[#616a64] hover:text-[#1a201c]")}>
                {label}
              </button>
            ))}
          </div>
          <span className={cx("text-[11.5px] tabular-nums", remaining <= 5 ? "font-semibold text-[#9a5b00]" : "text-[#7a827c]")}>
            {data ? `${remaining} of ${CLIENT_TASK_LIMITS.perDay} left today` : ""}
          </span>
        </div>

        {mode === "one" ? (
          <form noValidate className="mt-3 space-y-3" onSubmit={(event) => { event.preventDefault(); void sendOne(); }}>
            <div>
              <label htmlFor={`${uid}-email`} className="text-[12.5px] font-semibold text-[#1a201c]">Client&apos;s email</label>
              <input
                ref={emailRef} id={`${uid}-email`} type="email" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false}
                value={email} onChange={(e) => { setEmail(e.target.value); setResults(null); }} onBlur={() => email && setTouched(true)}
                placeholder="client@business.com" aria-invalid={!!(showEmailProblem && emailProblem)} aria-describedby={`${uid}-email-hint`}
                className={cx(fieldClass, "mt-1.5", fieldTone(showEmailProblem ? emailProblem : null))}
              />
              <p id={`${uid}-email-hint`} aria-live="polite" className={cx("mt-1 text-[12px] leading-5", showEmailProblem && emailProblem ? "text-[#b42318]" : "text-[#7a827c]")}>
                {showEmailProblem && emailProblem ? emailProblem
                  : typo ? (
                    <span className="text-[#8a5a12]">
                      Did you mean <span className="font-semibold">{typo}</span>?{" "}
                      <button type="button" onClick={() => { setEmail(typo); emailRef.current?.focus(); }} className="font-semibold text-[#1f6b3d] underline underline-offset-2">Use it</button>
                    </span>
                  )
                  : normalized && !emailProblem ? <span className="inline-flex items-center gap-1 text-[#1f6b3d]"><UiIcon.Check className="h-3 w-3" />Looks good</span>
                  : "The email the client signed up with."}
              </p>
            </div>

            {details ? (
              <div className="grid gap-3 @lg:grid-cols-2">
                <div>
                  <label htmlFor={`${uid}-name`} className="text-[12.5px] font-semibold text-[#1a201c]">Client or business name <span className="font-normal text-[#8a928c]">(optional)</span></label>
                  <input id={`${uid}-name`} value={name} maxLength={CLIENT_TASK_LIMITS.name} onChange={(e) => setName(e.target.value)} placeholder="Riya's Store" className={cx(fieldClass, "mt-1.5", fieldTone())} />
                </div>
                <div>
                  <label htmlFor={`${uid}-proof`} className="text-[12.5px] font-semibold text-[#1a201c]">Proof link <span className="font-normal text-[#8a928c]">(optional)</span></label>
                  <input id={`${uid}-proof`} type="url" inputMode="url" value={proof} maxLength={CLIENT_TASK_LIMITS.proof} onChange={(e) => setProof(e.target.value)} placeholder="https://drive.google.com/…" aria-invalid={!!proofProblem} className={cx(fieldClass, "mt-1.5", fieldTone(proofProblem))} />
                  <p className={cx("mt-1 text-[12px]", proofProblem ? "text-[#b42318]" : "text-[#7a827c]")}>{proofProblem ?? "A screenshot of the sign-up speeds up approval."}</p>
                </div>
                <div className="@lg:col-span-2">
                  <label htmlFor={`${uid}-note`} className="text-[12.5px] font-semibold text-[#1a201c]">Note for the team <span className="font-normal text-[#8a928c]">(optional)</span></label>
                  <textarea id={`${uid}-note`} value={note} maxLength={CLIENT_TASK_LIMITS.note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="Where you found them, when they signed up…" className={cx(fieldClass, "mt-1.5 h-auto min-h-[64px] resize-y py-2", fieldTone())} />
                </div>
              </div>
            ) : (
              <button type="button" onClick={() => setDetails(true)} className="text-[12.5px] font-semibold text-[#2b5d4a] underline-offset-2 hover:underline">
                + Add name, proof or a note <span className="font-normal text-[#7a827c]">(faster approval)</span>
              </button>
            )}

            <Rules company={gig.company} pay={pay} />
            <div className="flex flex-col-reverse gap-2 border-t border-[#f0f1ee] pt-3 @md:flex-row @md:items-center @md:justify-between">
              <p className="text-[11.5px] leading-5 text-[#7a827c]">You&apos;ll get an email once the team reviews it.</p>
              <Button type="submit" variant="primary" disabled={sending || !data || remaining <= 0} className="h-10 w-full shrink-0 @md:h-9 @md:w-auto">
                {sending ? <Spinner /> : null}
                {remaining <= 0 ? "Daily limit reached" : "Send for review"}
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-3 space-y-3">
            <div>
              <label htmlFor={`${uid}-paste`} className="text-[12.5px] font-semibold text-[#1a201c]">Client emails</label>
              <textarea
                id={`${uid}-paste`} value={paste} onChange={(e) => { setPaste(e.target.value); setResults(null); }} rows={5} spellCheck={false}
                placeholder={"One per line, or paste a column from a sheet\nriya@store.com\narjun@shop.in"}
                className={cx(fieldClass, "mt-1.5 h-auto min-h-[120px] resize-y py-2 font-mono text-[14px] sm:text-[13px]", fieldTone())}
              />
            </div>
            {paste.trim() ? (
              <div className="space-y-1.5" aria-live="polite">
                <div className="flex flex-wrap gap-1.5 text-[11.5px] font-semibold">
                  <span className="rounded-[999px] bg-[#ebf5ee] px-2 py-0.5 text-[#1f6b3d]">{fresh.length} new</span>
                  {already.length ? <span className="rounded-[999px] bg-[#f1f3f0] px-2 py-0.5 text-[#4b544e]">{already.length} already sent</span> : null}
                  {blocked.length ? <span title={blocked.join(", ")} className="rounded-[999px] bg-[#fdecea] px-2 py-0.5 text-[#b42318]">{blocked.length} not allowed</span> : null}
                  {parsed.invalid.length ? <span title={parsed.invalid.join(", ")} className="rounded-[999px] bg-[#fdecea] px-2 py-0.5 text-[#b42318]">{parsed.invalid.length} not an email</span> : null}
                  {fresh.length > batch.length ? <span className="rounded-[999px] bg-[#fff6e5] px-2 py-0.5 text-[#8a5a12]">{batch.length} go now, the rest after</span> : null}
                </div>
                {typos.length ? (
                  <p className="text-[12px] leading-5 text-[#8a5a12]">
                    {typos.length === 1 ? "1 email looks mistyped" : `${typos.length} emails look mistyped`}: {typos.slice(0, 2).map((e) => `${e} → ${suggestEmailFix(e)}`).join(", ")}{typos.length > 2 ? "…" : ""}{" "}
                    <button type="button" onClick={() => setPaste(parsed.emails.map((e) => suggestEmailFix(e) ?? e).join("\n"))} className="font-semibold text-[#1f6b3d] underline underline-offset-2">Fix {typos.length === 1 ? "it" : "all"}</button>
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="flex flex-col gap-2 @md:flex-row @md:items-center @md:justify-between">
              <p className="text-[11.5px] leading-5 text-[#7a827c]">Up to {CLIENT_TASK_LIMITS.batch} at a time. To add proof for a client, use &ldquo;One client&rdquo;.</p>
              <Button variant="primary" disabled={sending || !batch.length} onClick={() => void sendMany()} className="h-10 w-full @md:h-9 @md:w-auto">
                {sending ? <Spinner /> : null}
                {batch.length ? `Send ${batch.length} for review` : "Send for review"}
              </Button>
            </div>
          </div>
        )}

        {sendError ? <p role="alert" className="mt-3 rounded-lg bg-[#fdf2f1] px-3 py-2 text-[12.5px] text-[#8e1f1a]">{sendError}</p> : null}
        {results ? (
          <div role="status" className={cx("mt-3 rounded-lg px-3 py-2.5 text-[12.5px]", failed.length ? "bg-[#fff8e8] text-[#6b4a05]" : "bg-[#f1f8f3] text-[#1d5c36]")}>
            <p className="flex items-start gap-1.5 font-semibold">
              {okCount ? <UiIcon.Check className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : null}
              <span>
                {okCount ? `${okCount === 1 ? "Sent" : `${okCount} sent`} for review.` : "Nothing was sent."}
                {failed.length ? ` ${failed.length} couldn't be sent:` : ` You'll get an email once ${okCount === 1 ? "it's" : "they're"} reviewed${pay ? `, and ${pay} each when approved` : ""}.`}
              </span>
            </p>
            {failed.length ? (
              <ul className="mt-1 space-y-0.5">
                {failed.slice(0, 6).map((r) => <li key={r.email} className="[overflow-wrap:anywhere]"><span className="font-medium">{r.email}</span>: {r.error}</li>)}
                {failed.length > 6 ? <li>and {failed.length - 6} more.</li> : null}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>

      </div>

      {/* What was sent, and what happened to it. */}
      <div id={`${uid}-list`} className="@container min-w-0 scroll-mt-24 border-t border-[#ebedea] pt-4 @4xl:col-start-1 @4xl:row-start-2 @4xl:border-t-0 @4xl:pt-0">
        <div className="flex flex-col gap-2 @lg:flex-row @lg:items-center @lg:justify-between">
          <div role="tablist" aria-label="Filter clients" className="grid grid-cols-2 gap-1 @md:flex @md:flex-wrap">
            {([["all", "All"], ["Pending", "In review"], ["Approved", "Approved"], ["Rejected", "Not accepted"]] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={filter === id} onClick={() => { setFilter(id); setShown(PAGE); }}
                className={cx("inline-flex h-9 min-w-0 items-center justify-between gap-1.5 rounded-lg px-2.5 text-[12.5px] font-semibold transition @md:h-8 @md:justify-start", filter === id ? "bg-[#1f2b24] text-white" : "bg-[#f6f7f5] text-[#4b544e] hover:bg-[#eef0ed] @md:bg-transparent")}>
                {label}<span className={cx("rounded-[999px] px-1.5 text-[10.5px] tabular-nums", filter === id ? "bg-white/20" : "bg-[#eef0ed]")}>{counts[id]}</span>
              </button>
            ))}
          </div>
          {tasks.length > PAGE ? (
            <label className="relative block @lg:w-[220px]">
              <span className="sr-only">Search your clients</span>
              <UiIcon.Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8a928c]" />
              <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setShown(PAGE); }} placeholder="Search emails" className="h-8 w-full rounded-lg border border-[#e3e5e1] bg-[#fafbf9] pl-8 pr-2 text-[16px] outline-none focus:border-[#7fa58c] sm:text-[12.5px]" />
            </label>
          ) : null}
        </div>
        {filter !== "all" && counts[filter] ? <p className="mt-2 text-[12px] text-[#7a827c]">{STATUS[filter].hint}</p> : null}

        {!data ? (
          loadError ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#fdf2f1] px-3 py-2.5 text-[12.5px] text-[#8e1f1a]">
              {loadError}<Button size="sm" onClick={() => void load()}>Try again</Button>
            </div>
          ) : (
            <div className="mt-3 space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
          )
        ) : visible.length === 0 ? (
          <p className="mt-3 rounded-lg border border-dashed border-[#dfe2de] px-3.5 py-4 text-center text-[12.5px] text-[#7a827c]">
            {tasks.length === 0 ? "No clients sent yet. Each one you send shows up here with its review status." : needle ? "No client matches that search." : "No clients here yet."}
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-[#f0f1ee] overflow-hidden rounded-xl border border-[#ebedea]">
            {visible.slice(0, shown).map((task) => {
              const status = STATUS[task.status];
              const confirming = removing?.id === task.id;
              return (
                <li key={task.id} className="flex flex-wrap items-start gap-x-3 gap-y-2 px-3 py-2.5 @md:px-3.5">
                  <span className={cx("mt-1.5 h-2 w-2 shrink-0 rounded-[999px]", status.dot)} aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="min-w-0 truncate text-[13px] font-semibold text-[#1a201c]">{task.clientEmail}</span>
                      {task.clientName ? <span className="truncate text-[12px] text-[#7a827c]">{task.clientName}</span> : null}
                    </div>
                    {task.status === "Rejected" && task.reason ? <p className="mt-0.5 text-[12px] leading-5 text-[#8e1f1a] [overflow-wrap:anywhere]">{task.reason}</p> : null}
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-[#8a928c]">
                      <span>Sent {formatRelative(task.submittedAt)}{task.reviewedAt ? ` · reviewed ${formatRelative(task.reviewedAt)}` : ""}</span>
                      {task.status === "Pending" && !confirming ? (
                        <button type="button" onClick={() => setRemoving({ id: task.id, busy: false })} className="font-semibold text-[#616a64] underline-offset-2 hover:text-[#b42318] hover:underline">Remove</button>
                      ) : null}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span className={cx("rounded-[999px] px-2 py-0.5 text-[11px] font-semibold", status.chip)}>{status.label}</span>
                    {task.status === "Approved" && task.rewardINR ? <span className="text-[12px] font-semibold tabular-nums text-[#1f5131]">+{formatMoney(task.rewardINR)}</span> : null}
                  </div>
                  {confirming ? (
                    <div className="ml-5 flex basis-full flex-wrap items-center gap-2 rounded-lg bg-[#fdf6f5] px-2.5 py-1.5 text-[12px] text-[#8e1f1a]">
                      <span className="min-w-0 flex-1">{removing?.error ?? "Remove this client?"}</span>
                      <button type="button" onClick={() => setRemoving(null)} disabled={removing?.busy} className="font-semibold text-[#616a64] hover:text-[#1a201c]">Keep</button>
                      <button type="button" onClick={() => void remove(task.id)} disabled={removing?.busy} className="inline-flex items-center gap-1 rounded-md bg-[#b42318] px-2 py-1 font-semibold text-white hover:bg-[#9a1d14] disabled:opacity-60">
                        {removing?.busy ? "Removing…" : "Remove"}
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        {data && visible.length > shown ? (
          <button type="button" onClick={() => setShown((n) => n + 20)} className="mt-2 w-full rounded-lg py-2 text-[12.5px] font-semibold text-[#2b5d4a] hover:bg-[#f3f7f4]">
            Show {Math.min(20, visible.length - shown)} more of {visible.length - shown}
          </button>
        ) : null}
      </div>
      </div>
    </section>
  );
}

/** What counts as a paid client, folded so the form stays short. */
function Rules({ company, pay }: { company: string; pay: string | null }) {
  const paid = [
    `A new ${company} customer`,
    "Signed up with their own email",
    "Finished onboarding",
  ];
  const notPaid = [
    "Temporary or fake inboxes",
    "You, friends or other creators",
    `Existing ${company} customers`,
    "A client someone already sent",
  ];
  return (
    <details className="group rounded-lg border border-[#ebedea] bg-[#fafbf9] text-[12.5px] open:bg-white [&_summary::-webkit-details-marker]:hidden">
      <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 font-semibold text-[#3d4741] hover:text-[#1a201c] focus-visible:outline-2 focus-visible:outline-[#2e7d4f]">
        <span>What counts as a client?</span>
        <UiIcon.ChevronDown className="h-4 w-4 shrink-0 text-[#7a827c] transition-transform group-open:rotate-180" />
      </summary>
      <div className="grid gap-3 border-t border-[#f0f1ee] px-3 pb-3 pt-2.5 @lg:grid-cols-2 @lg:gap-6">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#1f6b3d]">Paid{pay ? ` · ${pay} each` : ""}</p>
          <ul className="mt-1.5 space-y-1.5">
            {paid.map((rule) => (
              <li key={rule} className="flex items-start gap-2 leading-5 text-[#3d4741]">
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[999px] bg-[#e3f1e7] text-[#1f6b3d]"><UiIcon.Check className="h-2.5 w-2.5" /></span>
                {rule}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#b42318]">Not paid</p>
          <ul className="mt-1.5 space-y-1.5">
            {notPaid.map((rule) => (
              <li key={rule} className="flex items-start gap-2 leading-5 text-[#3d4741]">
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-[999px] bg-[#fdecea] text-[11px] font-bold leading-none text-[#b42318]" aria-hidden="true">×</span>
                {rule}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </details>
  );
}
