"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { cx, getInitials } from "@/app/dashboard/dashboardUi";
import { studio } from "./brandUi";

type Props = {
  brandName: string | null;
  logoUrl?: string;
  email?: string | null;
  /** For a signed-in person without a brand yet: where their application stands. */
  applicationStatus?: "pending" | "approved" | "rejected" | null;
  /** Hide the trigger on phones (the public bar shows the account inside its menu, like the homepage). */
  hideOnPhone?: boolean;
  onProfile: () => void;
  onLaunch: () => void;
};

const ICONS = {
  profile: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0",
  launch: "M12 5v14M5 12h14",
  managed: "M12 3l2.4 4.9 5.4.8-3.9 3.8.9 5.4L12 15.4 7.2 17.9l.9-5.4L4.2 8.7l5.4-.8L12 3Z",
  help: "M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z",
  home: "M3 11 12 4l9 7M5 10v10h14V10",
  signout: "M15 17l5-5-5-5M20 12H9M12 20H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7",
} as const;

function Glyph({ d, className = "h-[18px] w-[18px]" }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

/** Initials for the avatar: the brand's, or the first letter of the signed-in email. */
export function accountInitials(brandName: string | null, email?: string | null) {
  if (brandName) return getInitials(brandName);
  const letter = (email ?? "").trim().charAt(0).toUpperCase();
  return letter || "";
}

/** Initials (or the brand logo) in a quiet tinted circle, with an optional status dot. */
export function Avatar({ brandName, logoUrl, email, size, dot }: { brandName: string | null; logoUrl?: string; email?: string | null; size: "sm" | "lg"; dot?: string }) {
  const box = size === "lg" ? "h-11 w-11 text-[14px]" : "h-8 w-8 text-[11.5px]";
  const initials = accountInitials(brandName, email);
  return (
    <span className="relative shrink-0 rounded-full">
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoUrl} alt="" className={cx(box, "block rounded-full bg-white object-cover ring-1 ring-[#e3e7e1]")} />
      ) : (
        <span className={cx(box, "grid place-items-center rounded-full bg-[#e5efe2] font-semibold text-[#14381f]")}>
          {initials || <Glyph d={ICONS.profile} className={size === "lg" ? "h-5 w-5" : "h-4 w-4"} />}
        </span>
      )}
      {dot ? <span aria-hidden className={cx("absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white", dot)} /> : null}
    </span>
  );
}

