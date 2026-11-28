-- Brand applications: brands apply to Brand Studio without creating an account first.
--
-- Anyone can submit an application (brand, contact and an optional first campaign). The team reviews it; approval
-- creates the brand's sign-in account (the server makes the Supabase user and passes its id here), the brand profile
-- and, when the application included one, the first campaign, all in one transaction. The applicant follows their
-- application with a private status link; only a hash of its token is stored.

create table if not exists public.brand_applications (
  id uuid primary key default gen_random_uuid(),
  company_name text not null check (char_length(btrim(company_name)) between 2 and 120),
  website text not null default '' check (char_length(website) <= 300),
  category text not null default '' check (char_length(category) <= 60),
  logo_url text not null default '' check (logo_url = '' or (char_length(logo_url) <= 2048 and logo_url ~* '^https://')),
  contact_name text not null check (char_length(btrim(contact_name)) between 2 and 120),
  email text not null check (email = lower(btrim(email)) and char_length(email) between 3 and 254 and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  phone text not null default '' check (char_length(phone) <= 30),
  monthly_budget text not null default '' check (char_length(monthly_budget) <= 40),
  goals text not null default '' check (char_length(goals) <= 1000),
  campaign jsonb check (campaign is null or jsonb_typeof(campaign) = 'object'),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  status_token_hash text not null unique check (char_length(status_token_hash) = 64),
  review_note text not null default '' check (char_length(review_note) <= 1000),
  reviewed_by uuid references auth.users(id),
  reviewed_at timestamptz,
  user_id uuid references auth.users(id) on delete set null,
  brand_id uuid references public.brand_accounts(id) on delete set null,
  campaign_id uuid references public.brand_campaigns(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One open application per address: a second submission is answered with the first one's status instead.
create unique index if not exists brand_applications_one_pending on public.brand_applications(email) where status = 'pending';
create index if not exists brand_applications_review on public.brand_applications(status, created_at);
create index if not exists brand_applications_email on public.brand_applications(email, created_at desc);

alter table public.brand_applications enable row level security;
revoke all on public.brand_applications from anon, authenticated;
grant all on public.brand_applications to service_role;

create or replace function public.approve_brand_application(p_actor uuid, p_application uuid, p_user uuid, p_campaign jsonb default null, p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.brand_applications%rowtype; b uuid; c uuid;
begin
  if not public.app_is_admin(p_actor) then raise exception 'forbidden'; end if;
  select * into a from public.brand_applications where id = p_application for update;
  if not found then raise exception 'not_found'; end if;
  if a.status <> 'pending' then raise exception 'invalid_transition'; end if;
  if p_user is null then raise exception 'invalid_transition'; end if;

  -- An address that already runs a brand keeps it; the application only adds its campaign.
  insert into public.brand_accounts(user_id, company_name, website, category, contact_name, phone, logo_url, monthly_budget)
  values (p_user, a.company_name, a.website, a.category, a.contact_name, a.phone, a.logo_url, a.monthly_budget)
  on conflict (user_id) do update set updated_at = now()
  returning id into b;

  if p_campaign is not null then
    insert into public.brand_campaigns(
      brand_id, title, product, product_url, objective, platforms, pay_model, cpm_inr, per_post_inr, max_payout_per_post_inr,
      min_views, budget_inr, target_creators, min_followers, niches, languages, regions, brief, hooks, dos, donts, hashtags,
      reference_urls, review_mode, starts_on, ends_on, status, submitted_at
    ) values (
      b, p_campaign->>'title', coalesce(p_campaign->>'product', ''), coalesce(p_campaign->>'product_url', ''),
      coalesce(p_campaign->>'objective', 'awareness'),
      array(select jsonb_array_elements_text(coalesce(p_campaign->'platforms', '["Instagram"]'::jsonb))),
      p_campaign->>'pay_model', coalesce((p_campaign->>'cpm_inr')::numeric, 0), coalesce((p_campaign->>'per_post_inr')::numeric, 0),
      (p_campaign->>'max_payout_per_post_inr')::numeric, coalesce((p_campaign->>'min_views')::integer, 0),
      (p_campaign->>'budget_inr')::numeric, coalesce((p_campaign->>'target_creators')::integer, 10),
      coalesce((p_campaign->>'min_followers')::integer, 0),
      array(select jsonb_array_elements_text(coalesce(p_campaign->'niches', '[]'::jsonb))),
      array(select jsonb_array_elements_text(coalesce(p_campaign->'languages', '[]'::jsonb))),
      coalesce(p_campaign->>'regions', ''), coalesce(p_campaign->>'brief', ''),
      coalesce(p_campaign->'hooks', '[]'::jsonb), coalesce(p_campaign->'dos', '[]'::jsonb), coalesce(p_campaign->'donts', '[]'::jsonb),
      coalesce(p_campaign->>'hashtags', ''), coalesce(p_campaign->'reference_urls', '[]'::jsonb),
      coalesce(p_campaign->>'review_mode', 'draft_review'), (p_campaign->>'starts_on')::date, (p_campaign->>'ends_on')::date,
      'in_review', now()
    ) returning id into c;
  end if;

  update public.brand_applications
     set status = 'approved', user_id = p_user, brand_id = b, campaign_id = c, review_note = left(coalesce(p_note, ''), 1000),
         reviewed_by = p_actor, reviewed_at = now(), updated_at = now()
   where id = a.id;
  insert into public.audit_events(actor_id, action, resource_id, details)
  values (p_actor, 'brand_application_approved', a.id::text, jsonb_build_object('userId', p_user, 'brandId', b, 'campaignId', c));
  return jsonb_build_object('id', a.id, 'brandId', b, 'campaignId', c, 'userId', p_user);
end; $$;

revoke all on function public.approve_brand_application(uuid, uuid, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.approve_brand_application(uuid, uuid, uuid, jsonb, text) to service_role;
