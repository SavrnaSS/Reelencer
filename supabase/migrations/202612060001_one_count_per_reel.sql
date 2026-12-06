-- One reel counts once. A creator can link the same profile to several gigs, and every link used to discover,
-- queue and pay the same reel again. A reel is now identified by the platform's own post ID (an Instagram
-- shortcode, a YouTube video ID), whatever link form it arrived in, and at most one record per reel is live,
-- across every linked account. Which gig it counts for is decided once, and can be changed only before it earns.

-- Mirrors reelKey() in lib/reelIdentity.ts. Shortcodes and video IDs are case-sensitive; hosts and paths aren't.
create or replace function public.social_reel_key(p_url text) returns text
language sql immutable strict parallel safe set search_path = '' as $$
  select coalesce(
    'ig:' || (regexp_match(u, '^https?://(?:www\.|m\.)?instagram\.com/(?:[^/?#]+/)?(?:reels?|p|tv)/([A-Za-z0-9_-]+)', 'i'))[1],
    'yt:' || (regexp_match(u, '^https?://(?:www\.|m\.)?youtube\.com/shorts/([A-Za-z0-9_-]+)', 'i'))[1],
    'yt:' || (regexp_match(u, '^https?://(?:www\.|m\.)?youtube\.com/watch\?(?:[^#]*&)?v=([A-Za-z0-9_-]+)', 'i'))[1],
    'yt:' || (regexp_match(u, '^https?://youtu\.be/([A-Za-z0-9_-]+)', 'i'))[1],
    'tt:' || (regexp_match(u, '^https?://(?:www\.|m\.)?tiktok\.com/@[^/?#]+/video/([0-9]+)', 'i'))[1],
    'url:' || lower(regexp_replace(regexp_replace(u, '[?#].*$', ''), '/+$', ''))
  ) from (select btrim(p_url) as u) s
$$;
revoke all on function public.social_reel_key(text) from public, anon, authenticated;
grant execute on function public.social_reel_key(text) to service_role;

alter table public.social_account_posts
  add column if not exists reel_key text generated always as (public.social_reel_key(url)) stored,
  -- Set only on records that existed twice before this migration: the copy that isn't counted points at the one
  -- that is. Never set on new records, which can't be created twice.
  add column if not exists duplicate_of uuid;

