"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { apiFetch } from "@/lib/api/client";
import { supabase } from "@/lib/supabaseClient";
import {
  clearApplicationToken, clearBrandIntent, readApplicationToken, readKnownBrand, rememberKnownBrand, saveApplicationToken, subscribeKnownBrand,
} from "@/lib/brandIntent";
import { BrandLogo } from "@/app/_components/BrandLogo";
import { Button, cx } from "@/app/dashboard/dashboardUi";
import type { CampaignView } from "@/lib/api/brandCampaigns";
import { LimeButton, studio, type ApplicationStatusView, type BrandDashboardData } from "./brandUi";
import { demoBrandDashboard } from "./brandDemo";
import BrandOnboarding from "./BrandOnboarding";
import BrandApplication from "./BrandApplication";
import ApplicationStatus from "./ApplicationStatus";
import AccountMenu, { Avatar } from "./AccountMenu";
import BrandOverview from "./BrandOverview";
import CampaignList from "./CampaignList";
import CampaignBuilder from "./CampaignBuilder";
import CampaignDetail from "./CampaignDetail";
import GettingStarted from "./GettingStarted";
import { CommandPalette, ShortcutsDialog, brandCommands } from "./CommandPalette";
import { ToastProvider } from "./toast";
import { templateInput } from "@/lib/brandCampaigns";

type View = "overview" | "campaigns" | "new" | "campaign" | "edit" | "settings";


/** Local preview with synthetic data; never available in production builds. */
const previewAllowed = process.env.NODE_ENV !== "production";

