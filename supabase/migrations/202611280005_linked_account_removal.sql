-- Permanent removal of a linked social account by the team.
--
-- The usual reason is "off_brief": after linking, the creator didn't post the gig's content, or posted unrelated reels
-- instead. Removing an account erases its tracking data (reels, view history, check-ins, recovery requests) in one
-- transaction. Money is never touched: wallet credits live in work_items, which don't reference the account, and the
-- account's payout claims stay as history, detached from the account but keeping its handle and platform. A pending
-- claim blocks removal (review it first), so no claim is ever left half-reviewed.
--
-- The removal leaves a record (removed_social_accounts). By default it also blocks the same handle on the same
-- platform from being linked again: a re-linked account would start its reels from zero views, and their views could
-- be paid twice. The team can choose not to block when the removal was a simple mistake.

alter table public.view_payout_claims alter column account_id drop not null;
alter table public.view_payout_claims add column if not exists account_handle text check (account_handle is null or char_length(account_handle) <= 120);
alter table public.view_payout_claims add column if not exists account_platform text check (account_platform is null or char_length(account_platform) <= 40);
alter table public.view_payout_claim_items alter column post_id drop not null;

-- Comparable forms of a platform and a handle ("Instagram" / "@Lumi.Naturals" -> "instagram" / "lumi.naturals").
create or replace function public.social_platform_key(p_platform text) returns text
language sql immutable set search_path = '' as $$ select lower(regexp_replace(btrim(coalesce(p_platform, '')), '\s+', '', 'g')) $$;
create or replace function public.social_handle_key(p_handle text) returns text
language sql immutable set search_path = '' as $$ select lower(regexp_replace(btrim(coalesce(p_handle, '')), '^@+', '')) $$;

create table if not exists public.removed_social_accounts (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null,
  platform_key text not null,
  handle_key text not null,
  platform text not null,
  handle text not null,
  worker_code text not null default '',
  gig_id text,
  reason text not null check (reason in ('off_brief', 'duplicate', 'fraud', 'creator_request', 'wrong_account', 'other')),
  note text not null default '' check (char_length(note) <= 500),
  block_relink boolean not null default true,
  reels integer not null default 0,
  claims integer not null default 0,
  credited_inr numeric(12,2) not null default 0,
  removed_by uuid references auth.users(id) on delete set null,
  removed_at timestamptz not null default now(),
  unblocked_at timestamptz,
  unblocked_by uuid references auth.users(id) on delete set null
);
create index if not exists removed_social_accounts_block on public.removed_social_accounts(platform_key, handle_key) where block_relink;
alter table public.removed_social_accounts enable row level security;
revoke all on public.removed_social_accounts from public, anon, authenticated;
grant select, update on public.removed_social_accounts to service_role;

-- A removed-and-blocked handle can't come back through any path (screening approval, extra-account requests,
-- profile corrections).
create or replace function public.guard_removed_social_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if TG_OP = 'UPDATE' and public.social_handle_key(NEW.handle) = public.social_handle_key(OLD.handle)
     and public.social_platform_key(NEW.platform) = public.social_platform_key(OLD.platform) then
    return NEW;
  end if;
  if exists (select 1 from public.removed_social_accounts r
              where r.block_relink and r.platform_key = public.social_platform_key(NEW.platform)
                and r.handle_key = public.social_handle_key(NEW.handle)) then
    raise exception 'social_account_removed' using hint = 'This account was permanently removed from Reelencer and is blocked from being linked again.';
  end if;
  return NEW;
end; $$;
revoke all on function public.guard_removed_social_account() from public, anon, authenticated;
drop trigger if exists guard_removed_social_account on public.linked_social_accounts;
create trigger guard_removed_social_account before insert or update of handle, platform on public.linked_social_accounts
  for each row execute function public.guard_removed_social_account();

