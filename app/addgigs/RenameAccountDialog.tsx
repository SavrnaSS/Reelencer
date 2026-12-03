"use client";

import { useEffect, useRef, useState } from "react";
import { apiFetch as fetch } from "@/lib/api/client";
import type { LinkedSocialAccount } from "@/lib/socialAnalytics";
import { ConfirmDialog, ICONS, Icon, Spinner, fieldClass } from "./adminUi";

// The team's fallback when a rename can't be followed automatically. It looks for the new name through the
// account's own reels as soon as it opens, checks whatever is typed, and only asks the reviewer to vouch for the
// account when the platform can't prove it by ID.

type Check = { handle: string; identity: "match" | "new" | "mismatch" | "unknown"; problem?: string; suggested?: string };

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/admin/social-accounts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const payload = await res.json().catch(() => null);
  if (!res.ok) throw new Error(payload?.error || "The change couldn't be saved.");
  return payload as T;
}

const IDENTITY: Record<Check["identity"], { tone: string; icon: string; text: (handle: string) => string }> = {
  match: { tone: "bg-[#ebf5ee] text-[#1d5c36]", icon: ICONS.check, text: (h) => `@${h} has the linked account's ID. It's the same account.` },
  new: { tone: "bg-[#f1f8f3] text-[#1d5c36]", icon: ICONS.id, text: (h) => `@${h} exists. Its ID will be recorded so future renames are followed automatically.` },
  unknown: { tone: "bg-[#fff8e8] text-[#6b4a05]", icon: ICONS.alert, text: (h) => `The platform didn't show @${h}'s ID. Open the profile and confirm it's the same account.` },
  mismatch: { tone: "bg-[#fdf2f1] text-[#8e1f1a]", icon: ICONS.x, text: (h) => `@${h} is a different account.` },
};

