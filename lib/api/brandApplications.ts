import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { ApiError, databaseError } from "./errors";
import { trustedClientIp } from "./clientIp";
import { mutationRateLimit } from "./rateLimit";
import { sendDecisionEmail } from "./gigApplications";
import { logLinkForDev, siteUrl } from "./authEmails";
import { approveCampaignContent, campaignColumns } from "./brandCampaigns";
import { authEmailLink } from "@/lib/authEmailLinks";
import { AUTH_LINK_TTL } from "@/lib/authLinkTtl";
import { firstName, renderBrandEmail } from "@/lib/email/brandEmail";
import { campaignInputSchema, type CampaignInput } from "@/lib/brandCampaigns";

/*
 * Brand applications. A brand applies to Brand Studio without an account; approval creates the account (a Supabase
 * user made through generateLink, so no password is needed), the brand profile and the first campaign, then emails
 * a single-use sign-in link from the app's own mailer. Applicants follow their application with a private status
 * link whose token is stored only as a hash.
 */

const https = z.string().trim().max(2048).refine((value) => {
  if (!value) return true;
  try { return new URL(value).protocol === "https:"; } catch { return false; }
}, "Use an https:// link.");

export const applicationInputSchema = z.object({
  companyName: z.string().trim().min(2, "Enter your brand name.").max(120),
  website: z.string().trim().max(300).default(""),
  category: z.string().trim().max(60).default(""),
  logoUrl: https.default(""),
  contactName: z.string().trim().min(2, "Enter your name.").max(120),
  email: z.string().trim().toLowerCase().max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter a valid work email."),
  phone: z.string().trim().max(30).default(""),
  monthlyBudget: z.string().trim().max(40).default(""),
  goals: z.string().trim().max(1000).default(""),
  campaign: z.unknown().optional().nullable(),
  /** Hidden from people; bots that fill every field are quietly ignored. */
  website2: z.string().max(200).optional(),
}).strict();

export type ApplicationStatusView = {
  id: string;
  status: "pending" | "approved" | "rejected";
  companyName: string;
  contactName: string;
  email: string;
  submittedAt: string;
  reviewedAt: string | null;
  reviewNote: string;
  hasCampaign: boolean;
  campaignTitle: string | null;
};

type ApplicationRow = {
  id: string; company_name: string; website: string; category: string; logo_url: string; contact_name: string; email: string;
  phone: string; monthly_budget: string; goals: string; campaign: Record<string, unknown> | null; status: ApplicationStatusView["status"];
  review_note: string; reviewed_at: string | null; user_id: string | null; brand_id: string | null; campaign_id: string | null; created_at: string;
};

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function statusView(row: ApplicationRow): ApplicationStatusView {
  return {
    id: row.id, status: row.status, companyName: row.company_name, contactName: row.contact_name, email: row.email,
    submittedAt: row.created_at, reviewedAt: row.reviewed_at, reviewNote: row.status === "pending" ? "" : row.review_note,
    hasCampaign: !!row.campaign, campaignTitle: typeof row.campaign?.title === "string" ? row.campaign.title : null,
  };
}

/** Where the applicant follows their application. The token rides in the fragment, which never reaches servers or referrers. */
function statusLink(site: string, token: string) {
  return `${site}/brand#application=${encodeURIComponent(token)}`;
}

function parseCampaign(value: unknown): CampaignInput | null {
  if (value === undefined || value === null) return null;
  const parsed = campaignInputSchema.safeParse(value);
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? "Check the campaign details.", "invalid_input");
  return parsed.data;
}

/* ------------------------------------------------------------------ */
/* Applicant side                                                      */
/* ------------------------------------------------------------------ */

