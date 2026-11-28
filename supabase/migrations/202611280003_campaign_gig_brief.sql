-- Campaign briefs in the gig's own shape: a requirements list and sample videos ("See the work"), published as the
-- gig's plain requirement lines and Sample:: lines exactly like gigs created in the admin gig form.

alter table public.brand_campaigns add column if not exists requirements jsonb not null default '[]' check (jsonb_typeof(requirements) = 'array');
alter table public.brand_campaigns add column if not exists samples jsonb not null default '[]' check (jsonb_typeof(samples) = 'array' and jsonb_array_length(samples) <= 6);
