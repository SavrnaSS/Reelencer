import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { realtimeTestSchema } from "./helpers/realtime";

// The account-identity migration on top of every earlier one: renames follow the platform's permanent ID.
const db = new PGlite();
const owner = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const admin = "33333333-3333-4333-8333-333333333333";
const migration = "202612030004_social_account_identity.sql";
const codes: Record<string, string> = {};
const seeded: Record<string, string> = {};

async function scalar<T>(query: string, params: unknown[] = []) {
  return (await db.query<{ value: T }>(query, params)).rows[0]?.value;
}
async function application(gig: string, creator: string) {
  await db.query("insert into public.gigs(id,title,company,workload,payout,gig_type) values($1,'Reels','Test','Remote','49','Content Posting') on conflict do nothing", [gig]);
  return scalar<string>("insert into public.gig_applications(gig_id,worker_code,status,worker_name) values($1,$2,'Accepted','Creator') returning id as value", [gig, creator]);
}
async function link(creator: string, handle: string, { platform = "Instagram", ...values }: Record<string, string> = {}) {
  const app = await application(`gig-${handle}`, creator);
  const columns = Object.keys(values);
  return scalar<string>(
    `insert into public.linked_social_accounts(application_id,gig_id,worker_code,platform,handle${columns.map((c) => `,${c}`).join("")})
     select id,gig_id,worker_code,$2,$3${columns.map((_, i) => `,$${i + 4}`).join("")} from public.gig_applications where id=$1 returning id as value`,
    [app, platform, handle, ...Object.values(values)],
  );
}
const account = (id: string) => scalar<Record<string, unknown>>("select to_jsonb(l) as value from public.linked_social_accounts l where id=$1", [id]);
const rename = (id: string, expected: string, next: string, platformUserId = "", detectedBy = "sync", actor: string | null = null, token: string | null = null) =>
  db.query("select public.rename_linked_social_account($1,$2,$3,$4,$5,$6,'test',$7,$8) as value", [id, expected, next, `https://www.instagram.com/${next}/`, platformUserId, detectedBy, actor, token]);
