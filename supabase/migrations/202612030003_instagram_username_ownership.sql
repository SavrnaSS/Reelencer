-- An Instagram username stays reserved to its Reelencer owner across gigs, renames and account removals.
create table public.instagram_username_owners (
  handle_key text primary key,
  owner_id uuid references public.profiles(id) on delete set null
);
create index instagram_username_owners_owner on public.instagram_username_owners(owner_id) where owner_id is not null;
alter table public.instagram_username_owners enable row level security;
revoke all on public.instagram_username_owners from public, anon, authenticated, service_role;

create function public.instagram_username_key(p_handle text) returns text
language sql immutable strict set search_path = '' as $$
  select lower(regexp_replace(p_handle, '^[[:space:]@]+|[[:space:]]+$', '', 'g'))
$$;

-- Backfill under the same lock used to install the triggers. Ambiguous or deleted owners leave a reservation
-- for support to review. Existing links and their earnings history stay intact.
lock table public.linked_social_accounts in share row exclusive mode;
create index linked_instagram_username on public.linked_social_accounts(public.instagram_username_key(handle))
where status <> 'unlinked' and public.social_profile_platform(platform) = 'instagram';
with history as (
  select public.instagram_username_key(l.handle) as handle_key,
    public.application_worker_identity(l.worker_code, case when l.worker_code = a.worker_code then a.worker_name end) as owner_id
  from public.linked_social_accounts l join public.gig_applications a on a.id = l.application_id
  where public.social_profile_platform(l.platform) = 'instagram'
  union all
  select public.instagram_username_key(r.handle), public.application_worker_identity(r.worker_code)
  from public.removed_social_accounts r
  where public.social_profile_platform(r.platform) = 'instagram'
)
insert into public.instagram_username_owners(handle_key, owner_id)
select handle_key, case when count(owner_id) = count(*) and count(distinct owner_id) = 1 then min(owner_id::text)::uuid end
from history where handle_key <> '' group by handle_key;

-- Read-only previews can use the index without a lock. A save and the first link serialize on the same key.
create function public.assert_instagram_username_available(p_application uuid, p_handle text, p_lock boolean default false)
returns void language plpgsql security definer set search_path = '' as $$
declare v_key text := public.instagram_username_key(p_handle); v_owner uuid;
begin
  if coalesce(v_key, '') = '' then raise exception 'invalid_input'; end if;
  if p_lock then perform pg_advisory_xact_lock(hashtextextended('instagram-username:' || v_key, 0)); end if;
  select owner_id into v_owner from public.instagram_username_owners where handle_key = v_key;
  if found and (v_owner is null or v_owner is distinct from (
    select public.application_worker_identity(a.worker_code, a.worker_name) from public.gig_applications a where a.id = p_application
  )) then raise exception 'instagram_username_already_linked'; end if;
