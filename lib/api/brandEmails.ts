import "server-only";
import type { NextRequest } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { sendDecisionEmail } from "./gigApplications";
import { siteUrl } from "./authEmails";
import { firstName, renderBrandEmail } from "@/lib/email/brandEmail";

/*
 * Brand Studio notifications about a brand's campaigns. Best effort: a decision is saved whether or not the email
 * goes out, and the brand also sees it in Brand Studio.
 */

type Decision = "approve" | "request_changes" | "reject" | "live";

async function brandContact(campaignId: string) {
  const sb = supabaseAdmin();
  const { data: campaign } = await sb.from("brand_campaigns").select("id,title,brand_id").eq("id", campaignId).maybeSingle();
  if (!campaign) return null;
  const { data: brand } = await sb.from("brand_accounts").select("user_id,company_name,contact_name").eq("id", campaign.brand_id).maybeSingle();
  if (!brand) return null;
  const { data: user } = await sb.auth.admin.getUserById(brand.user_id);
  const email = user?.user?.email;
  if (!email) return null;
  return { email, title: String(campaign.title), company: String(brand.company_name), contact: String(brand.contact_name ?? ""), id: String(campaign.id) };
}

export async function notifyCampaignDecision(req: NextRequest, campaignId: string, decision: Decision, note: string) {
  try {
    const contact = await brandContact(campaignId);
    if (!contact) return false;
    const site = siteUrl(req);
    const link = `${site}/brand?campaign=${encodeURIComponent(contact.id)}${decision === "approve" ? "&pay=1" : ""}`;
    const first = firstName(contact.contact);
    const copy = {
      approve: {
        subject: `${contact.title} is approved: complete payment to go live`,
        eyebrow: "Approved",
        tone: "success" as const,
        illustration: "success" as const,
        title: "Approved. One step to go live",
        intro: `${contact.title} passed our review. Pay the campaign budget securely through Payoneer and it opens to creators straight away.`,
        cta: "Pay and go live",
      },
      live: {
        subject: `${contact.title} is live`,
        eyebrow: "Campaign live",
        tone: "success" as const,
        illustration: "success" as const,
        title: "Payment received. You're live",
        intro: `We've received your payment and ${contact.title} is now open to creators. Applications, reels, views and spend will appear in Brand Studio as they come in.`,
        cta: "View campaign",
      },
      request_changes: {
        subject: `Changes requested for ${contact.title}`,
        eyebrow: "Changes requested",
        tone: "warning" as const,
        illustration: "attention" as const,
        title: "A few changes before launch",
        intro: `Our team reviewed ${contact.title} and needs a few changes before it goes live. Update the campaign and resubmit it from Brand Studio.`,
        cta: "Update campaign",
      },
      reject: {
        subject: `An update on ${contact.title}`,
        eyebrow: "Campaign update",
        tone: "closed" as const,
        illustration: "closed" as const,
        title: "We couldn't approve this campaign",
        intro: `Thanks for submitting ${contact.title}. We weren't able to approve it this time. You can duplicate it in Brand Studio and submit a revised version.`,
        cta: "Open Brand Studio",
      },
    }[decision];
    const { html, text } = renderBrandEmail({
      siteUrl: site,
      eyebrow: copy.eyebrow,
      tone: copy.tone,
      illustration: copy.illustration,
      title: copy.title,
      greeting: first ? `Hi ${first},` : "Hi there,",
      intro: copy.intro,
      highlights: [{ label: "Brand", value: contact.company }, { label: "Campaign", value: contact.title }],
      sections: note.trim() ? [{ label: "Note from our team", value: note.trim() }] : undefined,
      cta: { label: copy.cta, href: link },
      note: "Questions? Reply to this email and our team will help.",
    });
    await sendDecisionEmail(contact.email, copy.subject, html, text, "applications");
    return true;
  } catch (cause) {
    console.error(JSON.stringify({ event: "brand_campaign_email_failed", decision, type: cause instanceof Error ? cause.name : "UnknownError" }));
    return false;
  }
}

/** After a confirmed payment publishes the campaign. */
export function notifyCampaignLive(req: NextRequest, campaignId: string) {
  return notifyCampaignDecision(req, campaignId, "live", "");
}
