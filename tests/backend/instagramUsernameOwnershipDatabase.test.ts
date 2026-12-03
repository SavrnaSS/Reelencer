import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { realtimeTestSchema } from "./helpers/realtime";

const db = new PGlite();
const owner = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const admin = "33333333-3333-4333-8333-333333333333";
const migration = "202612030003_instagram_username_ownership.sql";
const linkedError = /instagram_username_already_linked/;
let ownerCode: string;

async function scalar<T>(query: string, params: unknown[] = []) {
  return (await db.query<{ value: T }>(query, params)).rows[0]?.value;
}

async function application(gig: string, creator: string, status = "Pending") {
  await db.query("insert into public.gigs(id,title,company,workload,payout,gig_type) values($1,'Reels','Test','Remote','49','Content Posting') on conflict do nothing", [gig]);
  return scalar<string>("insert into public.gig_applications(gig_id,worker_code,status,worker_name) values($1,$2,$3,'Before review') returning id as value", [gig, creator, status]);
}

const link = (appId: string, handle: string, options: { platform?: string; status?: string } = {}) => scalar<string>(
  `insert into public.linked_social_accounts(application_id,gig_id,worker_code,platform,handle,status)
   select id,gig_id,worker_code,$2,$3,$4 from public.gig_applications where id=$1 returning id as value`,
  [appId, options.platform ?? "Instagram", handle, options.status ?? "active"],
);
const available = (appId: string, handle: string) => db.query("select public.assert_instagram_username_available($1,$2)", [appId, handle]);
const appRow = (appId: string) => scalar<{ status: string; worker_name: string; decided_at: string | null }>("select to_jsonb(a) as value from public.gig_applications a where id=$1", [appId]);
async function updateApplication(actor: string, appId: string, handle: string, approve: boolean) {
  const expected = await appRow(appId);
  return scalar<{ status: string }>(
    "select public.update_gig_application_account($1,$2,$3,$4,$5,'Instagram',$6,$7,$8) as value",
    [actor, appId, expected, "After review", approve ? "Accepted" : expected.status, handle, `https://www.instagram.com/${handle}/`, approve],
  );
}

