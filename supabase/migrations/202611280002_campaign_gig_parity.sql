-- Campaigns publish with the same settings gigs carry.
--
-- New campaign settings: posting volume (reels per creator and cadence → the gig's workload), the established-creator
-- hold (gigs.new_creator_hold), proposal mode, and account instructions. A "base + views" campaign also publishes its
-- base-pay plan (creator_payout_plans, scoped to the new gig, rate following the gig's view rate): the same plan type
-- the team assigns to creators on gigs today, so the platform credits it exactly like a gig plan.

alter table public.brand_campaigns add column if not exists reels_per_creator integer not null default 7 check (reels_per_creator between 1 and 100);
alter table public.brand_campaigns add column if not exists cadence text not null default 'week' check (cadence in ('week','month','campaign'));
alter table public.brand_campaigns add column if not exists established_only boolean not null default false;
alter table public.brand_campaigns add column if not exists ask_for_pitch boolean not null default false;
alter table public.brand_campaigns add column if not exists account_instructions text not null default '' check (char_length(account_instructions) <= 2000);
alter table public.brand_campaigns add column if not exists payout_plan_id uuid;

-- Inserts the gig (and, when given, its plan) for a campaign. Internal to the publish functions below.
create or replace function public.create_campaign_gig(p_campaign uuid, p_gig jsonb, p_actor uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare new_gig text; plan_id uuid;
begin
  insert into public.gigs(title, company, verified, platform, location, workload, payout, payout_type, gig_type, application_mode, requirements, status, posted_at, new_creator_hold)
  values (
    p_gig->>'title', p_gig->>'company', true, p_gig->>'platform', coalesce(p_gig->>'location', 'Remote'),
    p_gig->>'workload', p_gig->>'payout', p_gig->>'payout_type', coalesce(p_gig->>'gig_type', 'Content Posting'),
    coalesce(p_gig->>'application_mode', 'apply'), coalesce(p_gig->'requirements', '[]'::jsonb), 'Open', now(),
    coalesce((p_gig->>'new_creator_hold')::boolean, false)
  ) returning id into new_gig;
  if jsonb_typeof(p_gig->'plan') = 'object' then
    insert into public.creator_payout_plans(name, description, base_inr, threshold_views, rate_inr, mode, gig_id, active, created_by, updated_by)
    values (
      left(coalesce(p_gig->'plan'->>'name', 'Campaign plan'), 80), left(coalesce(p_gig->'plan'->>'description', ''), 300),
      (p_gig->'plan'->>'base_inr')::numeric, (p_gig->'plan'->>'threshold_views')::bigint, null,
      coalesce(p_gig->'plan'->>'mode', 'all'), new_gig, true, p_actor, p_actor
    ) returning id into plan_id;
    update public.brand_campaigns set payout_plan_id = plan_id where id = p_campaign;
  end if;
  return new_gig;
end; $$;

create or replace function public.publish_funded_campaign(p_campaign uuid, p_gig jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.brand_campaigns%rowtype; new_gig text;
begin
  select * into c from public.brand_campaigns where id = p_campaign for update;
  if not found then raise exception 'not_found'; end if;
  if c.status = 'live' and c.gig_id is not null then return jsonb_build_object('id', c.id, 'gigId', c.gig_id, 'status', 'live', 'idempotent', true); end if;
  if c.status <> 'awaiting_payment' or c.funding_status <> 'funded' or c.gig_id is not null then raise exception 'invalid_transition'; end if;
  new_gig := public.create_campaign_gig(c.id, p_gig, null);
  update public.brand_campaigns set status = 'live', gig_id = new_gig, launched_at = coalesce(launched_at, now()), updated_at = now() where id = c.id;
  insert into public.audit_events(actor_id, action, resource_id, details)
  values (null, 'brand_campaign_published', c.id::text, jsonb_build_object('gigId', new_gig, 'funding', 'funded', 'trigger', 'payment'));
  return jsonb_build_object('id', c.id, 'gigId', new_gig, 'status', 'live');
end; $$;

create or replace function public.publish_brand_campaign(p_actor uuid, p_campaign uuid, p_gig jsonb, p_funding text default 'invoiced', p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.brand_campaigns%rowtype; new_gig text;
begin
  if not public.app_is_admin(p_actor) then raise exception 'forbidden'; end if;
  if p_funding not in ('unfunded','invoiced','funded') then raise exception 'invalid_transition'; end if;
  select * into c from public.brand_campaigns where id = p_campaign for update;
  if not found then raise exception 'not_found'; end if;
  if c.status not in ('in_review','awaiting_payment') or c.gig_id is not null then raise exception 'invalid_transition'; end if;
  new_gig := public.create_campaign_gig(c.id, p_gig, p_actor);
  update public.brand_campaigns
     set status = 'live', gig_id = new_gig, funding_status = p_funding, review_note = left(coalesce(p_note, ''), 1000),
         reviewed_at = coalesce(reviewed_at, now()), reviewed_by = coalesce(reviewed_by, p_actor), approved_at = coalesce(approved_at, now()),
         funded_at = case when p_funding = 'funded' then coalesce(funded_at, now()) else funded_at end,
         launched_at = coalesce(launched_at, now()), updated_at = now()
   where id = c.id;
  insert into public.audit_events(actor_id, action, resource_id, details)
  values (p_actor, 'brand_campaign_published', c.id::text, jsonb_build_object('gigId', new_gig, 'funding', p_funding, 'trigger', 'team'));
  return jsonb_build_object('id', c.id, 'gigId', new_gig, 'status', 'live');
end; $$;

revoke all on function public.create_campaign_gig(uuid, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.publish_funded_campaign(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.publish_brand_campaign(uuid, uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.create_campaign_gig(uuid, jsonb, uuid) to service_role;
grant execute on function public.publish_funded_campaign(uuid, jsonb) to service_role;
grant execute on function public.publish_brand_campaign(uuid, uuid, jsonb, text, text) to service_role;