end; $$;
revoke all on function public.assert_instagram_username_available(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.assert_instagram_username_available(uuid, text, boolean) to service_role;

create function public.reserve_linked_instagram_username() returns trigger
language plpgsql security definer set search_path = '' as $$
declare a public.gig_applications%rowtype; v_owner uuid;
begin
  if public.social_profile_platform(new.platform) is distinct from 'instagram' then return null; end if;
  if tg_op = 'UPDATE' and public.social_profile_platform(old.platform) = 'instagram'
    and public.instagram_username_key(old.handle) = public.instagram_username_key(new.handle)
    and old.worker_code = new.worker_code and old.application_id = new.application_id
    and (new.status <> 'active' or old.status = 'active') then return null; end if;

  select * into a from public.gig_applications where id = new.application_id;
  v_owner := public.application_worker_identity(a.worker_code, a.worker_name);
  if v_owner is null then raise exception 'worker_deleted'; end if;
  if new.worker_code is distinct from a.worker_code and public.application_worker_identity(new.worker_code) is distinct from v_owner then
    raise exception 'invalid_transition';
  end if;
  perform public.assert_instagram_username_available(new.application_id, new.handle, true);
  insert into public.instagram_username_owners(handle_key, owner_id)
  values (public.instagram_username_key(new.handle), v_owner) on conflict (handle_key) do nothing;
  return null;
end; $$;
revoke all on function public.reserve_linked_instagram_username() from public, anon, authenticated;
-- AFTER prevents an ignored upsert from reserving a username that was never linked.
create trigger reserve_linked_instagram_username
after insert or update of application_id, worker_code, platform, handle, status on public.linked_social_accounts
for each row execute function public.reserve_linked_instagram_username();

create function public.check_instagram_account_request() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'pending' and public.social_profile_platform(new.platform) = 'instagram' then
    perform public.assert_instagram_username_available(new.application_id, new.handle, true);
  end if;
  return null;
end; $$;
revoke all on function public.check_instagram_account_request() from public, anon, authenticated;
create trigger check_instagram_account_request
after insert or update of application_id, platform, handle, status on public.social_account_requests
for each row execute function public.check_instagram_account_request();

-- Use the existing authorization and compare-and-set for application edits. A failed link rolls back the decision.
create function public.update_gig_application_account(
  p_actor uuid, p_id uuid, p_expected jsonb, p_name text, p_status text,
  p_platform text, p_handle text, p_profile_url text, p_link boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  if p_link and (p_status <> 'Accepted' or not public.app_is_admin(p_actor)) then raise exception 'forbidden'; end if;
  result := public.update_gig_application(p_actor, p_id, p_expected, p_name, p_status);
  if p_link then
    insert into public.linked_social_accounts(application_id, gig_id, worker_code, platform, handle, profile_url, linked_by)
    values (p_id, result->>'gig_id', result->>'worker_code', coalesce(nullif(p_platform, ''), 'Social'), p_handle, coalesce(p_profile_url, ''), p_actor)
    on conflict (application_id, request_key) do nothing;
    if not exists (select 1 from public.linked_social_accounts l where l.application_id = p_id and l.request_key = ''
      and public.social_profile_platform(l.platform) = public.social_profile_platform(coalesce(nullif(p_platform, ''), 'Social'))
      and public.instagram_username_key(l.handle) = public.instagram_username_key(p_handle)) then
      raise exception 'invalid_transition';
    end if;
  end if;
  if public.social_profile_platform(p_platform) = 'instagram' then
    perform public.assert_instagram_username_available(p_id, p_handle, true);
  end if;
  return result;
end; $$;
revoke all on function public.update_gig_application_account(uuid, uuid, jsonb, text, text, text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.update_gig_application_account(uuid, uuid, jsonb, text, text, text, text, text, boolean) to service_role;

-- An additional-account approval links and decides the request in the same transaction.
create function public.approve_social_account_request(p_actor uuid, p_id uuid, p_expected jsonb, p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.social_account_requests%rowtype; v_link uuid;
begin
  if not public.app_is_admin(p_actor) then raise exception 'forbidden'; end if;
  select * into r from public.social_account_requests where id = p_id for update;
  if not found then raise exception 'not_found'; end if;
  if to_jsonb(r) is distinct from p_expected or r.status not in ('pending', 'changes_requested') then raise exception 'invalid_transition'; end if;
  if public.social_profile_platform(r.platform) = 'instagram' then
    perform 1 from public.gig_applications where id = r.application_id for key share;
    perform public.assert_instagram_username_available(r.application_id, r.handle, true);
    if exists (select 1 from public.linked_social_accounts l
      where public.social_profile_platform(l.platform) = 'instagram' and public.instagram_username_key(l.handle) = public.instagram_username_key(r.handle)
        and l.status <> 'unlinked' and (l.application_id, l.request_key) <> (r.application_id, r.id::text)) then
      raise exception 'profile_already_linked';
    end if;
  end if;
  insert into public.linked_social_accounts(application_id, gig_id, worker_code, platform, handle, profile_url, linked_by, request_key)
  values (r.application_id, r.gig_id, r.worker_code, r.platform, r.handle, r.profile_url, p_actor, r.id::text)
  on conflict (application_id, request_key) do nothing;
  select id into v_link from public.linked_social_accounts l where l.application_id = r.application_id and l.request_key = r.id::text
    and public.social_profile_platform(l.platform) = public.social_profile_platform(r.platform)
    and public.instagram_username_key(l.handle) = public.instagram_username_key(r.handle);
  if not found then raise exception 'invalid_transition'; end if;
  update public.social_account_requests set status = 'approved', review_note = p_note, reviewed_by = p_actor,
    reviewed_at = now(), updated_at = now(), linked_account_id = v_link where id = r.id returning * into r;
  insert into public.audit_events(actor_id, action, resource_id) values (p_actor, 'account_request_approved', r.id::text);
  return to_jsonb(r);
end; $$;
revoke all on function public.approve_social_account_request(uuid, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.approve_social_account_request(uuid, uuid, jsonb, text) to service_role;

notify pgrst, 'reload schema';
