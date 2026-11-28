-- Brand Studio: brands sign up, build creator campaigns themselves and track them live.
--
-- A brand drafts a campaign (pay model, budget, creator criteria, brief and hooks) and submits it. The team reviews
-- it; approval publishes it as an ordinary gig (gig_type 'Content Posting'), so creators apply, get linked and have
-- their reels tracked through the existing pipeline. The brand's dashboard reads that gig's applications, linked
-- accounts, reels and view measurements back, and prices them at the brand's own rates.
--
-- Everything is server-only through the service role, like the other sensitive tables.

create table if not exists public.brand_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  company_name text not null check (char_length(btrim(company_name)) between 2 and 120),
  website text not null default '' check (char_length(website) <= 300),
  category text not null default '' check (char_length(category) <= 60),
  contact_name text not null default '' check (char_length(contact_name) <= 120),
  phone text not null default '' check (char_length(phone) <= 30),
  logo_url text not null default '' check (logo_url = '' or (char_length(logo_url) <= 2048 and logo_url ~* '^https://')),
  monthly_budget text not null default '' check (char_length(monthly_budget) <= 40),
  status text not null default 'active' check (status in ('active','suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.brand_campaigns (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brand_accounts(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 3 and 120),
  product text not null default '' check (char_length(product) <= 200),
  product_url text not null default '' check (char_length(product_url) <= 500),
  objective text not null default 'awareness' check (objective in ('awareness','sales','app_installs','ugc','launch')),
  platforms text[] not null default array['Instagram'] check (cardinality(platforms) between 1 and 4),
  pay_model text not null default 'cpm' check (pay_model in ('cpm','per_post','hybrid')),
  -- Brand-side prices (what the brand pays). Creators see these minus the platform fee.
  cpm_inr numeric(12,2) not null default 0 check (cpm_inr >= 0),
  per_post_inr numeric(12,2) not null default 0 check (per_post_inr >= 0),
  max_payout_per_post_inr numeric(12,2) check (max_payout_per_post_inr is null or max_payout_per_post_inr > 0),
  min_views integer not null default 0 check (min_views >= 0),
  budget_inr numeric(12,2) not null check (budget_inr > 0),
  platform_fee_rate numeric(4,3) not null default 0.200 check (platform_fee_rate >= 0 and platform_fee_rate < 1),
  target_creators integer not null default 10 check (target_creators between 1 and 5000),
  min_followers integer not null default 0 check (min_followers >= 0),
  niches text[] not null default '{}',
  languages text[] not null default '{}',
  regions text not null default '' check (char_length(regions) <= 200),
  brief text not null default '' check (char_length(brief) <= 6000),
  hooks jsonb not null default '[]' check (jsonb_typeof(hooks) = 'array'),
  dos jsonb not null default '[]' check (jsonb_typeof(dos) = 'array'),
  donts jsonb not null default '[]' check (jsonb_typeof(donts) = 'array'),
  hashtags text not null default '' check (char_length(hashtags) <= 400),
  reference_urls jsonb not null default '[]' check (jsonb_typeof(reference_urls) = 'array'),
  review_mode text not null default 'draft_review' check (review_mode in ('draft_review','post_live')),
  starts_on date,
  ends_on date,
  status text not null default 'draft' check (status in ('draft','in_review','changes_requested','live','paused','completed','rejected')),
  funding_status text not null default 'unfunded' check (funding_status in ('unfunded','invoiced','funded')),
  gig_id text unique references public.gigs(id) on delete set null,
  review_note text not null default '' check (char_length(review_note) <= 1000),
  submitted_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id),
  launched_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_on is null or starts_on is null or ends_on >= starts_on),
  check (
    (pay_model = 'cpm' and cpm_inr > 0) or
    (pay_model = 'per_post' and per_post_inr > 0) or
    (pay_model = 'hybrid' and cpm_inr > 0 and per_post_inr > 0)
  )
);
create index if not exists brand_campaigns_brand on public.brand_campaigns(brand_id, created_at desc);
create index if not exists brand_campaigns_review on public.brand_campaigns(status, submitted_at) where status = 'in_review';

alter table public.brand_accounts enable row level security;
alter table public.brand_campaigns enable row level security;
revoke all on public.brand_accounts, public.brand_campaigns from anon, authenticated;
grant all on public.brand_accounts, public.brand_campaigns to service_role;

-- Approval and the gig it publishes happen together: a campaign is never live without its gig, and a gig is never
-- published twice. The gig's fields are prepared by the server (lib/brandCampaigns.campaignGigRow).
create or replace function public.publish_brand_campaign(p_actor uuid, p_campaign uuid, p_gig jsonb, p_funding text default 'invoiced', p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c public.brand_campaigns%rowtype; new_gig text;
begin
  if not public.app_is_admin(p_actor) then raise exception 'forbidden'; end if;
  if p_funding not in ('unfunded','invoiced','funded') then raise exception 'invalid_transition'; end if;
  select * into c from public.brand_campaigns where id = p_campaign for update;
  if not found then raise exception 'not_found'; end if;
  if c.status <> 'in_review' or c.gig_id is not null then raise exception 'invalid_transition'; end if;
  insert into public.gigs(title, company, verified, platform, location, workload, payout, payout_type, gig_type, application_mode, requirements, status, posted_at)
  values (
    p_gig->>'title', p_gig->>'company', true, p_gig->>'platform', coalesce(p_gig->>'location', 'Remote'),
    p_gig->>'workload', p_gig->>'payout', p_gig->>'payout_type', coalesce(p_gig->>'gig_type', 'Content Posting'),
    coalesce(p_gig->>'application_mode', 'apply'), coalesce(p_gig->'requirements', '[]'::jsonb), 'Open', now()
  ) returning id into new_gig;
  update public.brand_campaigns
     set status = 'live', gig_id = new_gig, funding_status = p_funding, review_note = left(coalesce(p_note, ''), 1000),
         reviewed_at = now(), reviewed_by = p_actor, launched_at = coalesce(launched_at, now()), updated_at = now()
   where id = c.id;
  insert into public.audit_events(actor_id, action, resource_id, details)
  values (p_actor, 'brand_campaign_published', c.id::text, jsonb_build_object('gigId', new_gig, 'funding', p_funding));
  return jsonb_build_object('id', c.id, 'gigId', new_gig, 'status', 'live');
end; $$;

revoke all on function public.publish_brand_campaign(uuid, uuid, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.publish_brand_campaign(uuid, uuid, jsonb, text, text) to service_role;
