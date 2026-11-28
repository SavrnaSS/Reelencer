import {
  attentionItems, campaignPosts, emptyCampaignInput, portfolioSummary, summarizeCampaign,
  type CampaignInput, type CampaignRaw, type CampaignStatus, type PostResult,
} from "@/lib/brandCampaigns";
import type { CampaignView } from "@/lib/api/brandCampaigns";
import type { BrandDashboardData } from "./brandUi";

/*
 * Local preview data for Brand Studio (`/brand?preview=1`, development only). It runs the real analytics on
 * synthetic tracked reels, so the dashboard can be reviewed without a database or a brand account.
 */

let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const DAY = 86_400_000;

const HANDLES = ["glowwithriya", "fitbyarjun", "thekhanakitchen", "techwithtanvi", "mumbaimornings", "stylebysana", "budgetbhai", "desi.dad.diaries", "kavya.creates", "rohanreviews", "ananya.everyday", "the.chai.guy"];

function rawFor(gig: string, creators: number, reelsEach: number, scale: number, now: number): CampaignRaw {
  const accounts = HANDLES.slice(0, creators).map((handle, i) => ({
    id: `${gig}-a${i}`, handle, platform: i % 4 === 3 ? "YouTube" : "Instagram", worker_code: `WKR-${2000 + i}`, status: "active",
    linked_at: new Date(now - (20 - i) * DAY).toISOString(), profile_url: `https://www.instagram.com/${handle}/`,
  }));
  const posts: CampaignRaw["posts"] = [];
  const measurements: CampaignRaw["measurements"] = [];
  accounts.forEach((account, ai) => {
    for (let r = 0; r < reelsEach; r += 1) {
      const id = `${account.id}-p${r}`;
      const age = Math.floor(rand() * 24) + 1;
      const viral = rand() > 0.88 ? 6 : 1;
      const finalViews = Math.round((2_000 + rand() * 18_000) * scale * viral * (1 - ai * 0.04));
      const status = r === reelsEach - 1 && ai % 3 === 0 ? "submitted" : ai === creators - 1 && r === 0 ? "rejected" : "approved";
      const views = Math.round(finalViews);
      posts.push({
        id, account_id: account.id, url: `https://www.instagram.com/reel/${id}/`, caption: ["Unboxing day", "Morning routine with it", "Honest review after 2 weeks", "3 ways I use this", "POV: you finally found it"][r % 5],
        posted_at: new Date(now - age * DAY).toISOString(), status, views,
        likes: Math.round(views * (0.04 + rand() * 0.05)), comments: Math.round(views * 0.004), shares: Math.round(views * 0.006), saves: Math.round(views * 0.008),
      });
      // Views accrue fast in the first days, then taper.
      for (let d = age; d >= 0; d -= 1) {
        const elapsed = age - d;
        const share = 1 - Math.exp(-(elapsed + 1) / 3);
        measurements.push({ post_id: id, captured_at: new Date(now - d * DAY + 3_600_000 * 9).toISOString(), views: Math.round(views * share) });
      }
    }
  });
  const applications = Array.from({ length: creators + Math.round(creators * 1.6) }, (_, i) => ({ status: i < creators ? "Accepted" : i % 4 === 0 ? "Rejected" : "Applied", worker_code: `WKR-${2000 + i}` }));
  return { applications, accounts, posts, measurements };
}

function view(id: string, status: CampaignStatus, input: Partial<CampaignInput>, extra: Partial<CampaignView> = {}): CampaignView {
  const full = { ...emptyCampaignInput(), ...input };
  return {
    id, status, fundingStatus: status === "live" ? "funded" : "unfunded", gigId: null, reviewNote: "", platformFeeRate: 0.2,
    approvedAt: null, fundedAt: null, payoutPlanId: null,
    submittedAt: null, launchedAt: null, endedAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    input: full, summary: null, ...extra,
  };
}

const demoRaw = new Map<string, CampaignRaw>();

export function demoBrandDashboard(now = Date.now()): BrandDashboardData {
  seed = 7;
  const definitions: Array<[CampaignView, CampaignRaw | null]> = [
    [view("demo-glow", "live", {
      title: "Glow Serum launch", product: "Vitamin C Glow Serum", productUrl: "https://example.com/glow", objective: "launch", platforms: ["Instagram", "YouTube"],
      payModel: "cpm", cpmINR: 61.25, budgetINR: 1_50_000, targetCreators: 25, reelsPerCreator: 3, cadence: "week", niches: ["Beauty", "Lifestyle"],
      brief: "Show your real morning routine with the serum. Before/after lighting must match.", hooks: ["I tried a ₹599 serum for 14 days", "Dermat-approved? Let's see"],
      dos: ["Show the bottle in the first 2 seconds", "Mention the 14-day result"], donts: ["No medical claims", "No competitor names"], hashtags: "#GlowWithLumi #ad",
      endsOn: new Date(now + 2 * DAY).toISOString().slice(0, 10),
    }, { launchedAt: new Date(now - 24 * DAY).toISOString() }), rawFor("g1", 12, 3, 1.4, now)],
    [view("demo-chai", "live", {
      title: "Masala chai festive push", product: "Kadak Masala Chai 250g", objective: "sales", platforms: ["Instagram"], payModel: "hybrid", cpmINR: 61.25,
      perPostINR: 250, minViews: 10_000, budgetINR: 60_000, targetCreators: 15, establishedOnly: true, niches: ["Food"],
    }, { launchedAt: new Date(now - 12 * DAY).toISOString() }), rawFor("g2", 7, 2, 0.9, now)],
    [view("demo-app", "in_review", { title: "FinPocket app installs", objective: "app_installs", payModel: "per_post", perPostINR: 1_500, cpmINR: 0, budgetINR: 75_000, niches: ["Finance", "Tech"] }, { submittedAt: new Date(now - DAY).toISOString() }), null],
    [view("demo-ugc", "changes_requested", { title: "Sneaker UGC library", objective: "ugc", payModel: "per_post", perPostINR: 2_000, cpmINR: 0, budgetINR: 40_000 }, { reviewNote: "Please add do's and don'ts so creators know which shoe colours to feature." }), null],
    [view("demo-draft", "draft", { title: "Monsoon travel kit" }), null],
  ];
  const campaigns = definitions.map(([c, raw], index) => {
    if (!raw) return c;
    const gigId = `demo-gig-${index}`;
    demoRaw.set(c.id, raw);
    return { ...c, gigId, summary: summarizeCampaign(c.input, raw, { days: 30, now }) };
  });
  const cards = campaigns.map((c) => ({ id: c.id, title: c.input.title, status: c.status, endsOn: c.input.endsOn, summary: c.summary }));
  return {
    brand: { id: "demo", companyName: "Lumi Naturals", website: "https://example.com", category: "Beauty", contactName: "Demo", phone: "", logoUrl: "", monthlyBudget: "₹1–5L", status: "active", billing: {}, createdAt: new Date(now - 40 * DAY).toISOString() },
    campaigns,
    portfolio: portfolioSummary(cards),
    attention: attentionItems(cards, now),
  };
}

export function demoCampaignPosts(campaign: CampaignView): PostResult[] {
  const raw = demoRaw.get(campaign.id);
  return raw ? campaignPosts(campaign.input, raw) : [];
}