async function additionalRequest(sourceAccountId: string, handle: string) {
  return scalar<string>(`insert into public.social_account_requests(source_account_id,application_id,gig_id,worker_code,platform,handle,handle_key,profile_url,verify_code)
    select id,application_id,gig_id,worker_code,platform,$2,lower($2),'https://www.instagram.com/' || $2 || '/','RL-ABC123'
    from public.linked_social_accounts where id=$1 returning id as value`, [sourceAccountId, handle]);
}

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;`);
  await db.exec(realtimeTestSchema);
  for (const file of (await readdir("supabase/migrations")).filter(name => name.endsWith(".sql") && name < migration).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, "utf8"));
  }
  for (const [id, email] of [[owner, "owner@example.test"], [other, "other@example.test"], [admin, "admin@example.test"]]) {
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [id, email]);
    await db.query("select public.bootstrap_worker($1)", [id]);
  }
  await db.query("select public.configure_admin_owner($1,'admin@example.test','Test Admin',null)", [admin]);
  ownerCode = await scalar<string>("select worker_code as value from public.profiles where id=$1", [owner]);
  await link(await application("legacy", ownerCode, "Accepted"), " @Old.Name  ", { platform: "IG Reels", status: "unlinked" });
  await link(await application("legacy", owner, "Accepted"), "old.name");
  await link(await application("legacy", other, "Accepted"), "Shared.History");
  await link(await application("legacy-conflict", owner, "Accepted"), "@shared.history");
  await db.query(`insert into public.removed_social_accounts(account_id,platform_key,handle_key,platform,handle,worker_code,reason,block_relink)
    values(gen_random_uuid(),'instagram','removed.history','Instagram','Removed.History',$1,'creator_request',false)`, [ownerCode]);
  await db.exec(await readFile(`supabase/migrations/${migration}`, "utf8"));
});
after(async () => { await db.close(); });

test("existing links and removal history reserve normalized usernames for the same creator across aliases", async () => {
  const mine = await application("backfill", owner);
  const theirs = await application("backfill", other);
  for (const handle of ["\t@ OLD.NAME \t", "@Removed.History"]) {
    await available(mine, handle);
    await assert.rejects(available(theirs, handle), linkedError);
  }
  assert.ok(await link(theirs, "Old.Name", { platform: "YouTube" }));
  for (const appId of [mine, theirs]) await assert.rejects(available(appId, "shared.history"), linkedError);
  assert.equal(await scalar<number>("select count(*)::int as value from public.linked_social_accounts where public.instagram_username_key(handle)='shared.history'"), 2);
});

test("only approval reserves the username and a conflicting approval leaves the application pending", async () => {
  const first = await application("approval", ownerCode);
  const second = await application("approval", other);
  await updateApplication(owner, first, "once.linked", false);
  await available(second, "once.linked");
  await assert.rejects(updateApplication(owner, first, "once.linked", true), /forbidden/);
  assert.equal((await updateApplication(admin, second, "once.linked", true)).status, "Accepted");
  const before = await appRow(first);
  await assert.rejects(updateApplication(admin, first, "@Once.Linked", true), linkedError);
  await assert.rejects(updateApplication(owner, first, "once.linked", false), linkedError);
  assert.deepEqual(await appRow(first), before);
  assert.equal(await scalar<number>("select count(*)::int as value from public.linked_social_accounts where application_id=$1", [first]), 0);
});

test("renaming, unlinking and removing a link preserve ownership without claiming an ignored upsert", async () => {
  const original = await application("history", owner, "Accepted");
  const mine = await application("history-other", ownerCode);
  const theirs = await application("history", other);
  const accountId = await link(original, "before.rename");
  await db.query(`insert into public.linked_social_accounts(application_id,gig_id,worker_code,platform,handle)
    values($1,'history',$2,'Instagram','ignored.handle') on conflict(application_id,request_key) do nothing`, [original, owner]);
  await available(theirs, "ignored.handle");
  await db.query("update public.linked_social_accounts set status='unlinked' where id=$1", [accountId]);
  await assert.rejects(link(theirs, "before.rename"), linkedError);
  await db.query("update public.linked_social_accounts set handle='after.rename', status='active' where id=$1", [accountId]);
  await db.query("select public.remove_linked_account($1,$2,'after.rename','creator_request','',false)", [admin, accountId]);
  for (const handle of ["before.rename", "after.rename"]) {
    await assert.rejects(available(theirs, handle), linkedError);
    await available(mine, handle);
  }
  assert.ok(await link(mine, "after.rename"));
});

test("additional-account requests roll back conflicts and may be rejected after another creator links the username", async () => {
  const mine = await application("extras", owner, "Accepted");
  const theirs = await application("extras", other, "Accepted");
  const source = await link(mine, "extras.source");
  const requestId = await additionalRequest(source, "extras.conflict");
  await link(theirs, "extras.conflict");
  const review = async (id: string) => {
    const expected = await scalar<object>("select to_jsonb(r) as value from public.social_account_requests r where id=$1", [id]);
    return scalar<{ status: string; linked_account_id: string }>("select public.approve_social_account_request($1,$2,$3,'') as value", [admin, id, expected]);
  };
  await assert.rejects(review(requestId), linkedError);
  assert.equal(await scalar<string>("select status as value from public.social_account_requests where id=$1", [requestId]), "pending");
  await db.query("update public.social_account_requests set status='changes_requested' where id=$1", [requestId]);
  await assert.rejects(db.query("update public.social_account_requests set status='pending' where id=$1", [requestId]), linkedError);
  await db.query("update public.social_account_requests set status='rejected' where id=$1", [requestId]);
  await assert.rejects(additionalRequest(source, "extras.conflict"), linkedError);
  const approved = await review(await additionalRequest(source, "extras.available"));
  assert.equal(approved.status, "approved");
  assert.ok(approved.linked_account_id);
  await assert.rejects(available(theirs, "extras.available"), linkedError);
});

test("browser roles cannot read reservations or call the availability check", async () => {
  const appId = await application("permissions", owner);
  await db.exec("set role authenticated");
  try {
    await assert.rejects(db.query("select * from public.instagram_username_owners"), /permission denied/);
    await assert.rejects(available(appId, "old.name"), /permission denied/);
  } finally {
    await db.exec("reset role");
  }
});
