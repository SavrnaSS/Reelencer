import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { syncAccount } from "../../lib/api/socialSync";
import { comparablePlatformUserId, findRenamedHandle } from "../../lib/api/socialIdentity";
import { extractInstagramPostOwner } from "../../lib/api/instagramProfile";
import { readPreviousHandles } from "../../lib/socialAnalytics";

type Row = Record<string, unknown>;

/** Supabase stand-in: eq() filters, records writes and RPC calls. */
function fakeDb(tables: Record<string, Row[]>) {
  const writes: { table: string; op: "insert" | "update"; payload: Row }[] = [];
  const calls: { name: string; args: Row }[] = [];
  const from = (table: string) => {
    let op: "select" | "update" = "select";
    let payload: Row = {};
    const filters: [string, unknown][] = [];
    const rows = () => (tables[table] ?? []).filter((r) => filters.every(([k, v]) => r[k] === v));
    const q = {
      select: () => q, in: () => q, order: () => q, limit: () => q,
      eq: (k: string, v: unknown) => (filters.push([k, v]), q),
      is: (k: string, v: unknown) => (filters.push([k, v ?? undefined]), q),
      update: (p: Row) => ((op = "update"), (payload = p), q),
      insert: (p: Row) => (writes.push({ table, op: "insert", payload: p }), Promise.resolve({ error: null })),
      maybeSingle: () => Promise.resolve({ data: rows()[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
        if (op === "update") writes.push({ table, op, payload });
        return Promise.resolve(op === "update" ? { data: [{ id: "updated" }], error: null } : { data: rows(), error: null }).then(resolve, reject);
      },
    };
    return q;
  };
  const rpc = async (name: string, args: Row) => {
    calls.push({ name, args });
    if (name === "apply_synced_post_metrics") return { data: null, error: { code: "PGRST202" } };
    if (name === "rename_linked_social_account") return { data: { id: args.p_account, handle: args.p_new_handle, status: "active", sync_status: "pending", platform: "Instagram" }, error: null };
    if (name === "record_social_account_identity") return { data: true, error: null };
    return { data: args.p_account_id ? [{ id: args.p_account_id, sync_lock_token: "lease-1", last_sync_attempt_at: new Date().toISOString() }] : [], error: null };
  };
  return { sb: { from, rpc } as never, writes, calls };
}
const cfg = { youtubeApiKey: "yt-key", metaAccessToken: "", metaIgBusinessId: "", anthropicApiKey: "",
  source: { youtubeApiKey: "env" as const, metaAccessToken: "env" as const, metaIgBusinessId: "env" as const, anthropicApiKey: "env" as const } };
const html = (value: unknown) => new Response(`<script type="application/json">${JSON.stringify(value)}</script>`, { headers: { "content-type": "text/html" } });
const profile = (id: string, username: string) => html({ user: { id, username, edge_followed_by: { count: 100 }, edge_follow: { count: 5 }, edge_owner_to_timeline_media: { count: 1, edges: [] } } });
const reel = (code: string, owner: Row) => html({ shortcode: code, owner, is_video: true });
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const route = (handler: (path: string, url: URL) => Response | undefined) => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    return handler(url.pathname, url) ?? new Response("missing", { status: 404 });
  }) as typeof fetch;
};
const account = (values: Row = {}) => ({
  id: "acc-1", platform: "Instagram", handle: "old.name", status: "active", linked_at: "2026-10-01T00:00:00Z",
  platform_user_id: "111", identity_checked_at: null, profile_health: {}, sync_lock_token: "lease-1", ...values,
});
const reels = [{ id: "p1", account_id: "acc-1", url: "https://www.instagram.com/reel/ABC123/", status: "approved", removed_at: undefined }];

