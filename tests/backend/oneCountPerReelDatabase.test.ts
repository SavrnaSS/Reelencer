import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { realtimeTestSchema } from "./helpers/realtime";

// One reel counts once, however many gigs its profile is linked to: the backfill, the one-record rule and moves.
const db = new PGlite();
const owner = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const admin = "33333333-3333-4333-8333-333333333333";
const migration = "202612060001_one_count_per_reel.sql";
const codes: Record<string, string> = {};
const ids: Record<string, string> = {};

async function scalar<T>(query: string, params: unknown[] = []) {
  return (await db.query<{ value: T }>(query, params)).rows[0]?.value;
}
async function link(creator: string, handle: string, gig: string, linkedAt = "2026-12-01T06:00:00Z") {
  await db.query("insert into public.gigs(id,title,company,workload,payout,payout_type,gig_type) values($1,$1,'Brand','Remote','₹49','Per 1k views','Content Posting') on conflict do nothing", [gig]);
  const app = await scalar<string>("insert into public.gig_applications(gig_id,worker_code,status,worker_name) values($1,$2,'Accepted','Creator') returning id as value", [gig, creator]);
  return scalar<string>(
    "insert into public.linked_social_accounts(application_id,gig_id,worker_code,platform,handle,linked_at) values($1,$2,$3,'Instagram',$4,$5) returning id as value",
    [app, gig, creator, handle, linkedAt],
  );
}
const reel = (account: string, url: string, status = "submitted", views = 2000) =>
  scalar<string>("insert into public.social_account_posts(account_id,url,posted_at,status,views,source) values($1,$2,'2026-12-03T10:00:00Z',$3,$4,'profile') returning id as value", [account, url, status, views]);
const approve = (post: string) => db.query("select public.approve_social_post_and_credit($1,$2,'ok')", [admin, post]);
const post = (id: string) => scalar<Record<string, unknown>>("select to_jsonb(p) as value from public.social_account_posts p where id=$1", [id]);
const move = (postId: string, account: string, by = "creator", actor: string | null = null) =>
  db.query("select public.move_social_post($1,$2,$3,$4) as value", [postId, account, by, actor]);
const fails = (promise: Promise<unknown>, code: RegExp) => assert.rejects(promise, (error: Error) => code.test(error.message));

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

  // Before the migration: one profile linked to two gigs, and the same reels saved on both.
  ids.gigA = await link(codes[owner], "same.profile", "gig-a", "2026-12-01T06:00:00Z");
  ids.gigB = await link(codes[owner], "same.profile", "gig-b", "2026-12-02T06:00:00Z");
  ids.theirs = await link(codes[other], "their.profile", "gig-c");
  // Paid on A; found again on B under a share link.
  ids.paidA = await reel(ids.gigA, "https://www.instagram.com/reel/PAID1/");
  await approve(ids.paidA);
  ids.paidB = await reel(ids.gigB, "https://instagram.com/reel/PAID1/?igsh=abc");
  // Waiting on both: the older copy stays, the other closes.
  ids.waitA = await reel(ids.gigA, "https://www.instagram.com/reel/WAIT1/");
  ids.waitB = await reel(ids.gigB, "https://www.instagram.com/p/WAIT1/");
  // Rejected on A ("not for this gig"), waiting on B: the waiting copy is the useful one.
  ids.rejA = await reel(ids.gigA, "https://www.instagram.com/reel/REJ1/", "rejected");
  ids.rejB = await reel(ids.gigB, "https://www.instagram.com/reel/REJ1/");
  // Paid on both before the fix: neither is changed, the later one is flagged.
  ids.twiceA = await reel(ids.gigA, "https://www.instagram.com/reel/TWICE1/");
  await approve(ids.twiceA);
  ids.twiceB = await reel(ids.gigB, "https://www.instagram.com/reel/TWICE1/");
  await approve(ids.twiceB);
  ids.credits = String(await scalar<string>("select count(*) as value from public.work_items"));

  await db.exec(await readFile(`supabase/migrations/${migration}`, "utf8"));
});
after(async () => { await db.close(); });

test("reel keys ignore link form but keep the shortcode's case", async () => {
  const key = (url: string) => scalar<string>("select public.social_reel_key($1) as value", [url]);
  assert.equal(await key("https://www.instagram.com/reel/AbC_1-x/?igsh=1"), "ig:AbC_1-x");
  assert.equal(await key("https://m.instagram.com/someone/p/AbC_1-x"), "ig:AbC_1-x");
  assert.equal(await key("https://instagram.com/reels/AbC_1-x/"), "ig:AbC_1-x");
  assert.equal(await key("https://www.youtube.com/watch?feature=share&v=dQw4w9WgXcQ"), "yt:dQw4w9WgXcQ");
  assert.equal(await key("https://youtu.be/dQw4w9WgXcQ?t=3"), "yt:dQw4w9WgXcQ");
  assert.equal(await key("https://youtube.com/shorts/dQw4w9WgXcQ"), "yt:dQw4w9WgXcQ");
  assert.equal(await key("https://www.tiktok.com/@me/video/123456"), "tt:123456");
  assert.equal(await key("https://Example.com/Clip/9/?x=1#t"), "url:https://example.com/clip/9");
});

