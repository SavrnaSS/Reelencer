-- Social sync by priority: accounts whose views affect earnings are synced first.
--
-- Each run can sync only a few accounts, so when more are due than fit, the order matters. Accounts are ranked by
-- their reels (mirrors syncPriority in lib/socialSyncSchedule.ts):
--   0 hot    approved reel posted in the last 3 days (views and earnings move fastest)
--   1 warm   approved reel posted in the last 14 days
--   2 review a reel is waiting for review (the team needs its views to decide)
--   3 cool   approved reel posted in the last 30 days
--   4 idle   nothing approved or pending
-- Within a rank, the most overdue goes first. An account overdue by more than a day is lifted to rank 2, so a slow
-- tier is delayed but never starved. The application sets how often each tier is due; this only decides the order.

create index if not exists social_account_posts_sync_priority
  on public.social_account_posts (account_id, status, posted_at desc)
  where removed_at is null and status in ('approved', 'submitted');

create or replace function public.social_sync_priority(p_account_id uuid)
returns smallint
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.social_account_posts p where p.account_id = p_account_id and p.removed_at is null
                   and p.status = 'approved' and p.posted_at >= now() - interval '3 days') then 0
    when exists (select 1 from public.social_account_posts p where p.account_id = p_account_id and p.removed_at is null
                   and p.status = 'approved' and p.posted_at >= now() - interval '14 days') then 1
    when exists (select 1 from public.social_account_posts p where p.account_id = p_account_id and p.removed_at is null
                   and p.status = 'submitted') then 2
    when exists (select 1 from public.social_account_posts p where p.account_id = p_account_id and p.removed_at is null
                   and p.status = 'approved' and p.posted_at >= now() - interval '30 days') then 3
    else 4
  end::smallint;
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
            case when coalesce(a.next_sync_at, a.linked_at) < now() - interval '1 day' then 2 else 4 end),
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

-- One-time: spread the existing backlog of idle accounts over the next 6 hours instead of syncing them all at once.
-- Accounts with approved or pending reels stay due now, so they are caught up first.
update public.linked_social_accounts a
   set next_sync_at = now() + (random() * interval '6 hours')
 where a.status = 'active'
   and coalesce(a.next_sync_at, '-infinity'::timestamptz) <= now()
   and (a.sync_locked_until is null or a.sync_locked_until <= now())
   and public.social_sync_priority(a.id) = 4;