test("a reel's owner comes from its structured data, never from captions, and conflicting sources are refused", () => {
  const page = (objects: unknown[], meta = "") => `${meta}${objects.map((o) => `<script type="application/json">${JSON.stringify(o)}</script>`).join("")}`;
  assert.deepEqual(extractInstagramPostOwner(page([{ shortcode: "ABC", owner: { username: "New.Name", id: "111" } }]), "ABC"), { username: "new.name", id: "111" });
  assert.equal(extractInstagramPostOwner(page([{ shortcode: "OTHER", owner: { username: "someone" } }]), "ABC"), undefined);
  assert.equal(extractInstagramPostOwner(page([{ shortcode: "ABC", owner: { username: "a.one" } }, { shortcode: "ABC", user: { username: "b.two" } }]), "ABC"), undefined);
  assert.equal(extractInstagramPostOwner(page([{ shortcode: "ABC", caption: "@someone.else on December 3" }]), "ABC"), undefined);
  const meta = `<meta property="og:url" content="https://www.instagram.com/reel/ABC/"><meta property="og:description" content="12 likes, 3 comments - fresh.name on December 3, 2026: &quot;hi @friend on x&quot;">`;
  assert.deepEqual(extractInstagramPostOwner(meta, "ABC"), { username: "fresh.name" });
});

test("only IDs in the public namespace are compared", () => {
  assert.equal(comparablePlatformUserId("Instagram", "profile", "12345"), "12345");
  assert.equal(comparablePlatformUserId("Instagram", "meta", "17841400000000001"), undefined);
  assert.equal(comparablePlatformUserId("YouTube Shorts", undefined, "UC1234567890123456789012"), "UC1234567890123456789012");
  assert.equal(comparablePlatformUserId("YouTube", undefined, "not-a-channel"), undefined);
});

test("a renamed Instagram account is found through its reel and moved under the same lease", async () => {
  const { sb, calls, writes } = fakeDb({ social_account_snapshots: [], social_account_posts: reels });
  route((path) => path.startsWith("/reel/ABC123/") ? reel("ABC123", { username: "new.name", id: "111" }) : undefined);
  const state = await syncAccount(sb, account(), cfg, { claimed: true });
  const rename = calls.find((c) => c.name === "rename_linked_social_account");
  assert.ok(rename, "rename was applied");
  assert.equal(rename.args.p_new_handle, "new.name");
  assert.equal(rename.args.p_expected_handle, "old.name");
  assert.equal(rename.args.p_platform_user_id, "111");
  assert.equal(rename.args.p_lock_token, "lease-1");
  assert.equal(rename.args.p_profile_url, "https://www.instagram.com/new.name/");
  assert.equal(state.status, "pending");
  assert.equal(writes.filter((w) => w.table === "linked_social_accounts").length, 0, "no missing-profile write after a rename");
});

test("when the old username now belongs to someone else, none of their numbers are saved", async () => {
  const { sb, calls, writes } = fakeDb({ social_account_snapshots: [], social_account_posts: reels });
  route((path) => path === "/old.name/" ? profile("999", "old.name") : path.startsWith("/reel/ABC123/") ? reel("ABC123", { username: "moved.on", id: "111" }) : undefined);
  await syncAccount(sb, account(), cfg, { claimed: true });
  assert.equal(writes.filter((w) => w.table === "social_account_snapshots").length, 0);
  assert.equal(calls.find((c) => c.name === "rename_linked_social_account")?.args.p_new_handle, "moved.on");

  // Nothing points to a new name: the account is treated as missing, never as the stranger's profile.
  const second = fakeDb({ social_account_snapshots: [], social_account_posts: [] });
  route((path) => path === "/old.name/" ? profile("999", "old.name") : undefined);
  const state = await syncAccount(second.sb, account(), cfg, { claimed: true });
  assert.equal(state.errorCode, "not_found");
  assert.equal(second.writes.filter((w) => w.table === "social_account_snapshots").length, 0);
  const update = second.writes.find((w) => w.table === "linked_social_accounts")!.payload;
  assert.equal((update.profile_health as Row).status, "suspected");
  assert.match(String(update.sync_error), /different Instagram account/);
});

