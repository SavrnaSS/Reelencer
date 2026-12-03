-- A linked account follows the platform's permanent account ID, not its username. When a creator renames the
-- account, sync finds it again (by that ID, or through reels it already verified) and moves the link, its reels,
-- earnings and the username reservation to the new name, keeping a history of every rename.

alter table public.linked_social_accounts
  -- The platform's own permanent ID in the public namespace: Instagram's numeric user ID as public pages show it,
  -- or a YouTube channel ID (UC…). Meta API IDs are a different namespace and stay in external_id.
  add column if not exists platform_user_id text not null default ''
    check (platform_user_id = '' or platform_user_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  -- When sync last looked for this account under a new username; spaces out lookups for a missing profile.
  add column if not exists identity_checked_at timestamptz;

create table if not exists public.social_account_handle_history (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.linked_social_accounts(id) on delete cascade,
  old_handle text not null check (char_length(old_handle) between 1 and 120),
  new_handle text not null check (char_length(new_handle) between 1 and 120),
  platform_user_id text not null default '',
  detected_by text not null check (detected_by in ('sync', 'recovery', 'admin')),
  evidence text not null default '' check (char_length(evidence) <= 300),
  actor_id uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null default now()
);
create index if not exists social_account_handle_history_account on public.social_account_handle_history(account_id, changed_at desc);
alter table public.social_account_handle_history enable row level security;
revoke all on public.social_account_handle_history from public, anon, authenticated;
grant select on public.social_account_handle_history to service_role;

-- Backfill IDs that are already known and in the public namespace: YouTube channel IDs, and Instagram IDs read
-- from public pages. When two live links share an ID (older data), neither is filled; the next sync decides.
with known as (
  select l.id, l.status, public.social_profile_platform(l.platform) as platform_key, l.external_id
  from public.linked_social_accounts l
  where l.platform_user_id = ''
    and ((public.social_profile_platform(l.platform) = 'youtube' and l.external_id ~ '^UC[A-Za-z0-9_-]{22}$')
      or (public.social_profile_platform(l.platform) = 'instagram' and l.sync_provider = 'profile' and l.external_id ~ '^[1-9][0-9]{0,39}$'))
)
update public.linked_social_accounts l set platform_user_id = k.external_id
from known k
where l.id = k.id and (k.status = 'unlinked' or not exists (
  select 1 from known other where other.id <> k.id and other.status <> 'unlinked'
    and other.platform_key = k.platform_key and other.external_id = k.external_id));

-- One live link per platform account, whatever its username is today.
create unique index if not exists linked_social_accounts_platform_user
  on public.linked_social_accounts(public.social_profile_platform(platform), platform_user_id)
  where platform_user_id <> '' and status <> 'unlinked';
-- Missing profiles waiting for a rename lookup.
create index if not exists linked_social_accounts_identity_recheck
  on public.linked_social_accounts(identity_checked_at nulls first)
  where status = 'unlinked' and profile_health->>'status' = 'missing';

/*
 * Moves a linked account to its new username. The caller proves it is the same account (same permanent ID, or a
 * reel this account posted now showing the new name); this function guards everything else in one transaction:
 * the handle must still be the one the caller read, a known ID can never change, the new name can't be live
 * elsewhere or reserved to someone else, and a missing profile comes back only within the account limits.
 */
create or replace function public.rename_linked_social_account(
  p_account uuid, p_expected_handle text, p_new_handle text, p_profile_url text, p_platform_user_id text,
  p_detected_by text, p_evidence text default '', p_actor uuid default null, p_lock_token uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a public.linked_social_accounts;
  result public.linked_social_accounts;
  v_new text := btrim(p_new_handle);
  v_id text := coalesce(btrim(p_platform_user_id), '');
  v_platform text;
begin
  if p_detected_by not in ('sync', 'recovery', 'admin') or v_new !~ '^[A-Za-z0-9._-]{1,100}$'
    or coalesce(btrim(p_profile_url), '') !~ '^https://' or (v_id <> '' and v_id !~ '^[A-Za-z0-9_-]{1,64}$') then
    raise exception 'invalid_input';
  end if;
  if p_detected_by = 'admin' and not public.app_is_admin(p_actor) then raise exception 'forbidden'; end if;

  select * into a from public.linked_social_accounts where id = p_account;
  if not found then raise exception 'not_found'; end if;
  v_platform := public.social_profile_platform(a.platform);
  -- Same lock order as profile recovery: the creator, then the new name.
  perform pg_advisory_xact_lock(hashtextextended('profile-recovery-worker:' || a.worker_code, 0));
  perform pg_advisory_xact_lock(hashtextextended('profile-recovery-handle:' || v_platform || ':' || lower(v_new), 0));
  select * into a from public.linked_social_accounts where id = p_account for update;

  if p_lock_token is not null and a.sync_lock_token is distinct from p_lock_token then raise exception 'lease_expired'; end if;
  if lower(btrim(a.handle)) <> lower(btrim(p_expected_handle)) then raise exception 'invalid_transition'; end if;
  if lower(btrim(a.handle)) = lower(v_new) then return to_jsonb(a); end if;
  if a.platform_user_id <> '' and v_id <> '' and a.platform_user_id <> v_id then raise exception 'identity_mismatch'; end if;
  -- A creator's or the team's removal is final here; only a profile that went missing comes back by itself.
  if a.status = 'unlinked' and (a.profile_health->>'status') is distinct from 'missing' then raise exception 'invalid_transition'; end if;

  if exists (select 1 from public.linked_social_accounts other where other.id <> a.id and other.status <> 'unlinked'
    and public.social_profile_platform(other.platform) = v_platform and lower(btrim(other.handle)) = lower(v_new)) then
    raise exception 'profile_already_linked';
  end if;
  if a.status = 'unlinked' and (
    (select count(*) from public.linked_social_accounts where worker_code = a.worker_code and status <> 'unlinked') >= 6
    or (select count(*) from public.linked_social_accounts where application_id = a.application_id and status <> 'unlinked') >= 3) then
    raise exception 'profile_account_limit';
  end if;

  begin
    -- The Instagram reservation trigger checks the new name belongs to nobody else and reserves it to this owner;
    -- the old name stays reserved to them too, so nobody can take it over and pass as this account.
    update public.linked_social_accounts set
      handle = v_new, profile_url = btrim(p_profile_url),
      platform_user_id = coalesce(nullif(a.platform_user_id, ''), v_id),
      status = case when a.status = 'unlinked' then 'active' else a.status end,
      profile_health = jsonb_build_object('status', 'healthy', 'checkedAt', to_jsonb(now()), 'missingChecks', 0),
      sync_status = 'pending', sync_error = '', sync_error_code = '', sync_failures = 0,
      sync_locked_until = null, sync_lock_token = null, next_sync_at = now(), identity_checked_at = now(), updated_at = now()
    where id = a.id returning * into result;
  exception when unique_violation then
    raise exception 'profile_already_linked';
  end;

  insert into public.social_account_handle_history(account_id, old_handle, new_handle, platform_user_id, detected_by, evidence, actor_id)
  values (a.id, a.handle, v_new, result.platform_user_id, p_detected_by, left(coalesce(p_evidence, ''), 300), p_actor);
  insert into public.audit_events(actor_id, action, resource_id, details)
  values (p_actor, 'social_account_renamed', a.id::text, jsonb_build_object('from', a.handle, 'to', v_new, 'detectedBy', p_detected_by, 'restored', a.status = 'unlinked'));
  return to_jsonb(result);
end; $$;
revoke all on function public.rename_linked_social_account(uuid, text, text, text, text, text, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.rename_linked_social_account(uuid, text, text, text, text, text, text, uuid, uuid) to service_role;

/*
 * Records the permanent ID the first time a sync reads it. Returns false, and changes nothing, when another live
 * link already holds that ID: the same account linked twice under different names needs the team's review.
 */
create or replace function public.record_social_account_identity(p_account uuid, p_platform_user_id text, p_lock_token uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(p_platform_user_id, '') !~ '^[A-Za-z0-9_-]{1,64}$' then raise exception 'invalid_input'; end if;
  update public.linked_social_accounts set platform_user_id = p_platform_user_id
  where id = p_account and platform_user_id = '' and sync_lock_token is not distinct from p_lock_token;
  return found;
exception when unique_violation then
  return false;
end; $$;
revoke all on function public.record_social_account_identity(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.record_social_account_identity(uuid, text, uuid) to service_role;

/* Claims missing profiles for a rename lookup, each at most every six hours, for 30 days after it went missing. */
create or replace function public.claim_social_identity_rechecks(p_limit integer)
returns setof public.linked_social_accounts language sql security definer set search_path = '' as $$
  update public.linked_social_accounts l set identity_checked_at = now()
  where l.id in (
    select c.id from public.linked_social_accounts c
    where c.status = 'unlinked' and c.profile_health->>'status' = 'missing'
      and (c.identity_checked_at is null or c.identity_checked_at < now() - interval '6 hours')
      and c.updated_at > now() - interval '30 days'
    order by c.identity_checked_at nulls first, c.id
    limit greatest(1, least(p_limit, 5))
    for update skip locked
  )
  returning l.*;
$$;
revoke all on function public.claim_social_identity_rechecks(integer) from public, anon, authenticated;
grant execute on function public.claim_social_identity_rechecks(integer) to service_role;

notify pgrst, 'reload schema';
