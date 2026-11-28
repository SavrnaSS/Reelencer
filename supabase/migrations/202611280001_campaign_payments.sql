-- Campaign payments: a brand campaign goes live only once it's paid.
--
-- Flow: in_review → (team approves the content) → awaiting_payment → (Payoneer payment confirmed) → live.
-- Paying after the content review means a rejected campaign never needs a refund. The server confirms every payment
-- with Payoneer itself (notifications are not trusted on their own) before calling record_campaign_payment, and the
-- gig is published by publish_funded_campaign only for a funded campaign. Teams can still publish a campaign that was
-- paid offline (invoice) through publish_brand_campaign.

alter table public.brand_campaigns drop constraint if exists brand_campaigns_status_check;
alter table public.brand_campaigns add constraint brand_campaigns_status_check
  check (status in ('draft','in_review','changes_requested','awaiting_payment','live','paused','completed','rejected'));
alter table public.brand_campaigns add column if not exists funded_at timestamptz;
alter table public.brand_campaigns add column if not exists approved_at timestamptz;

-- Billing details for invoices and the payment provider (street, city, zip, state, country, gstin, legal_name).
alter table public.brand_accounts add column if not exists billing jsonb not null default '{}' check (jsonb_typeof(billing) = 'object');

create table if not exists public.campaign_payments (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.brand_campaigns(id) on delete cascade,
  brand_id uuid not null references public.brand_accounts(id) on delete cascade,
  provider text not null check (provider in ('payoneer','simulated','offline')),
  status text not null default 'pending' check (status in ('pending','succeeded','failed','cancelled','expired')),
  amount_inr numeric(12,2) not null check (amount_inr > 0),
  currency text not null check (char_length(currency) = 3),
  amount numeric(14,2) not null check (amount > 0),
  -- Our reference sent to the provider (unique); the provider's session id once created.
  transaction_id text not null unique check (char_length(transaction_id) between 8 and 64),
  provider_session_id text unique,
  provider_status text not null default '' check (char_length(provider_status) <= 80),
  provider_reason text not null default '' check (char_length(provider_reason) <= 120),
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  paid_at timestamptz
);
-- At most one open checkout per campaign, and at most one successful payment.
create unique index if not exists campaign_payments_one_pending on public.campaign_payments(campaign_id) where status = 'pending';
create unique index if not exists campaign_payments_one_paid on public.campaign_payments(campaign_id) where status = 'succeeded';
create index if not exists campaign_payments_campaign on public.campaign_payments(campaign_id, created_at desc);

alter table public.campaign_payments enable row level security;
revoke all on public.campaign_payments from anon, authenticated;
grant all on public.campaign_payments to service_role;

