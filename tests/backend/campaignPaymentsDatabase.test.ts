import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

// Campaign payments against the real migrations: approval waits for payment, only a confirmed payment publishes,
// recording is idempotent, and the team can still publish a campaign paid offline.
const db = new PGlite();
const brandUser = "11111111-1111-4111-8111-111111111111";
const admin = "33333333-3333-4333-8333-333333333333";
const gig = { title: "Glow launch", company: "Lumi", platform: "Instagram", workload: "15 creators", payout: "₹24", payout_type: "Per 1k Views", requirements: ["Post on Instagram"] };

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;`);
  await db.exec(await readFile("supabase/migrations/202610040001_core.sql", "utf8"));
  await db.exec(`insert into auth.users(id,email) values('${brandUser}','brand@example.test'),('${admin}','operator@example.test');`);
  await db.exec(`create or replace function public.app_is_admin(p_actor uuid) returns boolean language sql as $$ select p_actor='${admin}'::uuid $$;`);
  for (const name of ["202611270001_brand_campaigns.sql", "202611270002_brand_applications.sql", "202611280001_campaign_payments.sql"]) {
    await db.exec(await readFile(`supabase/migrations/${name}`, "utf8"));
  }
});
after(async () => { await db.close(); });
beforeEach(async () => { await db.exec("truncate public.campaign_payments, public.brand_campaigns, public.brand_accounts, public.gigs cascade;"); });

async function campaign(status = "in_review") {
  const brand = (await db.query<{ id: string }>("insert into public.brand_accounts(user_id,company_name) values($1,'Lumi') on conflict (user_id) do update set company_name='Lumi' returning id", [brandUser])).rows[0].id;
  const id = (await db.query<{ id: string }>("insert into public.brand_campaigns(brand_id,title,pay_model,cpm_inr,budget_inr,status) values($1,'Glow launch','cpm',30,20000,$2) returning id", [brand, status])).rows[0].id;
  return { id, brand };
}
let n = 0;
async function payment(campaignId: string, brandId: string, status = "pending") {
  n += 1;
  return (await db.query<{ id: string }>(
    "insert into public.campaign_payments(campaign_id,brand_id,provider,status,amount_inr,currency,amount,transaction_id) values($1,$2,'payoneer',$3,20000,'INR',20000,$4) returning id",
    [campaignId, brandId, status, `rc_${String(n).padStart(24, "0")}`],
  )).rows[0].id;
}
const scalar = async <T>(sql: string, values: unknown[] = []) => (await db.query<{ v: T }>(sql, values)).rows[0]?.v;
const status = (id: string) => scalar<string>("select status as v from public.brand_campaigns where id=$1", [id]);

test("approval waits for payment; a gig can't be published before it's paid", async () => {
  const c = await campaign();
  await assert.rejects(db.query("select public.approve_campaign_content($1,$2,'')", [brandUser, c.id]), /forbidden/);
  await db.query("select public.approve_campaign_content($1,$2,'Looks good')", [admin, c.id]);
  assert.equal(await status(c.id), "awaiting_payment");
  await assert.rejects(db.query("select public.publish_funded_campaign($1,$2)", [c.id, gig]), /invalid_transition/);
  await assert.rejects(db.query("select public.approve_campaign_content($1,$2,'')", [admin, c.id]), /invalid_transition/);
});

test("a confirmed payment funds the campaign once, then it publishes exactly one gig", async () => {
  const c = await campaign("awaiting_payment");
  const p = await payment(c.id, c.brand);
  const first = (await db.query<{ v: { newlyPaid: boolean } }>("select public.record_campaign_payment($1,'succeeded','charged','debited','{}') as v", [p])).rows[0].v;
  assert.equal(first.newlyPaid, true);
  assert.equal(await scalar<string>("select funding_status as v from public.brand_campaigns where id=$1", [c.id]), "funded");
  // Replays (webhook + return + "check again") change nothing.
  const again = (await db.query<{ v: { newlyPaid: boolean; status: string } }>("select public.record_campaign_payment($1,'failed','declined','','{}') as v", [p])).rows[0].v;
  assert.deepEqual([again.newlyPaid, again.status], [false, "succeeded"]);
  await db.query("select public.publish_funded_campaign($1,$2)", [c.id, gig]);
  assert.equal(await status(c.id), "live");
  const repeat = (await db.query<{ v: { idempotent?: boolean } }>("select public.publish_funded_campaign($1,$2) as v", [c.id, gig])).rows[0].v;
  assert.equal(repeat.idempotent, true);
  assert.equal(await scalar<number>("select count(*)::int as v from public.gigs"), 1);
});

test("one open checkout and one successful payment per campaign", async () => {
  const c = await campaign("awaiting_payment");
  await payment(c.id, c.brand);
  await assert.rejects(payment(c.id, c.brand));
  await payment(c.id, c.brand, "failed");
  await payment(c.id, c.brand, "succeeded");
  await assert.rejects(payment(c.id, c.brand, "succeeded"));
});

test("a failed payment leaves the campaign waiting, and the team can publish one paid offline", async () => {
  const c = await campaign("awaiting_payment");
  const p = await payment(c.id, c.brand);
  await db.query("select public.record_campaign_payment($1,'failed','declined','','{}')", [p]);
  assert.equal(await status(c.id), "awaiting_payment");
  await assert.rejects(db.query("select public.publish_brand_campaign($1,$2,$3,'funded','')", [brandUser, c.id, gig]), /forbidden/);
  await db.query("select public.publish_brand_campaign($1,$2,$3,'funded','Bank transfer')", [admin, c.id, gig]);
  assert.equal(await status(c.id), "live");
  assert.equal(await scalar<string>("select funding_status as v from public.brand_campaigns where id=$1", [c.id]), "funded");
});