export default function BrandStudio() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams() ?? new URLSearchParams();
  const preview = previewAllowed && params.get("preview") === "1";
  const previewOnboarding = preview && params.get("onboarding") === "1";
  // `&applied=pending|approved|rejected` previews the application status screen.
  const previewApplied = preview ? params.get("applied") : null;
  // `&signedin=1` previews an applicant who is signed in (account menu instead of Log in).
  const previewSignedIn = preview && params.get("signedin") === "1";
  const previewFresh = preview ? params.get("fresh") : null;
  const view = (params.get("view") as View | null) ?? (params.get("campaign") ? "campaign" : "overview");
  const campaignId = params.get("campaign");
  const template = params.get("template");
  // Back from Payoneer (?payment=return|cancelled), or the approval email's "Pay and go live" link (?pay=1).
  const paymentReturn = params.get("payment");

  const [data, setData] = useState<BrandDashboardData | null>(null);
  const [email, setEmail] = useState<string | null>(null);
  // null until the session has been checked, so the top bar never shows "Sign in" and then swaps to an avatar.
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [checking, setChecking] = useState(false);
  // "Apply again" after a rejection shows the form instead of the old status.
  const [reapplying, setReapplying] = useState(false);
  // Last visit's brand on this device: decides whether the loading screen shows brand navigation. Server render: none.
  const knownBrand = useSyncExternalStore(subscribeKnownBrand, readKnownBrand, () => null);
  const loadingBrand = preview ? (previewOnboarding || previewApplied ? null : "Lumi Naturals") : knownBrand;
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState(30);

  const go = useCallback((next: View, id?: string, template?: string) => {
    const search = new URLSearchParams();
    if (preview) search.set("preview", "1");
    if (next !== "overview" && next !== "campaign") search.set("view", next);
    if (id) search.set("campaign", id);
    if (template) search.set("template", template);
    router.push(`${pathname}${search.size ? `?${search}` : ""}`, { scroll: true });
  }, [pathname, preview, router]);

  /** Status of the application submitted on this device (from its emailed link or local storage). */
  const applicationFromToken = useCallback(async (): Promise<ApplicationStatusView | null> => {
    const token = readApplicationToken();
    if (!token) return null;
    const response = await fetch(`/api/brand/applications?token=${encodeURIComponent(token)}`, { cache: "no-store" }).catch(() => null);
    if (response?.status === 404) { clearApplicationToken(); return null; }
    const body = await response?.json().catch(() => null);
    return (body?.application as ApplicationStatusView | undefined) ?? null;
  }, []);

  const load = useCallback(async () => {
    if (preview) {
      setEmail("team@lumi.example");
      setSignedIn(previewSignedIn || (!previewOnboarding && !previewApplied));
      const demo = demoBrandDashboard();
      if (previewOnboarding || previewApplied) {
        const status = previewApplied === "approved" || previewApplied === "rejected" ? previewApplied : "pending";
        const application: ApplicationStatusView | null = previewApplied ? {
          id: "preview", status, companyName: "Lumi Naturals", contactName: "Riya Shah", email: "riya@lumi.example",
          submittedAt: new Date(Date.now() - 3_600_000).toISOString(), reviewedAt: status === "pending" ? null : new Date().toISOString(),
          reviewNote: status === "rejected" ? "We couldn't verify the brand's website. Add a live website and apply again." : "",
          hasCampaign: true, campaignTitle: "Glow Serum launch",
        } : null;
        setData({ ...demo, brand: null, campaigns: [], application });
      } else if (previewFresh) {
        // `&fresh=1`: an approved brand with no campaigns; `&fresh=review`: its first campaign is in review.
        // `&fresh=draft` / `&fresh=changes`: an unfinished draft, or a campaign sent back with changes requested.
        const wanted = { review: "in_review", draft: "draft", changes: "changes_requested", payment: "in_review" }[previewFresh as "review" | "draft" | "changes" | "payment"];
        // `&fresh=payment`: approved by the team and waiting for payment.
        const picked = wanted ? demo.campaigns.filter((c) => c.status === wanted) : [];
        const campaigns = previewFresh === "payment" ? picked.map((c) => ({ ...c, status: "awaiting_payment" as const, approvedAt: new Date(Date.now() - 2 * 3_600_000).toISOString() })) : picked;
        setData({ ...demo, campaigns, portfolio: null, attention: [] });
      } else setData(demo);
      return;
    }
    // A status link from the receipt email: keep its token on this device and take it out of the address bar.
    const fromLink = /(?:^|&)application=([A-Za-z0-9_-]{20,64})/.exec(window.location.hash.slice(1))?.[1];
    if (fromLink) {
      saveApplicationToken(fromLink);
      window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    }
    const session = await supabase.auth.getSession().catch(() => null);
    try {
      if (!session?.data.session) {
        // No account needed to apply: visitors see the application, or where theirs stands.
        setSignedIn(false);
        setEmail(null);
        setData({ brand: null, campaigns: [], portfolio: null, attention: [], application: await applicationFromToken() });
        setError(null);
        return;
      }
      setSignedIn(true);
      setEmail(session.data.session.user.email ?? null);
      const response = await apiFetch(`/api/brand?days=${days}`);
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "Brand Studio couldn't load. Try again.");
      const dashboard = body as BrandDashboardData;
      if (!dashboard.brand && !dashboard.application) dashboard.application = await applicationFromToken();
      setData(dashboard);
      setError(null);
      rememberKnownBrand(dashboard.brand?.companyName ?? null);
      if (dashboard.brand) { clearBrandIntent(); clearApplicationToken(); }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Brand Studio couldn't load. Try again.");
    }
  }, [applicationFromToken, days, preview, previewApplied, previewFresh, previewOnboarding, previewSignedIn]);

  // While an application is under review, check again every minute the page is visible, so approval shows up
  // without a manual refresh.
  const pendingApplication = !preview && !data?.brand && data?.application?.status === "pending";
  useEffect(() => {
    if (!pendingApplication) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [load, pendingApplication]);

  const refreshApplication = useCallback(async () => {
    setChecking(true);
    try { await load(); } finally { setChecking(false); }
  }, [load]);

  useEffect(() => { void load(); }, [load]);

  /** Keeps the list current after a builder save or a status change without a full reload. */
  const upsertCampaign = useCallback((campaign: CampaignView) => {
    setData((current) => current ? { ...current, campaigns: [campaign, ...current.campaigns.filter((c) => c.id !== campaign.id)] } : current);
    void load();
  }, [load]);

  const campaign = useMemo(() => data?.campaigns.find((c) => c.id === campaignId) ?? null, [data, campaignId]);

  // Power-user layer for approved brands: ⌘K command menu and single-key shortcuts.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const isBrand = !!data?.brand;
  const commands = useMemo(() => brandCommands({
    campaigns: data?.campaigns ?? [],
    go: (next) => go(next),
    open: (id) => go("campaign", id),
    template: (id) => go("new", undefined, id),
    showShortcuts: () => setShortcutsOpen(true),
  }), [data?.campaigns, go]);
  useEffect(() => {
    if (!isBrand) return;
    let pendingG = 0;
    const typing = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.getAttribute("role") === "combobox");
    };
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey || typing(event.target) || paletteOpen || shortcutsOpen) return;
      const key = event.key.toLowerCase();
      if (pendingG && Date.now() - pendingG < 1200) {
        pendingG = 0;
        if (key === "o") { event.preventDefault(); go("overview"); }
        else if (key === "c") { event.preventDefault(); go("campaigns"); }
        else if (key === "p") { event.preventDefault(); go("settings"); }
        return;
      }
      if (key === "g") { pendingG = Date.now(); return; }
      if (key === "n") { event.preventDefault(); go("new"); return; }
      if (event.key === "?") { event.preventDefault(); setShortcutsOpen(true); return; }
      if (key === "/") {
        const search = document.querySelector<HTMLInputElement>("[data-brand-search]");
        event.preventDefault();
        if (search) search.focus(); else setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, isBrand, paletteOpen, shortcutsOpen]);

  if (error && !data) {
    return (
      <Shell email={email} signedIn={signedIn} brandName={loadingBrand} active="overview" onNavigate={go} preview={preview}>
        <div className="mx-auto max-w-md rounded-[14px] border border-[#f1c9c4] bg-white/90 p-6 text-center">
          <p className="text-[14px] font-semibold text-[#8e1f1a]">{error}</p>
          <Button className="mt-4" onClick={() => void load()}>Try again</Button>
        </div>
      </Shell>
    );
  }

  if (!data) {
    return (
      <Shell email={email} signedIn={signedIn} brandName={loadingBrand} active={loadingBrand ? navActiveFor(view) : "settings"} onNavigate={go} preview={preview}>
        {loadingBrand ? <DashboardLoading /> : <StudioLoading />}
      </Shell>
    );
  }

  if (!data.brand) {
    const application = reapplying ? null : data.application ?? null;
    return (
      <Shell email={email} signedIn={signedIn} brandName={null} applicationStatus={application?.status ?? null} active="settings" onNavigate={go} preview={preview}>
        <BrandOnboarding
          existing={null}
          preview={preview}
          onSaved={() => undefined}
          applyPanel={application ? (
            <ApplicationStatus
              application={application}
              preview={preview}
              signedIn={!!signedIn}
              refreshing={checking}
              onRefresh={() => void refreshApplication()}
              onApplyAgain={() => { clearApplicationToken(); setReapplying(true); }}
            />
          ) : (
            <BrandApplication
              prefillEmail={email}
              preview={preview}
              onSubmitted={(status) => {
                setReapplying(false);
                setData((current) => current ? { ...current, application: status } : current);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
            />
          )}
        />
      </Shell>
    );
  }

  if (view === "settings") {
    return (
      <Shell email={email} signedIn={signedIn} brandName={data.brand.companyName} logoUrl={data.brand.logoUrl} active="settings" onNavigate={go} preview={preview}>
        <BrandOnboarding
          existing={data.brand}
          preview={preview}
          onSaved={(brand) => { setData((current) => current ? { ...current, brand } : current); void load(); }}
        />
      </Shell>
    );
  }

  const navActive = navActiveFor(view);
  // Until a campaign has gone live, the overview guides the brand to launch one instead of showing zeros.
  const hasLaunched = data.campaigns.some((c) => c.status === "live" || c.status === "paused" || c.status === "completed");
  return (
    <Shell email={email} signedIn={signedIn} brandName={data.brand.companyName} logoUrl={data.brand.logoUrl} active={navActive} onNavigate={go} preview={preview}>
      {paletteOpen ? <CommandPalette open onClose={() => setPaletteOpen(false)} commands={commands} /> : null}
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      {view === "overview" && (hasLaunched ? (
        <BrandOverview data={data} days={days} onDays={setDays} onOpen={(id) => go("campaign", id)} onLaunch={() => go("new")} onAll={() => go("campaigns")} />
      ) : (
        <GettingStarted data={data} onTemplate={(id) => go("new", undefined, id)} onScratch={() => go("new")} onOpen={(id) => go("campaign", id)} onEdit={(id) => go("edit", id)} />
      ))}
      {view === "campaigns" && <CampaignList campaigns={data.campaigns} onOpen={(id) => go("campaign", id)} onLaunch={() => go("new")} />}
      {view === "new" && <CampaignBuilder key={`new-${template ?? ""}`} brand={data.brand} preview={preview} initial={templateInput(template)} onCancel={() => go("campaigns")} onSaved={(c) => { upsertCampaign(c); go("campaign", c.id); }} />}
      {view === "edit" && campaign && <CampaignBuilder key={campaign.id} brand={data.brand} preview={preview} existing={campaign} onCancel={() => go("campaign", campaign.id)} onSaved={(c) => { upsertCampaign(c); go("campaign", c.id); }} />}
      {view === "campaign" && campaign && (
        <CampaignDetail
          key={campaign.id}
          campaign={campaign}
          brand={data.brand}
          paymentReturn={paymentReturn}
          preview={preview}
          onBack={() => go("campaigns")}
          onEdit={() => go("edit", campaign.id)}
          onChanged={(c) => { if (c) upsertCampaign(c); else void load(); }}
          onDeleted={() => { setData((current) => current ? { ...current, campaigns: current.campaigns.filter((c) => c.id !== campaign.id) } : current); go("campaigns"); }}
          onOpenCampaign={(id) => go("campaign", id)}
        />
      )}
      {(view === "campaign" || view === "edit") && !campaign && (
        <div className="rounded-xl border border-[#e3e5e1] bg-white p-8 text-center">
          <p className="text-[14px] font-semibold text-[#1a201c]">This campaign isn&apos;t available.</p>
          <Button className="mt-4" onClick={() => go("campaigns")}>Back to campaigns</Button>
        </div>
      )}
    </Shell>
  );
}

function navActiveFor(view: View) {
  return view === "campaign" || view === "edit" ? "campaigns" : view;
}

/** Loading a returning brand: the overview's shape in shimmering glass, so nothing jumps when data arrives. */
function DashboardLoading() {
  const block = (className: string) => <div className={cx(studio.shimmer, className)} />;
  return (
    <div className="space-y-5 sm:space-y-6" role="status" aria-label="Loading your campaigns">
      <div className="space-y-3">
        {block("h-6 w-40 rounded-full")}
        {block("h-9 w-72 max-w-full rounded-xl")}
      </div>
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => <div key={i}>{block("h-[104px] rounded-[14px] sm:h-[112px] ")}</div>)}
      </div>
      <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
        {block("h-[300px] rounded-[14px] sm:h-[360px]")}
        {block("hidden h-[360px] rounded-[14px] xl:block")}
      </div>
      <span className="sr-only">Loading your campaigns…</span>
    </div>
  );
}