-- What removing an account would do, for the confirmation screen.
create or replace function public.linked_account_removal_preview(p_actor uuid, p_account uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare a public.linked_social_accounts%rowtype; posts uuid[]; result jsonb;
begin
  if not public.app_is_admin(p_actor) then raise exception 'forbidden'; end if;
  select * into a from public.linked_social_accounts where id = p_account;
  if not found then raise exception 'not_found'; end if;
  select coalesce(array_agg(id), '{}') into posts from public.social_account_posts where account_id = a.id;
  select jsonb_build_object(
    'accountId', a.id, 'handle', a.handle, 'platform', a.platform, 'status', a.status, 'workerCode', a.worker_code, 'gigId', a.gig_id,
    'linkedAt', a.linked_at,
    'reels', cardinality(posts),
    'measurements', (select count(*) from public.social_post_measurements where post_id = any(posts)),
    'checkIns', (select count(*) from public.social_account_snapshots where account_id = a.id),
    'claims', (select count(*) from public.view_payout_claims where account_id = a.id),
    'pendingClaims', (select count(*) from public.view_payout_claims where account_id = a.id and status = 'Pending'),
    'claimsCreditedINR', (select coalesce(sum(c.amount_inr), 0) from public.view_payout_claims c
                           join public.work_items w on w.id = c.work_item_id and w.status = 'Approved' where c.account_id = a.id and c.status = 'Approved'),
    'reelCreditsINR', (select coalesce(sum(w.reward_inr), 0) from public.work_items w
                        where w.status = 'Approved' and w.public_id = any(array(select 'REEL-' || p::text from unnest(posts) p))),
    'approvedReels', (select count(*) from public.social_account_posts where account_id = a.id and status = 'approved' and removed_at is null),
    'rejectedReels', (select count(*) from public.social_account_posts where account_id = a.id and (status = 'rejected' or removed_at is not null)),
    'waitingReels', (select count(*) from public.social_account_posts where account_id = a.id and status = 'submitted' and removed_at is null),
    'lastReelAt', (select max(coalesce(posted_at, created_at)) from public.social_account_posts where account_id = a.id),
    'otherAccounts', (select count(*) from public.linked_social_accounts o where o.worker_code = a.worker_code and o.id <> a.id and o.status <> 'unlinked'),
    'previouslyRemoved', (select count(*) from public.removed_social_accounts r
                           where r.platform_key = public.social_platform_key(a.platform) and r.handle_key = public.social_handle_key(a.handle))
  ) into result;
  return result;
end; $$;

-- Removes the account permanently. p_expected_handle must match the account's handle (typed by the admin).
create or replace function public.remove_linked_account(p_actor uuid, p_account uuid, p_expected_handle text, p_reason text, p_note text default '', p_block_relink boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.linked_social_accounts%rowtype; posts uuid[]; reels integer; measurements integer; check_ins integer; claims integer;
  credited numeric; removal uuid;
begin
  if not public.app_is_admin(p_actor) then raise exception 'forbidden'; end if;
  if p_reason not in ('off_brief', 'duplicate', 'fraud', 'creator_request', 'wrong_account', 'other') then raise exception 'invalid_reason'; end if;
  select * into a from public.linked_social_accounts where id = p_account for update;
  if not found then raise exception 'not_found'; end if;
  if public.social_handle_key(p_expected_handle) <> public.social_handle_key(a.handle) then raise exception 'confirmation_mismatch'; end if;
  -- Lock the account's claims too, so none is submitted or reviewed while it's being removed.
  perform 1 from public.view_payout_claims where account_id = a.id for update;
  if exists (select 1 from public.view_payout_claims where account_id = a.id and status = 'Pending') then raise exception 'pending_claim'; end if;

  select coalesce(array_agg(id), '{}') into posts from public.social_account_posts where account_id = a.id;
  reels := cardinality(posts);
  select count(*) into measurements from public.social_post_measurements where post_id = any(posts);
  select count(*) into check_ins from public.social_account_snapshots where account_id = a.id;
  select count(*) into claims from public.view_payout_claims where account_id = a.id;
  select coalesce((select sum(c.amount_inr) from public.view_payout_claims c join public.work_items w on w.id = c.work_item_id and w.status = 'Approved'
                    where c.account_id = a.id and c.status = 'Approved'), 0)
       + coalesce((select sum(w.reward_inr) from public.work_items w
                    where w.status = 'Approved' and w.public_id = any(array(select 'REEL-' || p::text from unnest(posts) p))), 0)
    into credited;

  -- Payout history stays, detached from the account and its reels.
  update public.view_payout_claims set account_handle = coalesce(account_handle, a.handle), account_platform = coalesce(account_platform, a.platform), account_id = null
   where account_id = a.id;
  update public.view_payout_claim_items set post_id = null where post_id = any(posts);

  insert into public.removed_social_accounts(account_id, platform_key, handle_key, platform, handle, worker_code, gig_id, reason, note, block_relink,
    reels, claims, credited_inr, removed_by)
  values (a.id, public.social_platform_key(a.platform), public.social_handle_key(a.handle), a.platform, a.handle, a.worker_code, a.gig_id, p_reason,
    left(coalesce(p_note, ''), 500), coalesce(p_block_relink, true), reels, claims, credited, p_actor)
  returning id into removal;

  -- Reels, view history, check-ins and recovery requests go with the account (on delete cascade).
  delete from public.linked_social_accounts where id = a.id;

  insert into public.audit_events(actor_id, action, resource_id, details)
  values (p_actor, 'linked_account_removed', a.id::text, jsonb_build_object(
    'removalId', removal, 'handle', a.handle, 'platform', a.platform, 'workerCode', a.worker_code, 'gigId', a.gig_id, 'reason', p_reason,
    'blockRelink', coalesce(p_block_relink, true), 'reels', reels, 'measurements', measurements, 'checkIns', check_ins, 'claims', claims, 'creditedINR', credited));

  return jsonb_build_object('removalId', removal, 'accountId', a.id, 'handle', a.handle, 'platform', a.platform, 'workerCode', a.worker_code,
    'reels', reels, 'measurements', measurements, 'checkIns', check_ins, 'claims', claims, 'creditedINR', credited, 'blockRelink', coalesce(p_block_relink, true));
end; $$;

-- Lets a blocked handle be linked again (the removal record and its history stay).
create or replace function public.unblock_removed_social_account(p_actor uuid, p_removal uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.removed_social_accounts%rowtype;
begin
  if not public.app_is_admin(p_actor) then raise exception 'forbidden'; end if;
  update public.removed_social_accounts set block_relink = false, unblocked_at = now(), unblocked_by = p_actor
   where id = p_removal and block_relink returning * into r;
  if not found then raise exception 'not_found'; end if;
  insert into public.audit_events(actor_id, action, resource_id, details)
  values (p_actor, 'removed_account_unblocked', r.account_id::text, jsonb_build_object('removalId', r.id, 'handle', r.handle, 'platform', r.platform));
  return jsonb_build_object('removalId', r.id, 'blockRelink', false);
end; $$;

revoke all on function public.linked_account_removal_preview(uuid, uuid) from public, anon, authenticated;
revoke all on function public.remove_linked_account(uuid, uuid, text, text, text, boolean) from public, anon, authenticated;
revoke all on function public.unblock_removed_social_account(uuid, uuid) from public, anon, authenticated;
grant execute on function public.linked_account_removal_preview(uuid, uuid) to service_role;
grant execute on function public.remove_linked_account(uuid, uuid, text, text, text, boolean) to service_role;
grant execute on function public.unblock_removed_social_account(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