-- Keep one record per reel. Order of preference: the copy that already has money attached, an approved copy,
-- a removed copy (the team's decision to remove the reel stands), a copy waiting for review, then a rejected one
-- (a rejection is often "not for this gig", so a copy waiting elsewhere is the useful one). Oldest first after that.
with dup as (
  select p.id, p.reel_key, p.status, p.removed_at, p.created_at,
    exists (select 1 from public.work_items w where w.public_id = 'REEL-' || p.id::text)
      or exists (select 1 from public.view_payout_claim_items i where i.post_id = p.id) as in_wallet
  from public.social_account_posts p
  where p.duplicate_of is null
    and p.reel_key in (select reel_key from public.social_account_posts where duplicate_of is null group by reel_key having count(*) > 1)
), ranked as (
  select d.*, first_value(d.id) over w as keeper, row_number() over w as rn
  from dup d
  window w as (partition by d.reel_key order by
    case when d.in_wallet then 0 when d.removed_at is null and d.status = 'approved' then 1 when d.removed_at is not null then 2
      when d.status = 'submitted' then 3 else 4 end,
    d.created_at, d.id)
)
update public.social_account_posts p set
  duplicate_of = r.keeper,
  -- Copies with money attached keep their state for the team to decide (they're flagged in the admin console);
  -- every other copy is closed so it can't be approved or paid again.
  status = case when r.in_wallet or p.removed_at is not null then p.status else 'rejected' end,
  review_note = case when r.in_wallet or p.removed_at is not null then p.review_note else 'Already counted on another gig: each reel counts once.' end,
  reviewed_at = case when r.in_wallet or p.removed_at is not null then p.reviewed_at else now() end,
  updated_at = now()
from ranked r
where p.id = r.id and r.rn > 1;

create unique index if not exists social_account_posts_one_reel on public.social_account_posts(reel_key) where duplicate_of is null;
create index if not exists social_account_posts_duplicates on public.social_account_posts(duplicate_of) where duplicate_of is not null;

-- A copy that isn't counted can never be approved or sent back to review.
create or replace function public.guard_duplicate_reel() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.duplicate_of is not null and new.status is distinct from old.status and new.status in ('approved', 'submitted') then
    raise exception 'reel_counted_elsewhere';
  end if;
  return new;
end; $$;
revoke all on function public.guard_duplicate_reel() from public, anon, authenticated;
drop trigger if exists social_account_posts_duplicate_guard on public.social_account_posts;
create trigger social_account_posts_duplicate_guard before update of status on public.social_account_posts
  for each row execute function public.guard_duplicate_reel();

-- Two links are the same profile when they're on one platform, belong to one creator, and share the username or
-- the platform's permanent account ID.
create or replace function public.same_linked_profile(p_a uuid, p_b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select public.social_profile_platform(a.platform) = public.social_profile_platform(b.platform)
      and (public.social_handle_key(a.handle) = public.social_handle_key(b.handle)
        or (a.platform_user_id <> '' and a.platform_user_id = b.platform_user_id))
      and public.social_account_owner(a.worker_code) is not null
      and public.social_account_owner(a.worker_code) = public.social_account_owner(b.worker_code)
    from public.linked_social_accounts a, public.linked_social_accounts b
    where a.id = p_a and b.id = p_b), false)
$$;
revoke all on function public.same_linked_profile(uuid, uuid) from public, anon, authenticated;
grant execute on function public.same_linked_profile(uuid, uuid) to service_role;

/*
 * Moves a reel to another gig the same profile is linked to. Only before the reel earns anything: never an approved
 * reel, one with wallet credit or view claims, a removed one, or a copy that isn't counted. The reel goes back to
 * review under the new gig. Who may move what:
 *   admin   – any reel waiting for review or rejected;
 *   creator – a reel still waiting for review (the creator says which gig it was made for);
 *   sync    – a reel waiting under a link that has since been unlinked, to a live link of the same profile.
 */
create or replace function public.move_social_post(p_post uuid, p_account uuid, p_by text, p_actor uuid default null, p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare p public.social_account_posts; src public.linked_social_accounts; dst public.linked_social_accounts; result public.social_account_posts;
begin
  if p_by is null or p_by not in ('admin', 'creator', 'sync') or char_length(coalesce(p_note, '')) > 300 then raise exception 'invalid_input'; end if;
  if p_by = 'admin' and (p_actor is null or not public.app_is_admin(p_actor)) then raise exception 'forbidden'; end if;
  select * into p from public.social_account_posts where id = p_post;
  if not found then raise exception 'not_found'; end if;
  -- Both accounts in ID order, then the reel: the same order for every caller.
  perform 1 from public.linked_social_accounts where id in (p.account_id, p_account) order by id for update;
  select * into p from public.social_account_posts where id = p_post for update;
  if not found then raise exception 'not_found'; end if;
  if p.account_id = p_account then return jsonb_build_object('post', to_jsonb(p), 'moved', false, 'from', p.account_id); end if;
  select * into src from public.linked_social_accounts where id = p.account_id;
  select * into dst from public.linked_social_accounts where id = p_account;
  if dst.id is null then raise exception 'not_found'; end if;
  if not public.same_linked_profile(src.id, dst.id) then raise exception 'reel_move_other_profile'; end if;
  if dst.status not in ('active', 'paused') then raise exception 'claim_account_inactive'; end if;
  if p.removed_at is not null then raise exception 'reel_removed'; end if;
  if p.duplicate_of is not null then raise exception 'reel_counted_elsewhere'; end if;
  if p.status = 'approved'
    or (p_by = 'creator' and p.status <> 'submitted')
    or (p_by = 'sync' and (p.status <> 'submitted' or src.status <> 'unlinked'))
    or exists (select 1 from public.work_items w where w.public_id = 'REEL-' || p.id::text)
    or exists (select 1 from public.view_payout_claim_items i where i.post_id = p.id) then
    raise exception 'reel_already_reviewed';
  end if;
  if p.posted_at is not null and p.posted_at < public.reel_tracking_start(dst.linked_at) then raise exception 'reel_before_link'; end if;
  -- The target may still hold an uncounted copy under the same link (from before this migration). Without money
  -- attached it gives way to the reel moving in; with money attached the team resolves it first.
  delete from public.social_account_posts o
  where o.account_id = dst.id and o.url = p.url and o.duplicate_of is not null
    and not exists (select 1 from public.work_items w where w.public_id = 'REEL-' || o.id::text)
    and not exists (select 1 from public.view_payout_claim_items i where i.post_id = o.id);
  if exists (select 1 from public.social_account_posts o where o.account_id = dst.id and o.url = p.url) then raise exception 'reel_counted_elsewhere'; end if;

  update public.social_account_posts set account_id = dst.id, status = 'submitted', review_note = '', reviewed_at = null,
    updated_by = case when p_by = 'admin' then p_actor else updated_by end, updated_at = clock_timestamp()
  where id = p.id returning * into result;
  insert into public.audit_events(actor_id, action, resource_id, details)
  values (p_actor, 'social_post_moved', p.id::text, jsonb_build_object('from', src.id, 'to', dst.id, 'fromGig', src.gig_id, 'toGig', dst.gig_id,
    'by', p_by, 'previousStatus', p.status, 'note', coalesce(p_note, '')));
  return jsonb_build_object('post', to_jsonb(result), 'moved', true, 'from', src.id);
end; $$;
revoke all on function public.move_social_post(uuid, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.move_social_post(uuid, uuid, text, uuid, text) to service_role;

notify pgrst, 'reload schema';