/** Loading before we know who this is: a calm branded wait, with no navigation that might disappear. */
export function StudioLoading() {
  return (
    <div className="grid min-h-[55vh] place-items-center" role="status" aria-live="polite">
      <div className="flex flex-col items-center text-center">
        <span className="relative grid h-16 w-16 place-items-center">
          <span className="relative grid h-16 w-16 place-items-center rounded-full bg-white/90 ring-1 ring-[#0f2d24]/[0.06]">
            <BrandLogo className="h-9 w-9" sizes="36px" />
          </span>
        </span>
        <p className="mt-5 text-[17px] font-semibold text-[#111814]">Opening Brand Studio</p>
        <p className="mt-1 text-[13px] text-[#557063]">Getting your campaigns ready…</p>
      </div>
    </div>
  );
}

const TABS: Array<{ id: "overview" | "campaigns" | "settings"; label: string; short: string }> = [
  { id: "overview", label: "Overview", short: "Overview" },
  { id: "campaigns", label: "Campaigns", short: "Campaigns" },
  { id: "settings", label: "Brand profile", short: "Profile" },
];

/** The hero's audience switch, as page navigation: equal tabs with a lime pill that glides to the active one. */
function TabSwitch({ active, onNavigate, className }: { active: string; onNavigate: (view: View) => void; className?: string }) {
  const index = Math.max(0, TABS.findIndex((t) => t.id === active));
  const highlighted = TABS.some((t) => t.id === active);
  return (
    <nav aria-label="Brand Studio" className={cx("relative shrink-0 grid grid-cols-[repeat(3,minmax(max-content,1fr))] rounded-[10px] bg-[#eceee9] p-1", className)}>
      <span
        aria-hidden
        className={cx(
          "absolute bottom-1 left-1 top-1 w-[calc((100%-0.5rem)/3)] rounded-[7px] bg-white shadow-[0_1px_2px_rgba(16,28,20,0.12)] transition-[transform,opacity] duration-300 ease-out motion-reduce:transition-none",
          highlighted ? "opacity-100" : "opacity-0"
        )}
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      {TABS.map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onNavigate(tab.id)}
          aria-current={active === tab.id ? "page" : undefined}
          className={cx(
            "relative z-10 inline-flex h-8 min-w-0 items-center justify-center whitespace-nowrap rounded-[7px] px-2 text-[13px] font-semibold transition-colors sm:px-4",
            active === tab.id ? "text-[#111814]" : "text-[#5f6b64] hover:text-[#111814]"
          )}
        >
          <span className="sm:hidden">{tab.short}</span>
          <span className="hidden sm:inline">{tab.label}</span>
        </button>
      ))}
    </nav>
  );
}

