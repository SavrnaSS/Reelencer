import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { campaignInputSchema, emptyCampaignInput } from "@/lib/brandCampaigns";

// Brand applications against the real migrations: one open application per email, and approval creating the brand
// profile and first campaign together.
const db = new PGlite();
const brandUser = "11111111-1111-4111-8111-111111111111";
const admin = "33333333-3333-4333-8333-333333333333";
const hash = (n: number) => String(n).padStart(64, "a");

// The columns the server stores for a campaign (lib/api/brandCampaigns.campaignColumns), without the server-only import.
function columns() {
  const i = campaignInputSchema.parse({ ...emptyCampaignInput(), title: "Glow launch", niches: ["Beauty"], hooks: ["Try this"], endsOn: "2026-12-31" });
  return {
    title: i.title, product: i.product, product_url: i.productUrl, objective: i.objective, platforms: i.platforms, pay_model: i.payModel,
    cpm_inr: i.cpmINR, per_post_inr: 0, max_payout_per_post_inr: i.maxPayoutPerPostINR, min_views: i.minViews, budget_inr: i.budgetINR,
    target_creators: i.targetCreators, min_followers: i.minFollowers, niches: i.niches, languages: i.languages, regions: i.regions,
    brief: i.brief, hooks: i.hooks, dos: i.dos, donts: i.donts, hashtags: i.hashtags, reference_urls: i.referenceUrls,
    review_mode: i.reviewMode, starts_on: i.startsOn ?? null, ends_on: i.endsOn ?? null,
  };
}

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;`);
  await db.exec(await readFile("supabase/migrations/202610040001_core.sql", "utf8"));
  await db.exec(`insert into auth.users(id,email) values('${brandUser}','brand@example.test'),('${admin}','operator@example.test');`);
  await db.exec(`create or replace function public.app_is_admin(p_actor uuid) returns boolean language sql as $$ select p_actor='${admin}'::uuid $$;`);
  await db.exec(await readFile("supabase/migrations/202611270001_brand_campaigns.sql", "utf8"));
  await db.exec(await readFile("supabase/migrations/202611270002_brand_applications.sql", "utf8"));
});
after(async () => { await db.close(); });
beforeEach(async () => { await db.exec("truncate public.brand_applications, public.brand_campaigns, public.brand_accounts cascade;"); });

let n = 0;
async function apply(email = "brand@example.test", campaign: unknown = columns()) {
  n += 1;
  return (await db.query<{ id: string }>(
    "insert into public.brand_applications(company_name,contact_name,email,campaign,status_token_hash) values('Lumi','Riya Shah',$1,$2,$3) returning id",
    [email, campaign, hash(n)],
  )).rows[0].id;
}
const approve = (actor: string, id: string, campaign: unknown) =>
  db.query<{ value: { brandId: string; campaignId: string | null } }>("select public.approve_brand_application($1,$2,$3,$4,'Welcome') as value", [actor, id, brandUser, campaign]);

test("one open application per email, normalised to lower case", async () => {
  await apply();
  await assert.rejects(apply());
  await assert.rejects(apply("Brand@Example.test"));
});

test("approval creates the brand profile and the first campaign in review", async () => {
  const id = await apply();
  await assert.rejects(approve(brandUser, id, columns()), /forbidden/);
  const result = (await approve(admin, id, columns())).rows[0].value;
  const brand = (await db.query<{ user_id: string; company_name: string }>("select user_id,company_name from public.brand_accounts where id=$1", [result.brandId])).rows[0];
  assert.deepEqual(brand, { user_id: brandUser, company_name: "Lumi" });
  const campaign = (await db.query<{ status: string; platforms: string[]; niches: string[]; hooks: string[]; ends_on: string; budget_inr: string }>(
    "select status,platforms,niches,hooks,ends_on::text,budget_inr::text from public.brand_campaigns where id=$1", [result.campaignId],
  )).rows[0];
  assert.equal(campaign.status, "in_review");
  assert.deepEqual(campaign.platforms, ["Instagram"]);
  assert.deepEqual(campaign.niches, ["Beauty"]);
  assert.deepEqual(campaign.hooks, ["Try this"]);
  assert.equal(campaign.ends_on, "2026-12-31");
  assert.equal(Number(campaign.budget_inr), 20000);
  const app = (await db.query<{ status: string; brand_id: string; user_id: string }>("select status,brand_id,user_id from public.brand_applications where id=$1", [id])).rows[0];
  assert.deepEqual(app, { status: "approved", brand_id: result.brandId, user_id: brandUser });
  await assert.rejects(approve(admin, id, columns()), /invalid_transition/);
});

test("an existing brand keeps its profile and an application without a campaign adds none", async () => {
  const first = (await approve(admin, await apply(), null)).rows[0].value;
  assert.equal(first.campaignId, null);
  const second = (await approve(admin, await apply(), columns())).rows[0].value;
  assert.equal(second.brandId, first.brandId);
  assert.equal((await db.query<{ n: number }>("select count(*)::int as n from public.brand_accounts")).rows[0].n, 1);
});