/** The account popover in Brand Studio's top bar. Closes on outside click, Escape, or choosing an item. */
export default function AccountMenu({ brandName, logoUrl, email, applicationStatus = null, hideOnPhone = false, onProfile, onLaunch }: Props) {
  const roleLabel = brandName ? "Brand"
    : applicationStatus === "pending" ? "In review"
      : applicationStatus === "approved" ? "Approved"
        : applicationStatus === "rejected" ? "Not approved"
          : "Applicant";
  const dot = brandName || applicationStatus === "approved" ? "bg-[#2f9e4f]" : applicationStatus === "rejected" ? "bg-[#ef4444]" : "bg-[#f59e0b]";
  const displayName = brandName ?? (email ? email.split("@")[0] : "Account");
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const items = [...(rootRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
        if (!items.length) return;
        event.preventDefault();
        const index = items.indexOf(document.activeElement as HTMLElement);
        const next = event.key === "ArrowDown" ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
        items[next]?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const choose = (action: () => void) => () => {
    setOpen(false);
    action();
  };

  const item = "group flex w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition hover:bg-[#f4f6f2] focus-visible:bg-[#f4f6f2] focus-visible:outline-none";
  const iconBox = "grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#f4f6f2] text-[#2f7d3a] ring-1 ring-[#0f2d24]/[0.05] transition group-hover:bg-white";

  return (
    <div ref={rootRef} className={cx("relative", hideOnPhone && "hidden sm:block")}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label="Account menu"
        title={brandName ?? email ?? "Account"}
        className={cx(
          "group inline-flex h-11 items-center gap-2 rounded-full border pl-1 pr-1 text-left backdrop-blur-md transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2f7d3a] xl:pr-2.5",
          open ? "border-[#2f7d3a] bg-white" : "border-[#0f2d24]/12 bg-white/70 hover:border-[#0f2d24]/25 hover:bg-white"
        )}
      >
        <Avatar brandName={brandName} logoUrl={logoUrl} email={email} size="sm" dot={dot} />
        <span className="hidden min-w-0 leading-tight xl:block">
          <span className="block max-w-[8.5rem] truncate text-[13.5px] font-bold text-[#0f2d24]">{displayName}</span>
          <span className="block text-[10px] font-bold uppercase tracking-[0.12em] text-[#6b8577]">{roleLabel}</span>
        </span>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" className={cx("hidden h-3.5 w-3.5 shrink-0 text-[#6b8577] transition-transform xl:block", open && "rotate-180")} aria-hidden>
          <path d="m5.5 8 4.5 4.5L14.5 8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>

      <div
        id={menuId}
        role="menu"
        aria-label="Account"
        hidden={!open}
        className={cx(
          "absolute right-0 top-[calc(100%+0.6rem)] z-50 w-[min(19rem,calc(100vw-1.5rem))] origin-top-right overflow-hidden rounded-[14px] border border-[#0f2d24]/[0.08] bg-white shadow-[0_28px_60px_-20px_rgba(15,45,36,0.35),0_8px_20px_-12px_rgba(15,45,36,0.2)]",
          open && studio.menuIn
        )}
      >
        {/* Header: who is signed in, on the hero's mint. */}
        <div className="relative overflow-hidden bg-[#f6f7f4] px-4 pb-4 pt-4">
          <div className="relative flex items-center gap-3">
            <Avatar brandName={brandName} logoUrl={logoUrl} email={email} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-semibold leading-tight text-[#111814]">{brandName ?? "Your account"}</div>
              {email ? <div className="truncate text-[12px] text-[#557063]">{email}</div> : null}
            </div>
          </div>
          <span
            className={cx(
              "relative mt-3 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold",
              brandName || applicationStatus === "approved" ? "bg-white/80 text-[#14381f] ring-1 ring-[#2f7d17]/15"
                : applicationStatus === "rejected" ? "bg-[#fde4e1] text-[#8e1f1a] ring-1 ring-[#d03b3b]/15"
                  : "bg-[#fdf0d2] text-[#6b4a05] ring-1 ring-[#d99a06]/20"
            )}
          >
            <span className={cx("h-1.5 w-1.5 rounded-full", brandName || applicationStatus === "approved" ? "bg-[#2f9e4f]" : applicationStatus === "rejected" ? "bg-[#d03b3b]" : "bg-[#d99a06]")} aria-hidden />
            {brandName ? "Brand account · Active"
              : applicationStatus === "pending" ? "Application under review"
                : applicationStatus === "approved" ? "Application approved"
                  : applicationStatus === "rejected" ? "Application not approved"
                    : "No brand application yet"}
          </span>
        </div>

        <div className="p-2">
          {brandName ? (
            <>
          <button type="button" role="menuitem" onClick={choose(onProfile)} className={item}>
            <span className={iconBox}><Glyph d={ICONS.profile} /></span>
            <span className="min-w-0">
              <span className="block text-[13.5px] font-bold text-[#0f2d24]">Brand profile</span>
              <span className="block text-[12px] text-[#557063]">Name, logo and budget creators see</span>
            </span>
          </button>
          <button type="button" role="menuitem" onClick={choose(onLaunch)} className={item}>
            <span className={iconBox}><Glyph d={ICONS.launch} /></span>
            <span className="min-w-0">
              <span className="block text-[13.5px] font-bold text-[#0f2d24]">Launch a campaign</span>
              <span className="block text-[12px] text-[#557063]">Brief, budget and creators in minutes</span>
            </span>
          </button>
            </>
          ) : null}
          <a role="menuitem" href="mailto:support@reelencer.com?subject=Managed%20creator%20campaign" onClick={() => setOpen(false)} className={item}>
            <span className={iconBox}><Glyph d={ICONS.managed} /></span>
            <span className="min-w-0">
              <span className="block text-[13.5px] font-bold text-[#0f2d24]">Get it fully managed</span>
              <span className="block text-[12px] text-[#557063]">Our team runs campaigns for you</span>
            </span>
          </a>
          <Link role="menuitem" href="/?view=brand" onClick={() => setOpen(false)} className={item}>
            <span className={iconBox}><Glyph d={ICONS.home} /></span>
            <span className="min-w-0">
              <span className="block text-[13.5px] font-bold text-[#0f2d24]">Reelencer for brands</span>
              <span className="block text-[12px] text-[#557063]">How it works, pricing and FAQ</span>
            </span>
          </Link>
        </div>

        <div className="border-t border-[#0f2d24]/[0.07] p-2">
          <Link role="menuitem" href="/logout" onClick={() => setOpen(false)} className="group flex w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-[13.5px] font-bold text-[#b42318] transition hover:bg-[#fdf2f1] focus-visible:bg-[#fdf2f1] focus-visible:outline-none">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#fdf2f1] ring-1 ring-[#b42318]/10"><Glyph d={ICONS.signout} /></span>
            Sign out
          </Link>
        </div>
      </div>
    </div>
  );
}