const BAR_ICONS = {
  overview: "M4 13h6V4H4v9Zm0 7h6v-4H4v4Zm10 0h6v-9h-6v9Zm0-16v4h6V4h-6Z",
  campaigns: "M4 6h16M4 12h16M4 18h10",
  settings: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0",
} as const;

/** Phones: an app-style tab bar within thumb reach, with Launch raised in the middle. */
function BottomBar({ active, onNavigate }: { active: string; onNavigate: (view: View) => void }) {
  const item = (id: "overview" | "campaigns" | "settings", label: string) => {
    const on = active === id;
    return (
      <button
        type="button"
        onClick={() => onNavigate(id)}
        aria-current={on ? "page" : undefined}
        className={cx("relative flex min-w-0 flex-1 flex-col items-center justify-center gap-1 pb-1 pt-2 text-[11px] font-bold transition-colors active:scale-95", on ? "text-[#14381f]" : "text-[#6b7770]")}
      >
        <span className={cx("grid h-7 w-12 place-items-center rounded-full transition", on && "bg-[#e5f1e1]")}>
          <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={BAR_ICONS[id]} /></svg>
        </span>
        {label}
      </button>
    );
  };
  return (
    <nav aria-label="Brand Studio" className={cx(studio.nav, "fixed inset-x-0 bottom-0 z-30 border-t border-[#0f2d24]/[0.07] pb-[env(safe-area-inset-bottom)] lg:hidden")}>
      <div className="mx-auto flex max-w-md items-end px-2">
        {item("overview", "Overview")}
        {item("campaigns", "Campaigns")}
        <div className="flex flex-1 flex-col items-center pb-1">
          <button
            type="button"
            onClick={() => onNavigate("new")}
            aria-label="Launch campaign"
            aria-current={active === "new" ? "page" : undefined}
            className={cx(studio.lime, "-mt-5 grid h-12 w-12 place-items-center rounded-full ring-4 ring-[#f6f7f4] transition active:scale-95")}
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M12 5v14M5 12h14" /></svg>
          </button>
          <span className={cx("mt-1 text-[11px] font-bold", active === "new" ? "text-[#0f2d24]" : "text-[#6b8577]")}>Launch</span>
        </div>
        {item("settings", "Profile")}
        <a href="mailto:support@reelencer.com?subject=Managed%20creator%20campaign" className="flex min-w-0 flex-1 flex-col items-center justify-center gap-1 pb-1 pt-2 text-[11px] font-bold text-[#6b8577] active:scale-95">
          <span className="grid h-7 w-12 place-items-center rounded-full">
            <svg viewBox="0 0 24 24" className="h-[18px] w-[18px]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z" /></svg>
          </span>
          Help
        </a>
      </div>
    </nav>
  );
}

