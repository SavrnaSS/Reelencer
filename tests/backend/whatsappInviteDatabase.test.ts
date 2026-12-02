import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

// Per-gig WhatsApp auto-invites against the real migrations: only WhatsApp links are stored, each application is
// queued once, due invites are claimed by exactly one sender, and a crashed sender's lease is reclaimed.
const db = new PGlite();
const admin = "33333333-3333-4333-8333-333333333333";
const GROUP = "https://chat.whatsapp.com/AbCdEfGhIjKlMnOpQrStUv";

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;`);
  await db.exec(await readFile("supabase/migrations/202610040001_core.sql", "utf8"));
  await db.exec(`insert into auth.users(id,email) values('${admin}','operator@example.test');`);
  await db.exec(await readFile("supabase/migrations/202612020001_gig_whatsapp_auto_invites.sql", "utf8"));
});
after(async () => { await db.close(); });
beforeEach(async () => { await db.exec("truncate public.whatsapp_invite_deliveries, public.gig_whatsapp_invites, public.gig_applications, public.gigs cascade;"); });

async function gig() {
  return (await db.query<{ id: string }>(
    "insert into public.gigs(title,company,workload,payout) values('Reel posting','Lumi','10 creators','₹500') returning id",
  )).rows[0].id;
}
let worker = 0;
async function application(gigId: string) {
  worker += 1;
  return (await db.query<{ id: string }>("insert into public.gig_applications(gig_id,worker_code) values($1,$2) returning id", [gigId, `W${worker}`])).rows[0].id;
}
const claim = async (limit = 25, app: string | null = null) =>
  (await db.query<{ application_id: string; attempts: number; status: string }>("select * from public.claim_whatsapp_invites($1,$2)", [limit, app])).rows;

test("only WhatsApp links and sane delays can be saved for a gig", async () => {
  const g = await gig();
  await db.query("insert into public.gig_whatsapp_invites(gig_id,whatsapp_link,owner_id) values($1,$2,$3)", [g, GROUP, admin]);
  const row = (await db.query<{ delay_seconds: number; enabled: boolean }>("select delay_seconds,enabled from public.gig_whatsapp_invites where gig_id=$1", [g])).rows[0];
  assert.deepEqual(row, { delay_seconds: 50, enabled: true });
  for (const link of ["https://evil.com/x", "http://chat.whatsapp.com/AbCdEfGhIjKl", "javascript:alert(1)"]) {
    await assert.rejects(db.query("update public.gig_whatsapp_invites set whatsapp_link=$2 where gig_id=$1", [g, link]), /check/i, link);
  }
  await assert.rejects(db.query("update public.gig_whatsapp_invites set delay_seconds=-1 where gig_id=$1", [g]), /check/i);
});

test("an application is queued at most once", async () => {
  const g = await gig();
  const a = await application(g);
  await db.query("insert into public.whatsapp_invite_deliveries(application_id,gig_id,due_at) values($1,$2,now())", [a, g]);
  await db.query("insert into public.whatsapp_invite_deliveries(application_id,gig_id,due_at) values($1,$2,now()) on conflict do nothing", [a, g]);
  assert.equal((await db.query("select 1 from public.whatsapp_invite_deliveries")).rows.length, 1);
});

test("only due invites are claimed, and each claim is exclusive", async () => {
  const g = await gig();
  const due = await application(g);
  const later = await application(g);
  await db.query("insert into public.whatsapp_invite_deliveries(application_id,gig_id,due_at) values($1,$2,now() - interval '1 second'),($3,$2,now() + interval '50 seconds')", [due, g, later]);

  const first = await claim();
  assert.deepEqual(first.map((r) => [r.application_id, r.status, r.attempts]), [[due, "sending", 1]]);
  assert.deepEqual(await claim(), [], "a leased invite is not handed to a second sender");
  assert.deepEqual(await claim(25, later), [], "a not-yet-due invite is never claimed early");
});

test("a sender that crashed loses its lease and the invite is retried", async () => {
  const g = await gig();
  const a = await application(g);
  await db.query("insert into public.whatsapp_invite_deliveries(application_id,gig_id,due_at) values($1,$2,now())", [a, g]);
  await claim();
  await db.query("update public.whatsapp_invite_deliveries set locked_until = now() - interval '1 second' where application_id=$1", [a]);
  const retry = await claim();
  assert.deepEqual(retry.map((r) => [r.application_id, r.attempts]), [[a, 2]]);
});

test("sent, skipped and failed invites are never claimed again", async () => {
  const g = await gig();
  for (const status of ["sent", "skipped", "failed"]) {
    const a = await application(g);
    await db.query("insert into public.whatsapp_invite_deliveries(application_id,gig_id,due_at,status) values($1,$2,now() - interval '1 minute',$3)", [a, g, status]);
  }
  assert.deepEqual(await claim(), []);
});

test("deleting an application or gig cleans up its invites", async () => {
  const g = await gig();
  const a = await application(g);
  await db.query("insert into public.gig_whatsapp_invites(gig_id,whatsapp_link,owner_id) values($1,$2,$3)", [g, GROUP, admin]);
  await db.query("insert into public.whatsapp_invite_deliveries(application_id,gig_id,due_at) values($1,$2,now())", [a, g]);
  await db.query("delete from public.gig_applications where id=$1", [a]);
  assert.equal((await db.query("select 1 from public.whatsapp_invite_deliveries")).rows.length, 0);
});

test("browsers can't read or call the invite tables", async () => {
  const grants = await db.query<{ grantee: string }>(
    "select grantee from information_schema.role_table_grants where table_name in ('gig_whatsapp_invites','whatsapp_invite_deliveries') and grantee in ('anon','authenticated')",
  );
  assert.equal(grants.rows.length, 0);
  const exec = await db.query<{ ok: boolean }>("select has_function_privilege('authenticated','public.claim_whatsapp_invites(integer,uuid)','execute') as ok");
  assert.equal(exec.rows[0].ok, false);
});