export async function submitApplication(req: NextRequest, body: unknown) {
  const parsed = applicationInputSchema.safeParse(body);
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? "Check the application.", "invalid_input");
  const input = parsed.data;
  // Bots: answer like a success so they learn nothing, store nothing.
  if (input.website2) return { id: null, token: null, status: null };

  const ip = trustedClientIp(req);
  await mutationRateLimit(`brand-apply:${ip ?? "unknown"}`, "/api/brand/applications", 6);
  await mutationRateLimit(`brand-apply-mail:${hashToken(input.email)}`, "/api/brand/applications", 3);

  const campaign = parseCampaign(input.campaign);
  const token = randomBytes(24).toString("base64url");
  const sb = supabaseAdmin();
  const { data, error } = await sb.from("brand_applications").insert({
    company_name: input.companyName, website: input.website, category: input.category, logo_url: input.logoUrl,
    contact_name: input.contactName, email: input.email, phone: input.phone, monthly_budget: input.monthlyBudget, goals: input.goals,
    campaign: campaign ? campaignColumns(campaign) : null, status_token_hash: hashToken(token),
  }).select("*").single();
  if (error?.code === "23505") {
    throw new ApiError(409, "There's already an application under review for this email. Use the status link we emailed you.", "application_pending");
  }
  databaseError(error);

  const site = siteUrl(req);
  try {
    await sendReceiptEmail(input.email, input.contactName, input.companyName, statusLink(site, token), site);
  } catch (cause) {
    // The application is saved and the applicant already has the status link on screen.
    console.error(JSON.stringify({ event: "brand_application_receipt_failed", type: cause instanceof Error ? cause.name : "UnknownError" }));
    logLinkForDev(input.email, statusLink(site, token));
  }
  return { id: (data as ApplicationRow).id, token, status: statusView(data as ApplicationRow) };
}

export async function applicationByToken(token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new ApiError(404, "Application not found.", "not_found");
  const { data, error } = await supabaseAdmin().from("brand_applications").select("*").eq("status_token_hash", hashToken(token)).maybeSingle();
  databaseError(error);
  if (!data) throw new ApiError(404, "Application not found.", "not_found");
  return statusView(data as ApplicationRow);
}

/** The newest application for a signed-in person's verified email, so their Brand Studio shows its status. */
export async function latestApplicationForEmail(email: string | null | undefined) {
  if (!email) return null;
  const { data, error } = await supabaseAdmin().from("brand_applications").select("*").eq("email", email.toLowerCase())
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  // Before the applications migration the table is missing; there's simply no application to show.
  if (error && ["42P01", "PGRST205"].includes(error.code ?? "")) return null;
  databaseError(error);
  return data ? statusView(data as ApplicationRow) : null;
}

/* ------------------------------------------------------------------ */
/* Team side                                                           */
/* ------------------------------------------------------------------ */

export type ApplicationScope = "pending" | "approved" | "rejected" | "all";

/** Waiting applications oldest first (the order to review them); reviewed ones newest decision first. */
export async function listApplications(scope: ApplicationScope) {
  const sb = supabaseAdmin();
  let query = sb.from("brand_applications").select("*").limit(200);
  query = scope === "pending" ? query.eq("status", "pending").order("created_at", { ascending: true })
    : scope === "all" ? query.order("created_at", { ascending: false })
    : query.eq("status", scope).order("reviewed_at", { ascending: false, nullsFirst: false });
  const count = (status: string) => sb.from("brand_applications").select("id", { count: "exact", head: true }).eq("status", status);
  const [rows, pending, approved, rejected] = await Promise.all([query, count("pending"), count("approved"), count("rejected")]);
  databaseError(rows.error);
  for (const result of [pending, approved, rejected]) databaseError(result.error);
  return {
    pending: pending.count ?? 0,
    counts: { pending: pending.count ?? 0, approved: approved.count ?? 0, rejected: rejected.count ?? 0 },
    applications: ((rows.data ?? []) as ApplicationRow[]).map((row) => ({
      ...statusView(row), website: row.website, category: row.category, logoUrl: row.logo_url, phone: row.phone,
      monthlyBudget: row.monthly_budget, goals: row.goals, campaign: row.campaign, brandId: row.brand_id, campaignId: row.campaign_id,
    })),
  };
}

/**
 * A single-use sign-in link for the address, creating its account when it has none. generateLink(magiclink) makes
 * the user on first use; following the link confirms the address and signs them in.
 */
async function signInLink(email: string, name: string, site: string) {
  const { data, error } = await supabaseAdmin().auth.admin.generateLink({ type: "magiclink", email, options: { data: { name, full_name: name } } });
  if (error || !data?.user || !data.properties?.hashed_token) {
    throw new ApiError(503, "We couldn't create the brand's account right now. Try again shortly.", "account_create_failed");
  }
  return {
    userId: data.user.id,
    link: authEmailLink(site, data.properties.hashed_token, "magiclink", "signin"),
    resetLink: authEmailLink(site, data.properties.hashed_token, "magiclink", "reset"),
  };
}

