import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { campaignGigRow, emptyCampaignInput } from "@/lib/brandCampaigns";

// Brand campaigns against the real migration: constraints and the approve-and-publish function.
const db = new PGlite();
const brandUser = "11111111-1111-4111-8111-111111111111";
const admin = "33333333-3333-4333-8333-333333333333";

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;`);
  await db.exec(await readFile("supabase/migrations/202610040001_core.sql", "utf8"));
  await db.exec(`insert into auth.users(id,email) values('${brandUser}','brand@example.test'),('${admin}','operator@example.test');`);
  await db.exec(`create or replace function public.app_is_admin(p_actor uuid) returns boolean language sql as $$ select p_actor='${admin}'::uuid $$;`);
  await db.exec(await readFile("supabase/migrations/202611270001_brand_campaigns.sql", "utf8"));
});
after(async () => { await db.close(); });

async function brand() {
  return (await db.query<{ id: string }>("insert into public.brand_accounts(user_id,company_name) values($1,'Lumi') on conflict (user_id) do update set company_name=excluded.company_name returning id", [brandUser])).rows[0].id;
}
async function campaign(status = "in_review", pay = "cpm", cpm = 60, fee = 0) {
  const b = await brand();
  return (await db.query<{ id: string }>(
    "insert into public.brand_campaigns(brand_id,title,pay_model,cpm_inr,per_post_inr,budget_inr,status) values($1,'Glow launch',$2,$3,$4,50000,$5) returning id",
    [b, pay, cpm, fee, status],
  )).rows[0].id;
}
const gig = () => campaignGigRow({ ...emptyCampaignInput(), title: "Glow launch" }, { companyName: "Lumi" });
const publish = (actor: string, id: string) => db.query<{ value: { gigId: string; status: string } }>("select public.publish_brand_campaign($1,$2,$3,'funded','ok') as value", [actor, id, gig()]);

test("pay models must carry their prices", async () => {
  await assert.rejects(campaign("draft", "cpm", 0));
  await assert.rejects(campaign("draft", "hybrid", 40, 0));
  assert.ok(await campaign("draft", "per_post", 0, 1500));
});

test("approval publishes exactly one open gig and links it", async () => {
  const id = await campaign();
  await assert.rejects(publish(brandUser, id), /forbidden/);
  const result = (await publish(admin, id)).rows[0].value;
  assert.equal(result.status, "live");
  const row = (await db.query<{ status: string; gig_id: string; funding_status: string }>("select status,gig_id,funding_status from public.brand_campaigns where id=$1", [id])).rows[0];
  assert.equal(row.gig_id, result.gigId);
  assert.equal(row.funding_status, "funded");
  const g = (await db.query<{ status: string; payout: string; payout_type: string; gig_type: string; company: string }>("select status,payout,payout_type,gig_type,company from public.gigs where id=$1", [result.gigId])).rows[0];
  assert.deepEqual(g, { status: "Open", payout: "₹49", payout_type: "Per 1k Views", gig_type: "Content Posting", company: "Lumi" });
  await assert.rejects(publish(admin, id), /invalid_transition/);
  assert.equal((await db.query<{ n: number }>("select count(*)::int as n from public.gigs")).rows[0].n, 1);
});

test("only campaigns in review can be published", async () => {
  const draft = await campaign("draft");
  await assert.rejects(publish(admin, draft), /invalid_transition/);
});