const fails = (promise: Promise<unknown>, code: string) => assert.rejects(promise, (error: Error) => error.message.includes(code));

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;`);
  await db.exec(realtimeTestSchema);
  for (const file of (await readdir("supabase/migrations")).filter((name) => name.endsWith(".sql") && name < migration).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, "utf8"));
  }
  for (const [id, email] of [[owner, "owner@example.test"], [other, "other@example.test"], [admin, "admin@example.test"]]) {
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [id, email]);
    await db.query("select public.bootstrap_worker($1)", [id]);
    codes[id] = await scalar<string>("select worker_code as value from public.profiles where id=$1", [id]);
  }
  await db.query("select public.configure_admin_owner($1,'admin@example.test','Test Admin',null)", [admin]);

  // Data from before the migration: which known IDs are safe to adopt.
  seeded.youtube = await link(codes[owner], "tube.one", { platform: "YouTube", external_id: "UC1234567890123456789012" });
  seeded.publicIg = await link(codes[owner], "public.one", { external_id: "1001", sync_provider: "profile" });
  seeded.metaIg = await link(codes[owner], "meta.one", { external_id: "17841400000000001", sync_provider: "meta" });
  seeded.twinA = await link(codes[owner], "twin.a", { external_id: "2002", sync_provider: "profile" });
  seeded.twinB = await link(codes[other], "twin.b", { external_id: "2002", sync_provider: "profile" });
  await db.exec(await readFile(`supabase/migrations/${migration}`, "utf8"));
});
after(async () => { await db.close(); });

test("backfill adopts public-namespace IDs only, and never two live links with one ID", async () => {
  assert.equal((await account(seeded.youtube)).platform_user_id, "UC1234567890123456789012");
  assert.equal((await account(seeded.publicIg)).platform_user_id, "1001");
  assert.equal((await account(seeded.metaIg)).platform_user_id, "", "a Meta API ID is a different namespace");
  assert.equal((await account(seeded.twinA)).platform_user_id, "");
  assert.equal((await account(seeded.twinB)).platform_user_id, "");
  await assert.rejects(db.query("update public.linked_social_accounts set platform_user_id='1001' where id=$1", [seeded.twinA]), /unique|duplicate/);
});

test("a rename moves the link, keeps the ID, records history and reserves both names to the owner", async () => {
  const id = await link(codes[owner], "first.name", { platform_user_id: "3003" });
  await db.query("update public.linked_social_accounts set sync_error='old',sync_failures=4 where id=$1", [id]);
  await rename(id, "first.name", "second.name", "3003");
  const renamed = await account(id);
  assert.equal(renamed.handle, "second.name");
  assert.equal(renamed.profile_url, "https://www.instagram.com/second.name/");
  assert.equal(renamed.platform_user_id, "3003");
  assert.equal(renamed.sync_failures, 0);
  assert.equal(renamed.sync_status, "pending");
  const history = await scalar<Record<string, unknown>>("select to_jsonb(h) as value from public.social_account_handle_history h where account_id=$1", [id]);
  assert.equal(history.old_handle, "first.name");
  assert.equal(history.new_handle, "second.name");
  assert.equal(await scalar("select action as value from public.audit_events where resource_id=$1", [id]), "social_account_renamed");

  // Another creator can't take either name; the owner still can.
  const theirs = await application("other-gig", codes[other]);
  const mine = await application("own-gig", codes[owner]);
  for (const name of ["first.name", "second.name"]) {
    await fails(db.query("select public.assert_instagram_username_available($1,$2)", [theirs, name]), "instagram_username_already_linked");
    await db.query("select public.assert_instagram_username_available($1,$2)", [mine, name]);
  }
  // Renaming to the current name is a no-op.
  await rename(id, "second.name", "Second.Name", "3003");
  assert.equal(Number(await scalar("select count(*) as value from public.social_account_handle_history where account_id=$1", [id])), 1);
});

test("renames are refused when they could move a link onto a different account", async () => {
  const id = await link(codes[owner], "guarded.name", { platform_user_id: "4004" });
  await fails(rename(id, "stale.name", "new.guarded", "4004"), "invalid_transition");
  await fails(rename(id, "guarded.name", "new.guarded", "9999"), "identity_mismatch");
  await link(codes[other], "taken.live");
  await fails(rename(id, "guarded.name", "taken.live", "4004"), "profile_already_linked");
  await link(codes[other], "theirs.reserved", { status: "unlinked" });
  await fails(rename(id, "guarded.name", "theirs.reserved", "4004"), "instagram_username_already_linked");
  await fails(rename(id, "guarded.name", "bad name!", "4004"), "invalid_input");
  await fails(rename(id, "guarded.name", "admin.pick", "4004", "admin", owner), "forbidden");
  await rename(id, "guarded.name", "admin.pick", "4004", "admin", admin);

  // A running sync only renames while it still holds the account's lease.
  await db.query("update public.linked_social_accounts set sync_lock_token=gen_random_uuid() where id=$1", [id]);
  await fails(rename(id, "admin.pick", "lease.name", "4004", "sync", null, "00000000-0000-4000-8000-000000000000"), "lease_expired");
  assert.equal((await account(id)).handle, "admin.pick");
});

test("a profile that went missing comes back under its new name; a removed one stays removed", async () => {
  // Earlier tests filled this creator's live accounts; the 6-account limit applies to a restore.
  await db.query("update public.linked_social_accounts set status='unlinked' where worker_code=$1 and status<>'unlinked'", [codes[owner]]);
  const missing = await link(codes[owner], "gone.name", { status: "unlinked", profile_health: JSON.stringify({ status: "missing", missingChecks: 2 }) });
  await rename(missing, "gone.name", "back.name", "5005");
  const restored = await account(missing);
  assert.equal(restored.status, "active");
  assert.equal(restored.platform_user_id, "5005");
  assert.equal((restored.profile_health as { status: string }).status, "healthy");

  const removed = await link(codes[owner], "removed.name", { status: "unlinked" });
  await fails(rename(removed, "removed.name", "removed.new"), "invalid_transition");

  // The same platform account can't come back while it is already live under another link.
  const twin = await link(codes[owner], "twin.missing", { status: "unlinked", platform_user_id: "5005", profile_health: JSON.stringify({ status: "missing", missingChecks: 2 }) });
  await fails(rename(twin, "twin.missing", "twin.found", "5005"), "profile_already_linked");
});

test("the first ID read is recorded once; a second live link with it is refused", async () => {
  const id = await link(codes[owner], "fresh.name");
  const token = "00000000-0000-4000-8000-0000000000aa";
  await db.query("update public.linked_social_accounts set sync_lock_token=$2 where id=$1", [id, token]);
  assert.equal(await scalar("select public.record_social_account_identity($1,'6006',$2) as value", [id, token]), true);
  assert.equal(await scalar("select public.record_social_account_identity($1,'7007',$2) as value", [id, token]), false);
  assert.equal((await account(id)).platform_user_id, "6006");
  const twin = await link(codes[other], "fresh.twin", { sync_lock_token: token });
  assert.equal(await scalar("select public.record_social_account_identity($1,'6006',$2) as value", [twin, token]), false);
  assert.equal((await account(twin)).platform_user_id, "");
});

test("missing profiles are claimed for a rename lookup at most every six hours", async () => {
  await db.exec("update public.linked_social_accounts set identity_checked_at=now() where status='unlinked'");
  const missing = await link(codes[owner], "lookup.me", { status: "unlinked", profile_health: JSON.stringify({ status: "missing", missingChecks: 2 }) });
  const first = await db.query<{ id: string }>("select id from public.claim_social_identity_rechecks(5)");
  assert.deepEqual(first.rows.map((r) => r.id), [missing]);
  assert.equal((await db.query("select id from public.claim_social_identity_rechecks(5)")).rows.length, 0);
  await db.query("update public.linked_social_accounts set identity_checked_at=now()-interval '7 hours' where id=$1", [missing]);
  assert.equal((await db.query("select id from public.claim_social_identity_rechecks(5)")).rows.length, 1);
});
