import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { adaptiveSyncInterval, API_SYNC_INTERVAL_MS, PRIORITY_SYNC_INTERVAL_MS, storedSyncState, syncPresentation, syncPriority } from "../../lib/socialSyncSchedule";
import { mergeSyncedCount } from "../../lib/api/socialSync";

// The monotonic sync merge (202610300004) against a minimal posts table.
const db = new PGlite();
before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create table public.social_account_posts(id uuid primary key default gen_random_uuid(), caption text default '', posted_at timestamptz,
      views integer, views_captured_at timestamptz, views_source text, likes integer, comments integer, removed_at timestamptz, updated_at timestamptz default now());`);
  await db.exec(await readFile("supabase/migrations/202610300004_synced_reel_metrics.sql", "utf8"));
});
after(async () => { await db.close(); });
beforeEach(async () => { await db.exec("truncate public.social_account_posts"); });

const at = "2026-10-30T10:00:00Z";
const reel = async (values = "views, views_source, views_captured_at, likes", row = "901, 'manual', '2026-10-30T09:00:00Z', 38") =>
  (await db.query<{ id: string }>(`insert into public.social_account_posts(${values}) values(${row}) returning id`)).rows[0].id;
const apply = async (id: string, views: number | null, likes: number | null = null) =>
  (await db.query<{ value: { views: number; changed: boolean } | null }>("select public.apply_synced_post_metrics($1,$2,$3,null,'profile',$4) as value", [id, views, likes, at])).rows[0].value;
const read = async (id: string) => (await db.query<{ views: number; views_source: string; likes: number; updated_at: Date }>("select views, views_source, likes, updated_at from public.social_account_posts where id=$1", [id])).rows[0];

test("a lower public reading never replaces the team's number", async () => {
  const id = await reel();
  const before = await read(id);
  assert.deepEqual(await apply(id, 850, 30), { views: 901, changed: false });
  const after = await read(id);
  assert.equal(after.views, 901);
  assert.equal(after.views_source, "manual");
  assert.equal(after.likes, 38);
  assert.equal(after.updated_at.getTime(), before.updated_at.getTime(), "an unchanged reading writes nothing, so nobody is pinged");
});

test("a reading at least as high takes over and is stamped with its source and time", async () => {
  const id = await reel();
  assert.deepEqual(await apply(id, 1200, 41), { views: 1200, changed: true });
  const after = await read(id);
  assert.equal(after.views, 1200);
  assert.equal(after.views_source, "profile");
  assert.equal(after.likes, 41);
});

test("first readings fill empty counts, and removed reels are left alone", async () => {
  const empty = await reel("caption", "''");
  assert.deepEqual(await apply(empty, 10), { views: 10, changed: true });
  const removed = await reel("views, removed_at", "5, now()");
  assert.equal(await apply(removed, 99), null);
  assert.equal((await read(removed)).views, 5);
});

test("the in-app fallback applies the same rule", () => {
  assert.equal(mergeSyncedCount(901, 850), undefined);
  assert.equal(mergeSyncedCount(901, 901), 901);
  assert.equal(mergeSyncedCount(null, 3), 3);
  assert.equal(mergeSyncedCount(5, undefined), undefined);
});

test("recently approved reels are synced most often, idle accounts least", () => {
  const now = Date.parse(at);
  const posted = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const approved = (days: number) => ({ status: "approved", posted_at: posted(days) });
  assert.equal(syncPriority([approved(1)], now), "hot");
  assert.equal(syncPriority([approved(7)], now), "warm");
  assert.equal(syncPriority([approved(40), { status: "submitted", posted_at: posted(1) }], now), "review");
  assert.equal(syncPriority([approved(20)], now), "cool");
  assert.equal(syncPriority([approved(40)], now), "idle");
  assert.equal(syncPriority([], now), "idle");
  // Only approved reels earn: a fresh rejected or removed reel doesn't raise the priority.
  assert.equal(syncPriority([{ status: "rejected", posted_at: posted(1) }], now), "idle");
  assert.equal(syncPriority([{ ...approved(1), removed_at: posted(0) }], now), "idle");
  // A fresh approved reel outranks a pending one.
  assert.equal(syncPriority([approved(2), { status: "submitted", posted_at: posted(0) }], now), "hot");
});

test("a new creator's first reel is prioritised, on a cadence that slows as the account settles", () => {
  const now = Date.parse(at);
  const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
  // Waiting for the first reel: frequent at first, then easing off, then idle.
  assert.equal(syncPriority([], now, ago(1)), "new");
  assert.equal(syncPriority([], now, ago(4)), "settling");
  assert.equal(syncPriority([], now, ago(10)), "idle");
  // A rejected first attempt still counts as waiting for the first reel.
  assert.equal(syncPriority([{ status: "rejected", posted_at: ago(0) }], now, ago(1)), "new");
  // The first reel is posted and waiting for review: ranks right after hot, however old the account is.
  assert.equal(syncPriority([{ status: "submitted", posted_at: ago(0) }], now, ago(1)), "first_review");
  assert.equal(syncPriority([{ status: "submitted", posted_at: ago(0) }], now, ago(90)), "first_review");
  // Once anything was approved (even since removed), later pending reels are ordinary reviews.
  assert.equal(syncPriority([{ status: "approved", posted_at: ago(60), removed_at: ago(5) }, { status: "submitted", posted_at: ago(0) }], now, ago(1)), "review");
  assert.ok(PRIORITY_SYNC_INTERVAL_MS.hot < PRIORITY_SYNC_INTERVAL_MS.first_review && PRIORITY_SYNC_INTERVAL_MS.first_review < PRIORITY_SYNC_INTERVAL_MS.new);
  assert.ok(PRIORITY_SYNC_INTERVAL_MS.new < PRIORITY_SYNC_INTERVAL_MS.settling && PRIORITY_SYNC_INTERVAL_MS.settling < PRIORITY_SYNC_INTERVAL_MS.idle);

  assert.equal(adaptiveSyncInterval("Instagram", "hot"), PRIORITY_SYNC_INTERVAL_MS.hot);
  assert.equal(adaptiveSyncInterval("Instagram", "idle"), PRIORITY_SYNC_INTERVAL_MS.idle);
  assert.equal(adaptiveSyncInterval("YouTube", "hot"), API_SYNC_INTERVAL_MS, "API platforms stay within quota");
  assert.equal(adaptiveSyncInterval("YouTube", "idle"), PRIORITY_SYNC_INTERVAL_MS.idle);
});

test("an idle account on its slow schedule still reads as up to date", () => {
  const now = Date.parse(at);
  const sync = storedSyncState({ status: "active", sync_status: "ok", last_synced_at: new Date(now - 3 * 3_600_000).toISOString(), next_sync_at: new Date(now + 3 * 3_600_000).toISOString() });
  assert.equal(syncPresentation({ status: "active", platform: "Instagram", sync }, now).label, "Up to date");
});

test("an account checked on a quiet schedule still reads as up to date", () => {
  const now = Date.parse(at);
  const sync = storedSyncState({ status: "active", sync_status: "ok", last_synced_at: new Date(now - 10 * 60_000).toISOString(), next_sync_at: new Date(now + 5 * 60_000).toISOString() });
  assert.equal(syncPresentation({ status: "active", platform: "Instagram", sync }, now).label, "Up to date");
});

test("embed and reel-page readings keep the higher count of each metric", async () => {
  const { mergeReelReadings } = await import("../../lib/api/instagramProfile");
  const embed = { externalId: "ig:A", url: "https://www.instagram.com/reel/A/", views: 907, likes: 39, comments: 1 };
  const page = { externalId: "ig:A", url: "https://www.instagram.com/reel/A/", likes: 38, comments: 2, caption: "Hi" };
  assert.deepEqual(mergeReelReadings(embed, page), { ...embed, caption: "Hi", likes: 39, comments: 2 });
  assert.equal(mergeReelReadings(undefined, page), page);
});
