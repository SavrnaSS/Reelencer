-- Social sync by priority: accounts whose views affect earnings, and new creators' first reels, are synced first.
--
-- Each run can sync only a few accounts, so when more are due than fit, the order matters. Accounts are ranked by
-- their reels and how recently they were linked (mirrors syncPriority in lib/socialSyncSchedule.ts):
--   0 hot           approved reel posted in the last 3 days (views and earnings move fastest)
--   1 first_review  the creator's first reel is waiting for review (nothing approved yet)
--   2 new           linked in the last 2 days, first reel not posted yet
--   3 warm          approved reel posted in the last 14 days
--   4 review        a reel is waiting for review (the team needs its views to decide)
--   5 cool          approved reel posted in the last 30 days
--   6 settling      linked 2-7 days ago, first reel not posted yet
--   7 idle          nothing approved or pending
-- Within a rank, the most overdue goes first. An account overdue by more than a day is lifted to rank 4, so a slow
-- tier is delayed but never starved. The application sets how often each tier is due; this only decides the order.

create index if not exists social_account_posts_sync_priority
  on public.social_account_posts (account_id, status, posted_at desc)
  where removed_at is null and status in ('approved', 'submitted');

create or replace function public.social_sync_priority(p_account_id uuid)
returns smallint
language sql stable security definer set search_path = '' as $$
  with reels as (
    select
      max(p.posted_at) filter (where p.status = 'approved' and p.removed_at is null) as newest_approved,
      bool_or(p.status = 'approved') as ever_approved,
      bool_or(p.status = 'submitted' and p.removed_at is null) as pending,
      bool_or(p.removed_at is null and p.status <> 'rejected') as has_live
    from public.social_account_posts p
    where p.account_id = p_account_id
  ), account as (
    select a.linked_at from public.linked_social_accounts a where a.id = p_account_id
  )
  select (case
    when r.newest_approved >= now() - interval '3 days' then 0
    when coalesce(r.pending, false) and not coalesce(r.ever_approved, false) then 1
    when not coalesce(r.has_live, false) and not coalesce(r.ever_approved, false) and a.linked_at >= now() - interval '2 days' then 2
    when r.newest_approved >= now() - interval '14 days' then 3
    when coalesce(r.pending, false) then 4
    when r.newest_approved >= now() - interval '30 days' then 5
    when not coalesce(r.has_live, false) and not coalesce(r.ever_approved, false) and a.linked_at >= now() - interval '7 days' then 6
    else 7
  end)::smallint
  from reels r left join account a on true;
$$;
revoke all on function public.social_sync_priority(uuid) from public, anon, authenticated;
grant execute on function public.social_sync_priority(uuid) to service_role;

-- Same signature and lease behaviour as before (202610250001); only the order of due accounts changes.
create or replace function public.claim_social_sync_accounts(
  p_limit integer default 2, p_account_id uuid default null, p_force boolean default false, p_youtube_enabled boolean default false
) returns setof public.linked_social_accounts
language sql security definer set search_path = '' as $$
  with due as (
    select a.id from public.linked_social_accounts a
    where a.status = 'active'
      and (p_account_id is null or a.id = p_account_id)
      and (coalesce(a.next_sync_at, '-infinity'::timestamptz) <= now() or (p_force and p_account_id is not null))
      and (a.sync_locked_until is null or a.sync_locked_until <= now())
      and (lower(a.platform) ~ 'insta|\mig\M|reels' or (p_youtube_enabled and lower(a.platform) ~ 'youtube|\myt\M|shorts'))
    order by
      least(public.social_sync_priority(a.id),
            case when coalesce(a.next_sync_at, a.linked_at) < now() - interval '1 day' then 4 else 7 end),
      coalesce(a.next_sync_at, a.linked_at), a.id
    limit greatest(1, least(coalesce(p_limit, 2), 12))
    for update skip locked
  )
  update public.linked_social_accounts a set
    sync_lock_token = gen_random_uuid(), sync_locked_until = now() + interval '2 minutes', last_sync_attempt_at = now()
  from due where a.id = due.id returning a.*;
$$;
revoke all on function public.claim_social_sync_accounts(integer, uuid, boolean, boolean) from public, anon, authenticated;
grant execute on function public.claim_social_sync_accounts(integer, uuid, boolean, boolean) to service_role;

-- One-time: spread the existing backlog of idle accounts over the next 8 hours (their interval) instead of syncing
-- them all at once.
-- Every other tier (approved or pending reels, newly linked creators) stays due now, so it is caught up first.
update public.linked_social_accounts a
   set next_sync_at = now() + (random() * interval '8 hours')
 where a.status = 'active'
   and coalesce(a.next_sync_at, '-infinity'::timestamptz) <= now()
   and (a.sync_locked_until is null or a.sync_locked_until <= now())
   and public.social_sync_priority(a.id) = 7;