test("a reel from a different account ID, or still under the saved name, never renames", async () => {
  for (const owner of [{ username: "imposter", id: "222" }, { username: "old.name", id: "111" }]) {
    const { sb, calls } = fakeDb({ social_account_snapshots: [], social_account_posts: reels });
    route((path) => path.startsWith("/reel/ABC123/") ? reel("ABC123", owner) : undefined);
    await syncAccount(sb, account(), cfg, { claimed: true });
    assert.equal(calls.some((c) => c.name === "rename_linked_social_account"), false, owner.username);
  }
});

test("the first readable ID is recorded; accounts without identity tracking are left alone", async () => {
  const { sb, calls } = fakeDb({ social_account_snapshots: [], social_account_posts: [] });
  route((path) => path === "/old.name/" ? profile("111", "old.name") : undefined);
  const state = await syncAccount(sb, account({ platform_user_id: "" }), cfg, { claimed: true });
  assert.equal(state.status, "ok");
  assert.deepEqual(calls.find((c) => c.name === "record_social_account_identity")?.args, { p_account: "acc-1", p_platform_user_id: "111", p_lock_token: "lease-1" });

  const legacy = fakeDb({ social_account_snapshots: [], social_account_posts: reels });
  route(() => undefined);
  const { platform_user_id: _omit, ...before } = account();
  void _omit;
  await syncAccount(legacy.sb, before, cfg, { claimed: true });
  assert.equal(legacy.calls.some((c) => c.name.includes("identity") || c.name.includes("rename")), false);
});

test("an access-limited account is checked for a rename at most every six hours", async () => {
  const redirect = () => new Response("", { status: 302, headers: { location: "https://www.instagram.com/accounts/login/" } });
  let renameReads = 0;
  route((path) => {
    if (path.startsWith("/reel/")) {
      if (path.endsWith("/embed/captioned/")) renameReads++;
      return html({ shortcode: "ABC123", owner: { username: "old.name", id: "111" }, video_view_count: 120, taken_at: Math.floor(Date.now() / 1000) - 60 });
    }
    return redirect();
  });
  const { sb, writes } = fakeDb({ social_account_snapshots: [], social_account_posts: reels });
  await syncAccount(sb, account(), cfg, { claimed: true });
  assert.equal(renameReads, 1);
  assert.ok(writes.find((w) => w.table === "linked_social_accounts")?.payload.identity_checked_at);
  renameReads = 0;
  await syncAccount(fakeDb({ social_account_snapshots: [], social_account_posts: reels }).sb, account({ identity_checked_at: new Date().toISOString() }), cfg, { claimed: true });
  assert.equal(renameReads, 0);
});

test("a YouTube channel ID gives its current handle", async () => {
  route((path, url) => path.endsWith("/channels") && url.searchParams.get("id") === "UC1234567890123456789012"
    ? new Response(JSON.stringify({ items: [{ id: "UC1234567890123456789012", snippet: { customUrl: "@NewChannel" } }] })) : undefined);
  const { sb } = fakeDb({});
  const found = await findRenamedHandle(sb, { id: "yt", platform: "YouTube", handle: "oldchannel", platform_user_id: "UC1234567890123456789012" }, cfg);
  assert.equal(found?.handle, "newchannel");
  assert.equal(await findRenamedHandle(sb, { id: "yt", platform: "YouTube", handle: "newchannel", platform_user_id: "UC1234567890123456789012" }, cfg), null);
});

test("rename history is allowlisted before it reaches the browser", () => {
  assert.deepEqual(readPreviousHandles([{ handle: " old ", changedAt: "2026-12-03T00:00:00Z", detectedBy: "sync", extra: 1 }, { handle: "x", changedAt: "nope", detectedBy: "sync" }]),
    [{ handle: "old", changedAt: "2026-12-03T00:00:00Z", detectedBy: "sync" }]);
  assert.equal(readPreviousHandles([]), undefined);
  assert.equal(readPreviousHandles("x"), undefined);
});