async function readApplication(id: string) {
  const { data, error } = await supabaseAdmin().from("brand_applications").select("*").eq("id", id).maybeSingle();
  databaseError(error);
  if (!data) throw new ApiError(404, "Application not found.", "not_found");
  return data as ApplicationRow;
}

export async function approveApplication(req: NextRequest, actorId: string, id: string, options: { publish: boolean; funding: "unfunded" | "invoiced" | "funded"; note: string }) {
  const application = await readApplication(id);
  if (application.status !== "pending") throw new ApiError(409, "This application has already been reviewed.", "invalid_transition");
  const site = siteUrl(req);
  const access = await signInLink(application.email, application.contact_name, site);
  const approved = await supabaseAdmin().rpc("approve_brand_application", {
    p_actor: actorId, p_application: id, p_user: access.userId, p_campaign: application.campaign, p_note: options.note,
  });
  databaseError(approved.error);
  const result = approved.data as { brandId: string; campaignId: string | null };

  let published = false;
  let publishError: string | null = null;
  if (options.publish && result.campaignId) {
    try {
      // Content approved; the brand pays from Brand Studio and the campaign goes live on payment.
      await approveCampaignContent(actorId, result.campaignId, options.note);
      published = true;
    } catch (cause) {
      // The account and campaign exist; the campaign simply waits in the campaigns queue.
      publishError = cause instanceof ApiError ? cause.message : "The first campaign couldn't be approved; it's waiting in the campaigns queue.";
    }
  }

  const emailed = await sendApprovalEmail(application, access, site, published).then(() => true, () => {
    logLinkForDev(application.email, access.link);
    return false;
  });
  return { ok: true, brandId: result.brandId, campaignId: result.campaignId, published, publishError, emailed };
}

export async function rejectApplication(req: NextRequest, actorId: string, id: string, note: string) {
  if (!note.trim()) throw new ApiError(400, "Add a short note for the brand.", "invalid_input");
  const sb = supabaseAdmin();
  const now = new Date().toISOString();
  const { data, error } = await sb.from("brand_applications")
    .update({ status: "rejected", review_note: note.trim(), reviewed_by: actorId, reviewed_at: now, updated_at: now })
    .eq("id", id).eq("status", "pending").select("*").maybeSingle();
  databaseError(error);
  if (!data) throw new ApiError(409, "This application has already been reviewed.", "invalid_transition");
  databaseError((await sb.from("audit_events").insert({ actor_id: actorId, action: "brand_application_rejected", resource_id: id, details: { note: note.trim() } })).error);
  const row = data as ApplicationRow;
  const emailed = await sendRejectionEmail(row, siteUrl(req)).then(() => true, () => false);
  return { ok: true, emailed };
}

/** A fresh sign-in link for an approved brand (the first one expired or went missing). */
export async function resendAccess(req: NextRequest, id: string) {
  const application = await readApplication(id);
  if (application.status !== "approved") throw new ApiError(409, "Only approved applications have an account to sign in to.", "invalid_transition");
  await mutationRateLimit(`brand-access:${id}`, "/api/admin/brand-applications", 5);
  const site = siteUrl(req);
  const access = await signInLink(application.email, application.contact_name, site);
  try {
    await sendApprovalEmail(application, access, site, false, true);
  } catch {
    logLinkForDev(application.email, access.link);
    throw new ApiError(503, "The email couldn't be sent. Check the mail settings and try again.", "mail_failed");
  }
  return { ok: true, emailed: true };
}

/**
 * An approved applicant asks for a fresh sign-in link from their status link (approved brands have no password).
 * Authorised by the private status token; throttled per application and per IP.
 */
export async function sendAccessForToken(req: NextRequest, token: string) {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) throw new ApiError(404, "Application not found.", "not_found");
  const ip = trustedClientIp(req);
  await mutationRateLimit(`brand-access-ip:${ip ?? "unknown"}`, "/api/brand/applications/access", 10);
  const { data, error } = await supabaseAdmin().from("brand_applications").select("*").eq("status_token_hash", hashToken(token)).maybeSingle();
  databaseError(error);
  if (!data) throw new ApiError(404, "Application not found.", "not_found");
  const application = data as ApplicationRow;
  if (application.status !== "approved") throw new ApiError(409, "This application hasn't been approved yet.", "invalid_transition");
  await mutationRateLimit(`brand-access-token:${application.id}`, "/api/brand/applications/access", 3);
  const site = siteUrl(req);
  const access = await signInLink(application.email, application.contact_name, site);
  try {
    await sendApprovalEmail(application, access, site, false, true);
  } catch {
    logLinkForDev(application.email, access.link);
    throw new ApiError(503, "We couldn't send the email right now. Please try again in a minute.", "mail_failed");
  }
  return { ok: true, email: application.email };
}