export default function RenameAccountDialog({ account, onCancel, onRenamed }: {
  account: LinkedSocialAccount;
  onCancel: () => void;
  onRenamed: (next: LinkedSocialAccount) => void;
}) {
  const [input, setInput] = useState("");
  const [check, setCheck] = useState<Check | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [suggested, setSuggested] = useState<string | null>(null);
  const [looking, setLooking] = useState(true);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const youtube = /youtube|\byt\b|shorts/i.test(account.platform);

  // Opening: follow the account's own reels or channel to the name it uses now.
  useEffect(() => {
    let live = true;
    post<{ check: Check }>({ action: "rename_check", accountId: account.id, handle: "" })
      .then(({ check }) => { if (live && check.suggested) setSuggested(check.suggested); })
      .catch(() => undefined)
      .finally(() => { if (live) setLooking(false); });
    return () => { live = false; };
  }, [account.id]);

  // Typing: check the name once the reviewer pauses; a newer check replaces an older one.
  useEffect(() => {
    const value = input.trim();
    setCheck(null);
    setCheckError(null);
    setConfirmed(false);
    if (!value) { setChecking(false); return; }
    setChecking(true);
    let live = true;
    const timer = window.setTimeout(() => {
      post<{ check: Check }>({ action: "rename_check", accountId: account.id, handle: value })
        .then(({ check }) => { if (live) setCheck(check); })
        .catch((error) => { if (live) setCheckError(error instanceof Error ? error.message : "Couldn't check this username."); })
        .finally(() => { if (live) setChecking(false); });
    }, 600);
    return () => { live = false; window.clearTimeout(timer); };
  }, [input, account.id]);

  const proven = check?.identity === "match" || check?.identity === "new";
  const ready = !!check && !check.problem && !checking && (proven || confirmed);
  const save = async () => {
    if (!check || !ready) return;
    setSaving(true);
    setSaveError(null);
    try {
      const { account: next } = await post<{ account: LinkedSocialAccount }>({ action: "rename_account", accountId: account.id, handle: check.handle, sameAccountConfirmed: true });
      onRenamed(next);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "The username couldn't be updated.");
    } finally {
      setSaving(false);
    }
  };
  const status = check ? (check.problem ? { tone: IDENTITY.mismatch.tone, icon: ICONS.x, text: check.problem } : { tone: IDENTITY[check.identity].tone, icon: IDENTITY[check.identity].icon, text: IDENTITY[check.identity].text(check.handle) }) : null;
  const profileUrl = check ? (youtube ? `https://www.youtube.com/@${check.handle}` : `https://www.instagram.com/${check.handle}/`) : null;

  return (
    <ConfirmDialog
      wide
      title={`New username for @${account.handle}`}
      body={<>Reels, earnings and history stay on this account, and @{account.handle} stays reserved to this creator.</>}
      confirmLabel={check && !check.problem ? `Move to @${check.handle}` : "Update username"}
      icon={ICONS.refresh}
      busy={saving}
      confirmDisabled={!ready}
      onCancel={onCancel}
      onConfirm={() => void save()}
      footerHint={!input.trim() ? "Enter the new username" : checking ? "Checking…" : check?.problem ? "Use a different username" : check && !proven && !confirmed ? "Confirm it's the same account" : null}
    >
      <div className="mt-4 rounded-xl border border-[#e3e8e2] bg-[#fafbf9] px-3 py-2.5 text-[12.5px]">
        {looking ? (
          <span className="flex items-center gap-2 text-[#616a64]"><Spinner />Looking for this account through its own {youtube ? "channel" : "reels"}…</span>
        ) : suggested ? (
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[#1d5c36]">
            <Icon d={ICONS.check} className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1">Its {youtube ? "channel" : "reels"} now show <span className="font-semibold">@{suggested}</span>.</span>
            {input.trim().toLowerCase() !== suggested ? (
              <button type="button" onClick={() => { setInput(suggested); inputRef.current?.focus(); }} className="rounded-md bg-[#1f6b3d] px-2.5 py-1 text-[12px] font-semibold text-white hover:bg-[#185a33]">Use @{suggested}</button>
            ) : null}
          </span>
        ) : (
          <span className="flex items-start gap-2 text-[#616a64]"><Icon d={ICONS.search} className="mt-0.5 h-4 w-4 shrink-0" />No new name found automatically. Ask the creator, or check the profile&apos;s reels.</span>
        )}
      </div>

      <label className="mt-4 block text-[12.5px] font-semibold text-[#1a201c]" htmlFor="rename-handle">New username or profile link</label>
      <input
        ref={inputRef} id="rename-handle" autoFocus autoCapitalize="none" autoComplete="off" spellCheck={false}
        value={input} onChange={(e) => { setInput(e.target.value); setSaveError(null); }}
        onKeyDown={(e) => { if (e.key === "Enter" && ready) void save(); }}
        placeholder={youtube ? "@newhandle or channel link" : "new.username or profile link"}
        className={`${fieldClass} mt-1 h-11 text-[16px] sm:h-10 sm:text-[14px]`}
      />

      <div aria-live="polite" className="mt-2 min-h-[20px]">
        {checking ? <p className="flex items-center gap-2 text-[12px] text-[#7a827c]"><Spinner />Checking the profile…</p> : null}
        {checkError ? <p className="text-[12px] text-[#b42318]">{checkError}</p> : null}
        {status ? (
          <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-[12.5px] leading-5 ${status.tone}`}>
            <Icon d={status.icon} className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {status.text}{" "}
              {profileUrl ? <a href={profileUrl} target="_blank" rel="noreferrer" className="whitespace-nowrap font-semibold underline underline-offset-2">Open profile</a> : null}
            </span>
          </div>
        ) : null}
      </div>

      {check && !check.problem && !proven ? (
        <label className="mt-3 flex items-start gap-2 rounded-lg border border-[#ecdcb4] bg-[#fffdf6] px-3 py-2.5 text-[12.5px] leading-5 text-[#4b544e]">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#1f6b3d]" />
          I opened @{check.handle} and it&apos;s the same account: the same reels and followers.
        </label>
      ) : null}
      {saveError ? <p role="alert" className="mt-3 rounded-lg bg-[#fdf2f1] px-3 py-2 text-[12.5px] text-[#8e1f1a]">{saveError}</p> : null}
    </ConfirmDialog>
  );
}