test("the backfill keeps one counted copy per reel and never touches money", async () => {
  const paidB = await post(ids.paidB);
  assert.equal(paidB.duplicate_of, ids.paidA);
  assert.equal(paidB.status, "rejected");
  assert.match(String(paidB.review_note), /each reel counts once/);
  assert.equal((await post(ids.paidA)).duplicate_of, null);

  assert.equal((await post(ids.waitA)).duplicate_of, null);
  assert.equal((await post(ids.waitA)).status, "submitted");
  assert.equal((await post(ids.waitB)).duplicate_of, ids.waitA);

  assert.equal((await post(ids.rejB)).duplicate_of, null, "a waiting copy wins over a rejection");
  assert.equal((await post(ids.rejB)).status, "submitted");
  assert.equal((await post(ids.rejA)).duplicate_of, ids.rejB);

  const twiceB = await post(ids.twiceB);
  assert.equal(twiceB.duplicate_of, ids.twiceA);
  assert.equal(twiceB.status, "approved", "a copy with money attached is left for the team");
  assert.equal(String(await scalar<string>("select count(*) as value from public.work_items")), ids.credits);
  assert.equal(Number(await scalar("select count(*) as value from public.social_account_posts where status='submitted'")), 2);
});

test("the same reel can't be saved again anywhere, in any link form", async () => {
  await fails(reel(ids.gigB, "https://www.instagram.com/reel/PAID1/"), /duplicate|unique/);
  await fails(reel(ids.theirs, "https://m.instagram.com/p/WAIT1/"), /duplicate|unique/);
  // A new reel saves once.
  const fresh = await reel(ids.gigB, "https://www.instagram.com/reel/NEW1/");
  assert.equal((await post(fresh)).reel_key, "ig:NEW1");
  // A copy that isn't counted can't be approved or sent back to review.
  await fails(approve(ids.waitB), /reel_counted_elsewhere/);
  await fails(db.query("update public.social_account_posts set status='submitted' where id=$1", [ids.paidB]), /reel_counted_elsewhere/);
});

test("a reel moves between the profile's gigs only before it earns", async () => {
  const moved = await scalar<{ moved: boolean; from: string; post: { account_id: string; status: string } }>(
    "select public.move_social_post($1,$2,'creator') as value", [ids.waitA, ids.gigB]);
  assert.equal(moved.moved, true);
  assert.equal(moved.from, ids.gigA);
  assert.equal(moved.post.account_id, ids.gigB);
  assert.equal(moved.post.status, "submitted");
  assert.equal(await scalar("select action as value from public.audit_events where resource_id=$1 and action='social_post_moved'", [ids.waitA]), "social_post_moved");

  await fails(move(ids.paidA, ids.gigB, "admin", admin), /reel_already_reviewed/);
  await fails(move(ids.paidB, ids.gigA, "admin", admin), /reel_counted_elsewhere/);
  await fails(move(ids.rejB, ids.theirs, "admin", admin), /reel_move_other_profile/);
  await fails(move(ids.rejB, ids.gigA, "admin", owner), /forbidden/);

  // Creators move only what's waiting; the team can also move a rejected reel, which goes back to review.
  await db.query("update public.social_account_posts set status='rejected', review_note='Not for this gig' where id=$1", [ids.rejB]);
  await fails(move(ids.rejB, ids.gigA), /reel_already_reviewed/);
  const byAdmin = await scalar<{ post: { status: string; review_note: string } }>("select public.move_social_post($1,$2,'admin',$3) as value", [ids.rejB, ids.gigA, admin]);
  assert.equal(byAdmin.post.status, "submitted");
  assert.equal(byAdmin.post.review_note, "");

  // Sync only rescues a reel waiting under a link that has been unlinked.
  await fails(move(ids.waitA, ids.gigA, "sync"), /reel_already_reviewed/);
  await db.query("update public.linked_social_accounts set status='unlinked' where id=$1", [ids.gigB]);
  const rescued = await scalar<{ post: { account_id: string } }>("select public.move_social_post($1,$2,'sync') as value", [ids.waitA, ids.gigA]);
  assert.equal(rescued.post.account_id, ids.gigA);
  // Nothing moves onto an unlinked link.
  await fails(move(ids.rejB, ids.gigB, "admin", admin), /claim_account_inactive/);
});
