import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

// Priority claiming against the real migrations: accounts with recently approved reels are synced first, a slow
// tier is delayed but never starved, and the one-time backlog spread only moves idle accounts.
const db = new PGlite();
let migration = "";
before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table public.linked_social_accounts(id uuid primary key default gen_random_uuid(), platform text not null, handle text default 'creator', status text default 'active', sync_status text default 'pending', last_synced_at timestamptz, linked_at timestamptz default now());
    create table public.social_account_snapshots(account_id uuid, captured_at timestamptz, source text);
    create table public.social_account_posts(id uuid primary key default gen_random_uuid(), account_id uuid not null, status text not null, posted_at timestamptz, removed_at timestamptz);
    create function public.notify_admin_live() returns trigger language plpgsql as $$begin return null; end;$$;`);
  await db.exec(await readFile("supabase/migrations/202610250001_background_social_sync.sql", "utf8"));
  migration = await readFile("supabase/migrations/202612020002_social_sync_priority.sql", "utf8");
  await db.exec(migration);
});
after(async () => { await db.close(); });
beforeEach(async () => { await db.exec("truncate public.linked_social_accounts, public.social_account_posts"); });

// Accounts are linked 30 days ago unless a test is about newly linked accounts.
async function account(due = "now() - interval '1 minute'", linkedDaysAgo = 30) {
  return (await db.query<{ id: string }>(
    `insert into public.linked_social_accounts(platform,next_sync_at,linked_at) values('Instagram', ${due}, now() - make_interval(days => $1)) returning id`,
    [linkedDaysAgo],
  )).rows[0].id;
}
async function reel(accountId: string, status: string, daysAgo: number, removed = false) {
  await db.query(
    `insert into public.social_account_posts(account_id,status,posted_at,removed_at) values($1,$2,now() - make_interval(days => $3), ${removed ? "now()" : "null"})`,
    [accountId, status, daysAgo],
  );
}
const claim = async (limit = 12) => (await db.query<{ id: string }>("select id from public.claim_social_sync_accounts($1,null,false,false)", [limit])).rows.map((r) => r.id);
const priority = async (id: string) => (await db.query<{ p: number }>("select public.social_sync_priority($1) as p", [id])).rows[0].p;

test("each account's rank follows its reels", async () => {
  const hot = await account(); await reel(hot, "approved", 1);
  const warm = await account(); await reel(warm, "approved", 7);
  const review = await account(); await reel(review, "submitted", 1); await reel(review, "approved", 40);
  const cool = await account(); await reel(cool, "approved", 20);
  const idle = await account(); await reel(idle, "rejected", 1);
  const removed = await account(); await reel(removed, "approved", 1, true);
  assert.deepEqual(await Promise.all([hot, warm, review, cool, idle, removed].map(priority)), [0, 3, 4, 5, 7, 7]);
});

test("a new creator's first reel ranks right after hot, and waiting for it eases off as the account settles", async () => {
  const firstReview = await account("now() - interval '1 minute'", 60); await reel(firstReview, "submitted", 0);
  const fresh = await account("now() - interval '1 minute'", 1);
  const freshRejected = await account("now() - interval '1 minute'", 1); await reel(freshRejected, "rejected", 0);
  const settling = await account("now() - interval '1 minute'", 4);
  const old = await account("now() - interval '1 minute'", 10);
  const veteran = await account("now() - interval '1 minute'", 1); await reel(veteran, "approved", 60, true); await reel(veteran, "submitted", 0);
  assert.deepEqual(await Promise.all([firstReview, fresh, freshRejected, settling, old, veteran].map(priority)), [1, 2, 2, 6, 7, 4]);
});

test("first reels are claimed before established accounts' routine checks", async () => {
  const cool = await account("now() - interval '3 hours'"); await reel(cool, "approved", 20);
  const warm = await account("now() - interval '2 hours'"); await reel(warm, "approved", 7);
  const fresh = await account("now() - interval '5 minutes'", 1);
  const firstReview = await account("now() - interval '1 minute'", 60); await reel(firstReview, "submitted", 0);
  const hot = await account("now() - interval '1 minute'"); await reel(hot, "approved", 1);
  assert.deepEqual(await claim(5), [hot, firstReview, fresh, warm, cool]);
});

test("when more accounts are due than fit in a run, recently approved reels go first", async () => {
  // Idle accounts became due first, so the old oldest-first order would have taken them.
  const idle = await Promise.all([1, 2, 3].map(() => account("now() - interval '3 hours'")));
  const cool = await account("now() - interval '2 hours'"); await reel(cool, "approved", 20);
  const warm = await account("now() - interval '10 minutes'"); await reel(warm, "approved", 7);
  const hot = await account("now() - interval '1 minute'"); await reel(hot, "approved", 1);
  assert.deepEqual(await claim(3), [hot, warm, cool]);
  assert.deepEqual((await claim(12)).sort(), [...idle].sort(), "the idle accounts still follow in the next run");
});

test("an account overdue by more than a day is lifted ahead of slower tiers, so nothing starves", async () => {
  const starving = await account("now() - interval '2 days'");
  const cool = await account("now() - interval '5 minutes'"); await reel(cool, "approved", 20);
  const hot = await account("now() - interval '1 minute'"); await reel(hot, "approved", 1);
  assert.deepEqual(await claim(3), [hot, starving, cool]);
});

test("accounts not yet due are never claimed, whatever their rank", async () => {
  const hot = await account("now() + interval '4 minutes'"); await reel(hot, "approved", 1);
  assert.deepEqual(await claim(), []);
});

test("the one-time backlog spread moves only idle accounts, within the next 8 hours", async () => {
  const idle = await account("now() - interval '4 days'");
  const hot = await account("now() - interval '4 days'"); await reel(hot, "approved", 1);
  const pending = await account("now() - interval '4 days'"); await reel(pending, "submitted", 2);
  await db.exec(migration);
  const due = async (id: string) => (await db.query<{ s: number }>("select extract(epoch from next_sync_at - now())::float8 as s from public.linked_social_accounts where id=$1", [id])).rows[0].s;
  const idleIn = await due(idle);
  assert.ok(idleIn > 0 && idleIn <= 8 * 3600, `idle account rescheduled within 8 h (got ${idleIn}s)`);
  assert.ok((await due(hot)) < 0, "hot account stays due now");
  assert.ok((await due(pending)) < 0, "pending-review account stays due now");
});

test("browsers can't call the priority functions", async () => {
  for (const fn of ["public.social_sync_priority(uuid)", "public.claim_social_sync_accounts(integer,uuid,boolean,boolean)"]) {
    const r = await db.query<{ ok: boolean }>(`select has_function_privilege('authenticated','${fn}','execute') as ok`);
    assert.equal(r.rows[0].ok, false, fn);
  }
});
