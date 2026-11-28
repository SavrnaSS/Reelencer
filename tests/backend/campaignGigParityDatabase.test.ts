import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { campaignGigRow, emptyCampaignInput } from "@/lib/brandCampaigns";

// Publishing a campaign creates a gig with the same settings gigs carry, and a base + views campaign publishes its
// payout plan, scoped to the gig, which the platform's own plan lookup then uses.
const db = new PGlite();
const brandUser = "11111111-1111-4111-8111-111111111111";
const admin = "33333333-3333-4333-8333-333333333333";

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;`);
  await db.exec(await readFile("supabase/migrations/202610040001_core.sql", "utf8"));
  await db.exec(`insert into auth.users(id,email) values('${brandUser}','brand@example.test'),('${admin}','operator@example.test');
    insert into public.profiles(id,worker_code,email,role) values('${admin}','ADMIN','operator@example.test','Admin');`);
  for (const name of [
    "202610080001_linked_social_accounts.sql", "202610080002_social_post_review.sql", "202610080003_social_auto_sync.sql",
    "202610080006_instagram_profile_sync.sql", "202610080007_view_payout_claims.sql", "202610080008_reel_view_freshness.sql",
    "202610080009_view_authenticity_review.sql", "202610290001_reel_tracking_window.sql", "202610290002_reel_removal.sql",
    "202610300001_approved_reel_wallet_credit.sql", "202610300002_social_wallet_read_model.sql", "202611030001_creator_payout_plans.sql",
  ]) await db.exec(await readFile(`supabase/migrations/${name}`, "utf8"));
  await db.exec("alter table public.gigs add column if not exists new_creator_hold boolean not null default false;");
  await db.exec(`create or replace function public.app_is_admin(p_actor uuid) returns boolean language sql as $$ select p_actor='${admin}'::uuid $$;`);
  for (const name of ["202611270001_brand_campaigns.sql", "202611270002_brand_applications.sql", "202611280001_campaign_payments.sql", "202611280002_campaign_gig_parity.sql", "202611280003_campaign_gig_brief.sql"]) {
    await db.exec(await readFile(`supabase/migrations/${name}`, "utf8"));
  }
});
after(async () => { await db.close(); });
beforeEach(async () => { await db.exec("truncate public.creator_payout_plans, public.brand_campaigns, public.brand_accounts, public.gigs cascade;"); });

async function campaign(status: string) {
  const brand = (await db.query<{ id: string }>("insert into public.brand_accounts(user_id,company_name) values($1,'Lumi') returning id", [brandUser])).rows[0].id;
  return (await db.query<{ id: string }>("insert into public.brand_campaigns(brand_id,title,pay_model,cpm_inr,per_post_inr,min_views,budget_inr,status,funding_status) values($1,'Glow launch','hybrid',61.25,250,10000,30000,$2,'funded') returning id", [brand, status])).rows[0].id;
}

test("a paid base + views campaign publishes its gig settings and a gig-scoped payout plan", async () => {
  const id = await campaign("awaiting_payment");
  const gig = campaignGigRow({ ...emptyCampaignInput(), title: "Glow launch", payModel: "hybrid", perPostINR: 250, minViews: 10_000, establishedOnly: true, askForPitch: true }, { companyName: "Lumi" });
  const result = (await db.query<{ v: { gigId: string } }>("select public.publish_funded_campaign($1,$2) as v", [id, gig])).rows[0].v;
  const row = (await db.query<{ workload: string; payout: string; payout_type: string; new_creator_hold: boolean; application_mode: string }>(
    "select workload,payout,payout_type,new_creator_hold,application_mode from public.gigs where id=$1", [result.gigId])).rows[0];
  assert.deepEqual(row, { workload: "7 reels a week", payout: "₹49", payout_type: "Per 1k Views", new_creator_hold: true, application_mode: "proposal" });
  const plan = (await db.query<{ base_inr: string; threshold_views: string; rate_inr: string | null; mode: string; gig_id: string; active: boolean }>(
    "select base_inr::text,threshold_views::text,rate_inr::text,mode,gig_id,active from public.creator_payout_plans")).rows;
  assert.equal(plan.length, 1);
  assert.deepEqual({ ...plan[0], base_inr: Number(plan[0].base_inr), threshold_views: Number(plan[0].threshold_views) },
    { base_inr: 200, threshold_views: 10000, rate_inr: null, mode: "all", gig_id: result.gigId, active: true });
  const linked = (await db.query<{ payout_plan_id: string }>("select payout_plan_id from public.brand_campaigns where id=$1", [id])).rows[0];
  assert.ok(linked.payout_plan_id);
});

test("a per-view campaign published by the team creates no plan", async () => {
  const id = await campaign("in_review");
  const gig = campaignGigRow({ ...emptyCampaignInput(), title: "Glow launch" }, { companyName: "Lumi" });
  await db.query("select public.publish_brand_campaign($1,$2,$3,'funded','')", [admin, id, gig]);
  assert.equal((await db.query<{ n: number }>("select count(*)::int as n from public.creator_payout_plans")).rows[0].n, 0);
  assert.equal((await db.query<{ n: number }>("select count(*)::int as n from public.gigs where payout='₹49' and new_creator_hold=false")).rows[0].n, 1);
});

test("requirements and sample videos are stored with the campaign and reach the gig", async () => {
  const brand = (await db.query<{ id: string }>("insert into public.brand_accounts(user_id,company_name) values($1,'Lumi') returning id", [brandUser])).rows[0].id;
  const id = (await db.query<{ id: string }>(
    "insert into public.brand_campaigns(brand_id,title,pay_model,cpm_inr,budget_inr,status,requirements,samples) values($1,'Reaction videos','cpm',61.25,20000,'in_review',$2,$3) returning id",
    [brand, JSON.stringify(["Record indoors"]), JSON.stringify([{ url: "https://cdn.test/s.mp4" }])],
  )).rows[0].id;
  await assert.rejects(db.query("update public.brand_campaigns set samples=$2 where id=$1", [id, JSON.stringify(Array.from({ length: 7 }, (_, n) => ({ url: `https://cdn.test/${n}.mp4` })))]));
  const gig = campaignGigRow({ ...emptyCampaignInput(), title: "Reaction videos", requirements: ["Record indoors"], samples: [{ url: "https://cdn.test/s.mp4" }] }, { companyName: "Lumi" });
  const result = (await db.query<{ v: { gigId: string } }>("select public.publish_brand_campaign($1,$2,$3,'funded','') as v", [admin, id, gig])).rows[0].v;
  const requirements = (await db.query<{ requirements: string[] }>("select requirements from public.gigs where id=$1", [result.gigId])).rows[0].requirements;
  assert.ok(requirements.includes("Record indoors"));
  assert.ok(requirements.some((line) => line.startsWith("Sample::") && line.includes("https://cdn.test/s.mp4")));
});
