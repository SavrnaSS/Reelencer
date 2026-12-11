-- Restore the same saved link after an admin confirms it or a public read matches its permanent ID.
create function public.restore_saved_social_profile(
  p_account uuid, p_expected_handle text, p_expected_health jsonb,
  p_actor uuid default null, p_verified_id text default null, p_default_profile_url text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a public.linked_social_accounts;
  v_worker text;
  v_platform text;
  restored jsonb;
begin
  if p_actor is not null and not coalesce(public.app_is_admin(p_actor), false) then
    raise exception 'forbidden';
  end if;
  select worker_code, public.social_profile_platform(platform) into v_worker, v_platform
    from public.linked_social_accounts where id = p_account;
  if not found then raise exception 'not_found'; end if;
  -- Use the same lock order as the shared recovery transaction below.
  perform pg_advisory_xact_lock(hashtextextended('profile-recovery-worker:' || v_worker, 0));
  perform pg_advisory_xact_lock(hashtextextended('profile-recovery-handle:' || v_platform || ':' || lower(btrim(p_expected_handle)), 0));
  select * into a from public.linked_social_accounts where id = p_account for update;
  if not found or a.worker_code is distinct from v_worker or public.social_profile_platform(a.platform) is distinct from v_platform
    or a.handle is distinct from p_expected_handle or a.status <> 'unlinked'
    or a.profile_health->>'status' is distinct from 'missing' or a.profile_health is distinct from p_expected_health then
    raise exception 'invalid_transition';
  end if;
  if p_actor is null then
    if a.platform_user_id = '' or a.platform_user_id is distinct from p_verified_id then raise exception 'identity_mismatch'; end if;
    if a.profile_health->>'confirmedBy' is not null or a.profile_health ? 'recovery' then raise exception 'invalid_transition'; end if;
  end if;

  restored := public.update_social_profile_recovery(a.id, a.profile_health,
    jsonb_build_object('status', 'healthy', 'checkedAt', to_jsonb(now()), 'missingChecks', 0),
    a.worker_code, true, a.handle, coalesce(nullif(btrim(a.profile_url), ''), p_default_profile_url), null, null);
  insert into public.audit_events(actor_id, action, resource_id, details)
  values (p_actor, 'social_account_link_restored', a.id::text,
    jsonb_build_object('handle', a.handle, 'method', case when p_actor is null then 'platform_id' else 'admin' end));
  return restored;
exception when unique_violation then
  raise exception 'profile_already_linked';
end; $$;
revoke all on function public.restore_saved_social_profile(uuid,text,jsonb,uuid,text,text) from public, anon, authenticated;
grant execute on function public.restore_saved_social_profile(uuid,text,jsonb,uuid,text,text) to service_role;
notify pgrst, 'reload schema';