-- The team approves the content; the campaign then waits for payment.
create or replace function public.approve_campaign_content(p_actor uuid, p_campaign uuid, p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.brand_campaigns%rowtype;
begin
  if not public.app_is_admin(p_actor) then raise exception 'forbidden'; end if;
  select * into c from public.brand_campaigns where id = p_campaign for update;
  if not found then raise exception 'not_found'; end if;
  if c.status <> 'in_review' then raise exception 'invalid_transition'; end if;
  update public.brand_campaigns
     set status = 'awaiting_payment', review_note = left(coalesce(p_note, ''), 1000), reviewed_at = now(), reviewed_by = p_actor,
         approved_at = now(), updated_at = now()
   where id = c.id;
  insert into public.audit_events(actor_id, action, resource_id, details)
  values (p_actor, 'brand_campaign_approved_awaiting_payment', c.id::text, jsonb_build_object('budget', c.budget_inr));
  return jsonb_build_object('id', c.id, 'status', 'awaiting_payment');
end; $$;

-- Records a provider-confirmed payment state. Idempotent: a payment that already succeeded never changes again.
create or replace function public.record_campaign_payment(p_payment uuid, p_status text, p_provider_status text default '', p_reason text default '', p_details jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare pay public.campaign_payments%rowtype; c public.brand_campaigns%rowtype; newly boolean := false;
begin
  if p_status not in ('pending','succeeded','failed','cancelled','expired') then raise exception 'invalid_transition'; end if;
  select * into pay from public.campaign_payments where id = p_payment for update;
  if not found then raise exception 'not_found'; end if;
  select * into c from public.brand_campaigns where id = pay.campaign_id for update;
  if pay.status = 'succeeded' then
    return jsonb_build_object('paymentId', pay.id, 'campaignId', pay.campaign_id, 'status', pay.status, 'newlyPaid', false, 'campaignStatus', c.status);
  end if;
  update public.campaign_payments
     set status = p_status, provider_status = left(coalesce(p_provider_status, ''), 80), provider_reason = left(coalesce(p_reason, ''), 120),
         details = details || coalesce(p_details, '{}'::jsonb), updated_at = now(),
         paid_at = case when p_status = 'succeeded' then now() else paid_at end
   where id = pay.id;
  if p_status = 'succeeded' then
    newly := true;
    update public.brand_campaigns set funding_status = 'funded', funded_at = now(), updated_at = now() where id = c.id;
    insert into public.audit_events(actor_id, action, resource_id, details)
    values (null, 'brand_campaign_paid', c.id::text, jsonb_build_object('paymentId', pay.id, 'provider', pay.provider, 'amountINR', pay.amount_inr));
  end if;
  return jsonb_build_object('paymentId', pay.id, 'campaignId', pay.campaign_id, 'status', p_status, 'newlyPaid', newly, 'campaignStatus', c.status);
end; $$;

-- Publishes the gig for a paid campaign. Called by the server after a confirmed payment (no admin actor).
create or replace function public.publish_funded_campaign(p_campaign uuid, p_gig jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.brand_campaigns%rowtype; new_gig text;
begin
  select * into c from public.brand_campaigns where id = p_campaign for update;
  if not found then raise exception 'not_found'; end if;
  if c.status = 'live' and c.gig_id is not null then return jsonb_build_object('id', c.id, 'gigId', c.gig_id, 'status', 'live', 'idempotent', true); end if;
  if c.status <> 'awaiting_payment' or c.funding_status <> 'funded' or c.gig_id is not null then raise exception 'invalid_transition'; end if;
  insert into public.gigs(title, company, verified, platform, location, workload, payout, payout_type, gig_type, application_mode, requirements, status, posted_at)
  values (
    p_gig->>'title', p_gig->>'company', true, p_gig->>'platform', coalesce(p_gig->>'location', 'Remote'),
    p_gig->>'workload', p_gig->>'payout', p_gig->>'payout_type', coalesce(p_gig->>'gig_type', 'Content Posting'),
    coalesce(p_gig->>'application_mode', 'apply'), coalesce(p_gig->'requirements', '[]'::jsonb), 'Open', now()
  ) returning id into new_gig;
  update public.brand_campaigns set status = 'live', gig_id = new_gig, launched_at = coalesce(launched_at, now()), updated_at = now() where id = c.id;
  insert into public.audit_events(actor_id, action, resource_id, details)
  values (null, 'brand_campaign_published', c.id::text, jsonb_build_object('gigId', new_gig, 'funding', 'funded', 'trigger', 'payment'));
  return jsonb_build_object('id', c.id, 'gigId', new_gig, 'status', 'live');
end; $$;

-- Team override: publish a campaign paid offline (invoice), from review or from awaiting payment.
create or replace function public.publish_brand_campaign(p_actor uuid, p_campaign uuid, p_gig jsonb, p_funding text default 'invoiced', p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.brand_campaigns%rowtype; new_gig text;
begin
  if not public.app_is_admin(p_actor) then raise exception 'forbidden'; end if;
  if p_funding not in ('unfunded','invoiced','funded') then raise exception 'invalid_transition'; end if;
  select * into c from public.brand_campaigns where id = p_campaign for update;
  if not found then raise exception 'not_found'; end if;
  if c.status not in ('in_review','awaiting_payment') or c.gig_id is not null then raise exception 'invalid_transition'; end if;
  insert into public.gigs(title, company, verified, platform, location, workload, payout, payout_type, gig_type, application_mode, requirements, status, posted_at)
  values (
    p_gig->>'title', p_gig->>'company', true, p_gig->>'platform', coalesce(p_gig->>'location', 'Remote'),
    p_gig->>'workload', p_gig->>'payout', p_gig->>'payout_type', coalesce(p_gig->>'gig_type', 'Content Posting'),
    coalesce(p_gig->>'application_mode', 'apply'), coalesce(p_gig->'requirements', '[]'::jsonb), 'Open', now()
  ) returning id into new_gig;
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

revoke all on function public.approve_campaign_content(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.record_campaign_payment(uuid, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.publish_funded_campaign(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.publish_brand_campaign(uuid, uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.approve_campaign_content(uuid, uuid, text) to service_role;
grant execute on function public.record_campaign_payment(uuid, text, text, text, jsonb) to service_role;
grant execute on function public.publish_funded_campaign(uuid, jsonb) to service_role;
grant execute on function public.publish_brand_campaign(uuid, uuid, jsonb, text, text) to service_role;
