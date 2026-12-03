import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

// The real client-task migration: submission rules and the one-time wallet credit. No network or live database.
const db = new PGlite();
const worker = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const admin = "33333333-3333-4333-8333-333333333333";
const app = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const otherApp = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

async function scalar<T>(query: string, values: unknown[] = []): Promise<T> {
  return (await db.query<{ value: T }>(query, values)).rows[0]?.value;
}
const submit = (email: string, who = worker, application = app, limit = 50) =>
  db.query<{ value: { id: string } }>("select public.submit_gig_task($1,$2,$3,null,null,null,$4) as value", [who, application, email, limit]).then((r) => r.rows[0].value);
const review = (id: string, decision: string, actor = admin) =>
  db.query<{ value: Record<string, unknown> }>("select public.review_gig_task($1,$2,$3,'fake','x') as value", [actor, id, decision]).then((r) => r.rows[0].value);
const fails = async (promise: Promise<unknown>, code: string) => assert.rejects(promise, (error: Error) => error.message.includes(code));

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;`);
  await db.exec(await readFile("supabase/migrations/202610040001_core.sql", "utf8"));
  const readModel = await readFile("supabase/migrations/202611110003_faster_wallet_read_model.sql", "utf8");
  const start = readModel.indexOf("create or replace function public.social_account_owner(");
  const end = readModel.indexOf("create or replace function", start + 10);
  assert.ok(start >= 0 && end > start);
  await db.exec(readModel.slice(start, end));
  await db.exec(`create or replace function public.app_is_admin(p_actor uuid) returns boolean language sql as $$ select p_actor='${admin}'::uuid $$;
    create or replace function public.notify_admin_live() returns trigger language plpgsql as $$ begin return null; end; $$;`);
  await db.exec(await readFile("supabase/migrations/202612030001_client_task_submissions.sql", "utf8"));
  await db.exec(await readFile("supabase/migrations/202612030002_client_task_withdrawals.sql", "utf8"));
});
after(async () => { await db.close(); });
beforeEach(async () => {
  await db.exec(`truncate public.audit_events, public.gig_task_submissions, public.work_items, public.gig_applications, public.gigs, public.profiles, auth.users cascade;
    insert into auth.users(id,email) values('${worker}','creator@example.test'),('${other}','second@example.test'),('${admin}','operator@example.test');
    insert into public.profiles(id,worker_code,email,role) values('${worker}','WKR-1','creator@example.test','Worker'),('${other}','WKR-2','second@example.test','Worker'),('${admin}','ADMIN','operator@example.test','Admin');
    insert into public.gigs(id,title,company,workload,payout,payout_type,gig_type) values('G1','Client outreach','Avokarto','Remote','₹150','Per task','Project'),('G2','Reels','Brand','Remote','₹50','Per post','Content Posting');
    insert into public.gig_applications(id,gig_id,worker_code,status) values('${app}','G1','WKR-1','Accepted'),('${otherApp}','G1','WKR-2','Accepted');`);
});

test("an approved creator sends a client once; nobody can send that client again on the gig", async () => {
  const first = await submit("  Client.One@Shop.example ");
  assert.equal(await scalar("select client_email as value from public.gig_task_submissions where id=$1", [first.id]), "client.one@shop.example");
  await fails(submit("client.one@shop.example"), "already_submitted");
  await fails(submit("CLIENT.ONE@shop.example", other, otherApp), "duplicate_client");
  await fails(submit("not-an-email"), "invalid_email");
  await fails(submit("creator@example.test"), "own_email");
});

test("only the application's owner, while approved, on a per-task Project gig", async () => {
  await fails(submit("a@shop.example", other, app), "not_found");
  await db.exec(`update public.gig_applications set status='Pending' where id='${app}'`);
  await fails(submit("a@shop.example"), "not_approved");
  await db.exec(`update public.gig_applications set status='Accepted', gig_id='G2' where id='${app}'`);
  await fails(submit("a@shop.example"), "not_task_gig");
  await db.exec(`update public.gig_applications set gig_id='G1' where id='${app}'; update public.profiles set active=false where id='${worker}'`);
  await fails(submit("a@shop.example"), "worker_inactive");
});

test("the daily limit counts the last 24 hours", async () => {
  await submit("a@shop.example", worker, app, 2);
  await submit("b@shop.example", worker, app, 2);
  await fails(submit("c@shop.example", worker, app, 2), "daily_limit");
  await db.exec(`update public.gig_task_submissions set submitted_at=now()-interval '25 hours'`);
  await submit("c@shop.example", worker, app, 2);
});

test("approval credits the per-task rate to the wallet exactly once", async () => {
  const { id } = await submit("a@shop.example");
  await fails(review(id, "Approved", worker), "forbidden");
  const approved = await review(id, "Approved");
  assert.equal(approved.credited, true);
  assert.equal(Number(approved.amountINR), 150);
  const again = await review(id, "Approved");
  assert.equal(again.idempotent, true);
  assert.equal(Number(await scalar<string>("select count(*) as value from public.work_items where worker_id=$1 and status='Approved'", [worker])), 1);
  assert.equal(Number(await scalar<string>("select sum(reward_inr) as value from public.work_items where worker_id=$1", [worker])), 150);
  await fails(review(id, "Rejected"), "already_paid");
  assert.equal(await scalar("select action as value from public.audit_events limit 1"), "approved_client_task");
});

test("a rejection pays nothing, can be reconsidered, and a bad payout never credits", async () => {
  const { id } = await submit("a@shop.example");
  const rejected = await review(id, "Rejected");
  assert.equal(rejected.credited, false);
  assert.equal(await scalar("select reason as value from public.gig_task_submissions where id=$1", [id]), "fake");
  assert.equal(Number(await scalar<string>("select count(*) as value from public.work_items")), 0);
  await review(id, "Approved");
  assert.equal(Number(await scalar<string>("select count(*) as value from public.work_items")), 1);

  const second = await submit("b@shop.example");
  await db.exec("update public.gigs set payout='Negotiable' where id='G1'");
  await fails(review(second.id, "Approved"), "invalid_inr_rate");
  assert.equal(await scalar("select status as value from public.gig_task_submissions where id=$1", [second.id]), "Pending");
});

test("the server can take back a client still in review, and that frees the email", async () => {
  const { id } = await submit("a@shop.example");
  await db.exec("set role service_role");
  try {
    const removed = await db.query("delete from public.gig_task_submissions where id=$1 and status='Pending' returning id", [id]);
    assert.equal(removed.rows.length, 1);
  } finally {
    await db.exec("reset role");
  }
  await submit("a@shop.example");
});