const PUBLIC_LINKS = [
  { href: "#how-it-works", label: "How it works" },
  { href: "#why-reelencer", label: "Why Reelencer" },
  { href: "/?view=creator", label: "For creators" },
  { href: "/#resources", label: "FAQ" },
] as const;

/** Smooth-scrolls to an on-page section; other links navigate normally. */
function followLink(event: React.MouseEvent<HTMLAnchorElement>, href: string, after?: () => void) {
  after?.();
  if (!href.startsWith("#")) return;
  const target = document.querySelector(href);
  if (!target) return;
  event.preventDefault();
  target.scrollIntoView({ behavior: "smooth", block: "start" });
}

function scrollToApplication() {
  const card = document.getElementById("brand-application") ?? document.querySelector("[aria-live=polite][role=status]");
  card?.scrollIntoView({ behavior: "smooth", block: "center" });
  window.setTimeout(() => (document.getElementById("a-company") as HTMLInputElement | null)?.focus({ preventScroll: true }), 450);
}

/** The homepage hero's lime call to action: icon, label, and the dark arrow badge. */
function ApplyPill({ label, onClick, className }: { label: string; onClick: () => void; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        "group inline-flex h-11 items-center gap-2 rounded-full bg-[linear-gradient(180deg,#a5ec78,#86d957)] py-1.5 pl-4 pr-1.5 text-[14px] font-extrabold text-[#0b1914] shadow-[0_10px_24px_-6px_rgba(143,224,95,0.55),inset_0_1px_0_rgba(255,255,255,0.45)] ring-1 ring-[#6fc447]/40 transition hover:-translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2f7d17]",
        className
      )}
    >
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinejoin="round" strokeLinecap="round" className="hidden h-[1.05rem] w-[1.05rem] md:block" aria-hidden>
        <path d="M10 2.5v3M10 14.5v3M2.5 10h3M14.5 10h3M4.7 4.7l2.1 2.1M13.2 13.2l2.1 2.1M4.7 15.3l2.1-2.1M13.2 6.8l2.1-2.1" />
      </svg>
      {label}
      <span className="relative grid h-8 w-8 shrink-0 place-items-center overflow-hidden rounded-full bg-[#0b1914] text-[#a5ec78]" aria-hidden>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 transition-transform duration-300 group-hover:translate-x-6 group-hover:-translate-y-6">
          <path d="M5.5 14.5 14.5 5.5M7.5 5.5h7v7" />
        </svg>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="absolute h-4 w-4 -translate-x-6 translate-y-6 transition-transform duration-300 group-hover:translate-x-0 group-hover:translate-y-0">
          <path d="M5.5 14.5 14.5 5.5M7.5 5.5h7v7" />
        </svg>
      </span>
    </button>
  );
}

