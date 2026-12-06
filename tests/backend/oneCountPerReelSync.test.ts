import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { realtimeTestSchema } from "./helpers/realtime";
import { placeDiscoveredReels } from "../../lib/api/socialSync";

// End to end: the sync's real reel placement against real Postgres with every migration applied. One profile is
// linked to three gigs; each link's sync sees the same reels, and every reel must land exactly once, in the right gig.
const db = new PGlite();
type Row = Record<string, unknown>;
const creator = "11111111-1111-4111-8111-111111111111";
let code = "";
const ids: Record<string, string> = {};

/** The few PostgREST calls placement makes, translated to SQL. */
function client() {
  const from = (table: string) => {
    const where: string[] = [];
    const params: unknown[] = [];
    let limit = "";
    const param = (value: unknown) => (params.push(value), `$${params.length}`);
    const run = async (sql: string, values: unknown[]) => {
      try {
        return { data: (await db.query<{ row: Row }>(sql, values)).rows.map((r) => r.row), error: null };
      } catch (error) {
        const e = error as { code?: string; message?: string };
        return { data: null, error: { code: e.code, message: e.message } };
      }
    };
    const read = () => run(`select to_jsonb(t) as row from public.${table} t${where.length ? ` where ${where.join(" and ")}` : ""}${limit}`, params);
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => (where.push(`t.${k} = ${param(v)}`), q),
      in: (k: string, v: unknown[]) => (where.push(`t.${k}::text = any(${param(v.map(String))}::text[])`), q),
      is: (k: string, v: null) => (where.push(`t.${k} is ${v === null ? "null" : "not null"}`), q),
      limit: (n: number) => ((limit = ` limit ${Number(n)}`), q),
      order: () => q,
      maybeSingle: async () => {
        const result = await read();
        return { data: result.data?.[0] ?? null, error: result.error };
      },
      insert: async (row: Row) => {
        const keys = Object.keys(row);
        const { error } = await run(`insert into public.${table}(${keys.join(",")}) values(${keys.map((_, i) => `$${i + 1}`).join(",")}) returning to_jsonb(${table}) as row`, Object.values(row));
        return { error };
      },
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => read().then(resolve, reject),
    };
    return q;
  };
  const rpc = async (name: string, args: Row) => {
    const keys = Object.keys(args);
    try {
      const { rows } = await db.query<{ value: unknown }>(`select to_jsonb(public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`).join(",")})) as value`, Object.values(args));
      return { data: rows[0]?.value, error: null };
    } catch (error) {
      const e = error as { code?: string; message?: string };
      return { data: null, error: { code: e.code, message: e.message } };
    }
  };
  return { from, rpc } as never;
}
const sb = client();

async function link(gig: string, company: string, linkedAt: string) {
  await db.query("insert into public.gigs(id,title,company,workload,payout,payout_type,gig_type) values($1,$1,$2,'Remote','₹49','Per 1k views','Content Posting')", [gig, company]);
  const app = await db.query<{ id: string }>("insert into public.gig_applications(gig_id,worker_code,status,worker_name) values($1,$2,'Accepted','Creator') returning id", [gig, code]);
  const row = await db.query<{ row: Row }>(
    "insert into public.linked_social_accounts(application_id,gig_id,worker_code,platform,handle,linked_at) values($1,$2,$3,'Instagram','same.profile',$4) returning to_jsonb(linked_social_accounts) as row",
    [app.rows[0].id, gig, code, linkedAt],
  );
  return row.rows[0].row;
}
const account = async (id: string) => (await db.query<{ row: Row }>("select to_jsonb(l) as row from public.linked_social_accounts l where id=$1", [id])).rows[0].row;
const media = (shortcode: string, postedAt: string, caption = "", form = "reel") =>
  ({ externalId: `ig:${shortcode}`, url: `https://www.instagram.com/${form}/${shortcode}/`, postedAt, caption, views: 120 });
const copies = async (shortcode: string) =>
  (await db.query<{ account_id: string; status: string }>("select account_id,status from public.social_account_posts where reel_key=$1 and duplicate_of is null", [`ig:${shortcode}`])).rows;
const sync = async (accountId: string, found: ReturnType<typeof media>[]) =>
  (await placeDiscoveredReels(sb, await account(accountId), found, "profile", new Date())).map((placed) => placed.media.externalId);