/* ------------------------------------------------------------------ */
/* Emails                                                              */
/* ------------------------------------------------------------------ */

async function sendReceiptEmail(to: string, name: string, company: string, link: string, site: string) {
  const first = firstName(name);
  const { html, text } = renderBrandEmail({
    siteUrl: site,
    preheader: `We've got ${company}'s application. Most brands hear back within one working day.`,
    eyebrow: "Application received",
    illustration: "inbox",
    title: "Thanks, we're on it",
    greeting: first ? `Hi ${first},` : "Hi there,",
    intro: `We've received the Brand Studio application for ${company}. Our team checks every brand before it goes live, usually within one working day.`,
    highlights: [{ label: "Brand", value: company }, { label: "Status", value: "Under review" }],
    cta: { label: "Track my application", href: link },
    ctaNote: "Keep this link private",
    steps: [
      { title: "We review your brand", body: "A quick brand-safety check, usually within one working day." },
      { title: "Your account is created", body: "No sign-up needed. We email you a secure link to sign in." },
      { title: "Launch your first campaign", body: "Plan it in Brand Studio in minutes, then watch views and spend in real time." },
    ],
    fallbackLink: link,
    note: "Didn't apply? You can ignore this email; nothing is created unless our team approves the application.",
  });
  await sendDecisionEmail(to, `We've received ${company}'s application`, html, text, "account");
}

async function sendApprovalEmail(application: ApplicationRow, access: { link: string; resetLink: string }, site: string, published: boolean, reminder = false) {
  const first = firstName(application.contact_name);
  const { html, text } = renderBrandEmail({
    siteUrl: site,
    preheader: `${application.company_name} is approved. Your Brand Studio account is ready. The link expires in ${AUTH_LINK_TTL}.`,
    eyebrow: reminder ? "Your sign-in link" : "Application approved",
    tone: "success",
    illustration: "success",
    title: reminder ? "Here's a fresh sign-in link" : "You're in. Welcome to Brand Studio",
    greeting: first ? `Hi ${first},` : "Hi there,",
    intro: reminder
      ? `Use this link to sign in to Brand Studio for ${application.company_name}. You won't need a password.`
      : `${application.company_name} is approved, and we've created your Brand Studio account for ${application.email}. Sign in with the button below; you won't need a password.`,
    highlights: [
      { label: "Brand", value: application.company_name },
      { label: "First campaign", value: application.campaign ? (published ? "Approved: pay to go live" : "In review") : "Launch one any time" },
    ],
    cta: { label: "Open Brand Studio", href: access.link },
    ctaNote: `Secure, single-use link · Expires in ${AUTH_LINK_TTL}`,
    secondaryCta: { label: "Set a password", href: access.resetLink },
    fallbackLink: access.link,
    note: "Keep this email private: the link signs you in to your brand's account and works once. Need a new one? Reply to this email.",
  });
  await sendDecisionEmail(application.email, reminder ? "Your Brand Studio sign-in link" : `${application.company_name} is approved: your Brand Studio account is ready`, html, text, "account");
}

async function sendRejectionEmail(application: ApplicationRow, site: string) {
  const first = firstName(application.contact_name);
  const { html, text } = renderBrandEmail({
    siteUrl: site,
    preheader: `An update on ${application.company_name}'s Brand Studio application.`,
    eyebrow: "Application update",
    tone: "closed",
    illustration: "closed",
    title: "We can't approve this one yet",
    greeting: first ? `Hi ${first},` : "Hi there,",
    intro: `Thanks for applying to Brand Studio with ${application.company_name}. We weren't able to approve the application this time.`,
    sections: [{ label: "Note from our team", value: application.review_note }],
    cta: { label: "Apply again", href: `${site}/brand` },
    note: "Questions? Reply to this email and our team will get back to you.",
  });
  await sendDecisionEmail(application.email, `An update on ${application.company_name}'s application`, html, text, "account");
}