/** Visitors and applicants: the homepage nav pattern (section links, Log in, Apply now, phone menu). */
function PublicNav({ signedIn, email, applicationStatus }: { signedIn: boolean | null; email: string | null; applicationStatus: ApplicationStatusView["status"] | null }) {
  const [open, setOpen] = useState(false);
  const applyLabel = applicationStatus ? "Track application" : "Apply now";
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <>
      <nav aria-label="Brand Studio" className="relative hidden items-center gap-0.5 rounded-full border border-[#0f2d24]/10 bg-white/60 p-1 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)] backdrop-blur-md lg:flex">
        {PUBLIC_LINKS.map((link) => (
          <a
            key={link.label}
            href={link.href}
            onClick={(event) => followLink(event, link.href)}
            className="whitespace-nowrap rounded-full px-3.5 py-2 text-[14px] font-semibold text-[#3c5447] transition-colors hover:bg-[#0f2d24]/[0.05] hover:text-[#0f2d24] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2f7d3a] xl:px-4"
          >
            {link.label}
          </a>
        ))}
      </nav>

      <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
        {signedIn === null ? (
          <span className={cx(studio.shimmer, "hidden h-11 w-44 rounded-full sm:block")} aria-hidden />
        ) : (
          <>
            {signedIn ? (
              <AccountMenu brandName={null} email={email} applicationStatus={applicationStatus} hideOnPhone onProfile={() => undefined} onLaunch={() => undefined} />
            ) : (
              <Link href={`/login?next=${encodeURIComponent("/brand")}`} className="hidden h-11 items-center rounded-full px-4 text-[14px] font-semibold text-[#3c5447] transition hover:bg-[#0f2d24]/[0.05] hover:text-[#0f2d24] sm:inline-flex">
                Log in
              </Link>
            )}
            {/* Phones get Apply in the menu. */}
            <span className="hidden sm:inline-flex">
              <ApplyPill label={applyLabel} onClick={scrollToApplication} />
            </span>
          </>
        )}
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-[#0f2d24]/12 bg-white/70 text-[#0f2d24] backdrop-blur-md transition hover:border-[#0f2d24]/25 hover:bg-white lg:hidden"
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          aria-controls="brand-public-menu"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
            {open ? <path d="M6 6l12 12M18 6 6 18" /> : <path d="M5 7h14M9 12h10M5 17h14" />}
          </svg>
        </button>
      </div>

      {open ? (
        <div id="brand-public-menu" className={cx(studio.glass, studio.menuIn, "absolute inset-x-3 top-[calc(100%+0.5rem)] z-40 rounded-[14px] bg-white/95 p-2 lg:hidden")}>
          {PUBLIC_LINKS.map((link) => (
            <a key={link.label} href={link.href} onClick={(event) => followLink(event, link.href, () => setOpen(false))} className="flex items-center justify-between rounded-2xl px-4 py-3 text-[15px] font-bold text-[#0f2d24] hover:bg-[#f4f6f2]">
              {link.label}
              <svg viewBox="0 0 20 20" className="h-4 w-4 text-[#8a9b91]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="m8 5 5 5-5 5" /></svg>
            </a>
          ))}
          <div className="mt-1 grid gap-2 border-t border-[#0f2d24]/[0.07] p-2 pt-3">
            {signedIn ? (
              <div className="flex items-center gap-3 rounded-2xl bg-[linear-gradient(160deg,#eef8e7,#f7fbf4)] p-3">
                <Avatar brandName={null} email={email} size="lg" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-extrabold text-[#0f2d24]">{email ?? "Signed in"}</div>
                  <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-[#6b8577]">
                    {applicationStatus === "pending" ? "Application in review" : applicationStatus === "approved" ? "Application approved" : applicationStatus === "rejected" ? "Application not approved" : "No application yet"}
                  </div>
                </div>
              </div>
            ) : null}
            <ApplyPill label={applyLabel} onClick={() => { setOpen(false); scrollToApplication(); }} className="w-full justify-between" />
            {signedIn ? (
              <Link href="/logout" className="flex h-11 items-center justify-center rounded-full border border-[#b42318]/15 text-[14px] font-bold text-[#b42318]">
                Sign out
              </Link>
            ) : (
              <Link href={`/login?next=${encodeURIComponent("/brand")}`} className="flex h-11 items-center justify-center rounded-full border border-[#0f2d24]/12 text-[14px] font-bold text-[#0f2d24]">
                Log in
              </Link>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}

/** True once the page has scrolled, like the homepage nav: transparent at the top, glass after. */
function useScrolled() {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const update = () => setScrolled(window.scrollY > 8);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);
  return scrolled;
}

function Shell({
  children, brandName, logoUrl, email, signedIn, active, onNavigate, preview, applicationStatus = null,
}: {
  children: React.ReactNode; brandName: string | null; logoUrl?: string; email: string | null; signedIn: boolean | null; active: string;
  onNavigate: (view: View) => void; preview: boolean; applicationStatus?: ApplicationStatusView["status"] | null;
}) {
  // Brand Studio's navigation exists only for approved brands. Visitors and applicants get the public bar:
  // the logo, and Sign in or a slim account menu.
  const app = !!brandName;
  const scrolled = useScrolled();
  return (
    <ToastProvider>
    <div className={studio.studio}>
      <header data-scrolled={scrolled || undefined} className={cx("sticky top-0 z-30 border-b transition-[background-color,box-shadow,border-color] duration-300", scrolled ? cx(studio.nav, "border-[#0f2d24]/[0.07]") : "border-transparent bg-transparent")}>
        {preview ? (
          <div className="border-b border-[#f3d889]/70 bg-[#fdf6e0]/90 px-4 py-1.5 text-center text-[12px] font-semibold text-[#6b4a05]">
            Preview mode: sample data, nothing is saved.
          </div>
        ) : null}
        <div className={cx("relative mx-auto flex w-full max-w-[1240px] items-center justify-between gap-3 px-4 transition-[height] duration-300 sm:px-6 lg:gap-5 lg:px-8", scrolled ? "h-14 sm:h-16" : "h-16 sm:h-[4.75rem]")}>
          <Link href="/" className="flex min-w-0 shrink-0 items-center gap-2" aria-label="Reelencer home">
            <BrandLogo className={cx("shrink-0 transition-[width,height] duration-300", scrolled ? "h-9 w-9" : "h-10 w-10 sm:h-11 sm:w-11")} sizes="44px" />
            <span className="leading-none">
              <span className={cx(studio.serif, "block font-bold text-[#0f2d24] transition-[font-size] duration-300", scrolled ? "text-[17px] sm:text-[19px]" : "text-[18px] sm:text-[21px]")}>Reelencer</span>
              <span className="mt-1 block whitespace-nowrap text-[9.5px] font-bold uppercase tracking-[0.22em] text-[#2f7d3a] sm:text-[10px]">Brand Studio</span>
            </span>
          </Link>
          {app ? (
            <>
              <TabSwitch active={active} onNavigate={onNavigate} className="hidden lg:grid" />
              <div className="flex items-center gap-2">
                {/* Phones and tablets launch from the bottom bar. */}
                <span className="hidden lg:inline-flex">
                  <LimeButton small onClick={() => onNavigate("new")} aria-current={active === "new" ? "page" : undefined}>
                    Launch campaign
                  </LimeButton>
                </span>
                <AccountMenu brandName={brandName} logoUrl={logoUrl} email={email} onProfile={() => onNavigate("settings")} onLaunch={() => onNavigate("new")} />
              </div>
            </>
          ) : (
            <PublicNav signedIn={signedIn} email={email} applicationStatus={applicationStatus} />
          )}
        </div>
      </header>
      {app ? <BottomBar active={active} onNavigate={onNavigate} /> : null}

      <main className="mx-auto w-full max-w-[1240px] px-4 py-5 sm:px-6 sm:py-8 lg:px-8 lg:py-10">{children}</main>

      {/* Phones: room for the bottom bar and the home indicator. */}
      <footer className={cx("mx-auto w-full max-w-[1240px] px-4 sm:px-6 lg:px-8", app ? "pb-[calc(6.5rem+env(safe-area-inset-bottom))] lg:pb-10" : "pb-10")}>
        <div className="flex flex-col gap-2 border-t border-[#e3e7e1] pt-5 text-[13px] text-[#5f6b64] sm:flex-row sm:items-center sm:justify-between">
          <p>Need a campaign run for you? Our team can source creators, write briefs and handle approvals.</p>
          <a href="mailto:support@reelencer.com?subject=Managed%20creator%20campaign" className="shrink-0 font-semibold text-[#14381f] underline-offset-4 hover:underline">Talk to our team →</a>
        </div>
      </footer>
    </div>
    </ToastProvider>
  );
}