before(async () => {
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create schema storage;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');
    create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
    alter table storage.objects enable row level security;`);
  await db.exec(realtimeTestSchema);
  for (const file of (await readdir("supabase/migrations")).filter((name) => name.endsWith(".sql")).sort()) {
    await db.exec(await readFile(`supabase/migrations/${file}`, "utf8"));
  }
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'creator@example.test',now())", [creator]);
  await db.query("select public.bootstrap_worker($1)", [creator]);
  code = (await db.query<{ worker_code: string }>("select worker_code from public.profiles where id=$1", [creator])).rows[0].worker_code;
  ids.ola = String((await link("ola-gig", "Ola Cabs", "2026-12-01T06:00:00Z")).id);
  ids.tokai = String((await link("tokai-gig", "Blue Tokai Coffee Roasters", "2026-12-04T06:00:00Z")).id);
  ids.zest = String((await link("zest-gig", "Zestly", "2026-12-08T06:00:00Z")).id);
});
after(async () => { await db.close(); });

test("each link's sync sees the same reels; every reel lands once, in the gig it belongs to", async () => {
  const found = [
    media("PLAIN05", "2026-12-05T12:00:00Z", "weekend vlog"),
    media("PLAIN10", "2026-12-10T12:00:00Z", "weekend vlog"),
    media("OLA10", "2026-12-10T12:00:00Z", "office run with #OLA 🚕"),
    media("TOKAI10", "2026-12-10T12:00:00Z", "pour-over with @blue.tokai"),
    media("EARLY02", "2026-12-02T12:00:00Z", "Zestly snack"),
  ];
  // Ola's link syncs first and finds everything; only what belongs to Ola is counted as its own.
  assert.deepEqual((await sync(ids.ola, found)).sort(), ["ig:EARLY02", "ig:OLA10"]);
  // The other links see the same reels moments later: nothing new is saved.
  assert.deepEqual(await sync(ids.tokai, found), []);
  assert.deepEqual(await sync(ids.zest, found), []);

  const home = async (shortcode: string) => (await copies(shortcode)).map((row) => row.account_id);
  assert.deepEqual(await home("PLAIN05"), [ids.tokai], "no brand: the campaign current on the 5th");
  assert.deepEqual(await home("PLAIN10"), [ids.zest], "no brand: the campaign current on the 10th");
  assert.deepEqual(await home("OLA10"), [ids.ola], "the caption names Ola");
  assert.deepEqual(await home("TOKAI10"), [ids.tokai], "the caption names Blue Tokai");
  assert.deepEqual(await home("EARLY02"), [ids.ola], "Zestly wasn't linked on the 2nd");
  assert.equal(Number((await db.query<{ n: number }>("select count(*)::int as n from public.social_account_posts")).rows[0].n), 5);
  assert.equal(Number((await db.query<{ n: number }>("select count(*)::int as n from public.social_account_posts where status='submitted'")).rows[0].n), 5, "five reels, five reviews");
});

test("another link form of a counted reel is never saved again", async () => {
  await sync(ids.tokai, [media("FORMS", "2026-12-11T12:00:00Z", "", "p")]);
  assert.deepEqual(await sync(ids.ola, [media("FORMS", "2026-12-11T12:00:00Z", "", "reel")]), []);
  assert.deepEqual(await sync(ids.zest, [{ ...media("FORMS", "2026-12-11T12:00:00Z"), url: "https://instagram.com/reel/FORMS/?igsh=xyz" }]), []);
  assert.equal((await copies("FORMS")).length, 1);
});

test("links syncing at the same moment still save a new reel once", async () => {
  const reel = media("RACE", "2026-12-12T12:00:00Z", "weekend vlog");
  await Promise.all([sync(ids.ola, [reel]), sync(ids.tokai, [reel]), sync(ids.zest, [reel])]);
  assert.deepEqual((await copies("RACE")).map((row) => row.account_id), [ids.zest]);
});

test("a reel waiting under a gig that's unlinked moves to a live gig; an approved one stays put", async () => {
  await db.query("update public.linked_social_accounts set status='unlinked' where id=$1", [ids.zest]);
  // PLAIN10 waited under Zestly. Ola's link sees it on the profile and rescues it to the best live gig.
  assert.deepEqual(await sync(ids.ola, [media("PLAIN10", "2026-12-10T12:00:00Z", "weekend vlog")]), []);
  assert.deepEqual((await copies("PLAIN10")).map((row) => row.account_id), [ids.tokai], "most recent live gig on the 10th");
  assert.equal(await db.query("select action from public.audit_events where action='social_post_moved'").then((r) => r.rows.length), 1);

  // Approved reels never move, even when their gig is unlinked.
  await db.query("update public.linked_social_accounts set status='active' where id=$1", [ids.zest]);
  await db.query("update public.social_account_posts set status='approved' where reel_key='ig:RACE'");
  await db.query("update public.linked_social_accounts set status='unlinked' where id=$1", [ids.zest]);
  await sync(ids.ola, [media("RACE", "2026-12-12T12:00:00Z", "weekend vlog")]);
  assert.deepEqual(await copies("RACE"), [{ account_id: ids.zest, status: "approved" }]);
});
