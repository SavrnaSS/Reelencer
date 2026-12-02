-- Automatic WhatsApp group invites, configured per gig.
--
-- An admin attaches a WhatsApp group to a gig. Every new application to that gig is queued for an invite that goes out
-- `delay_seconds` after submission (50 by default): the link is saved on the application (so it shows on the creator's
-- dashboard) and emailed to the creator's registered address.
--
-- Delivery is at most once per application: the queue is keyed by application, and due rows are claimed atomically
-- (FOR UPDATE SKIP LOCKED with a lease), so the in-request timer and the every-minute job can never both send it.

create table if not exists public.gig_whatsapp_invites (
  gig_id text primary key references public.gigs(id) on delete cascade,
  whatsapp_link text not null check (
    char_length(whatsapp_link) <= 500
    and whatsapp_link ~* '^https://(chat\.whatsapp\.com|wa\.me|(www\.)?whatsapp\.com)/[^[:space:]]+$'
  ),
  enabled boolean not null default true,
  delay_seconds integer not null default 50 check (delay_seconds between 0 and 86400),
  -- Optional line from the hiring team, shown in the invite email.
  note text not null default '' check (char_length(note) <= 1000),
  -- Sends act as this administrator; delivery stops if they lose admin access.
  owner_id uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.whatsapp_invite_deliveries (
  application_id uuid primary key references public.gig_applications(id) on delete cascade,
  gig_id text not null references public.gigs(id) on delete cascade,
  due_at timestamptz not null,
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'skipped', 'failed')),
  attempts integer not null default 0 check (attempts >= 0),
  locked_until timestamptz,
  email_sent boolean not null default false,
  reason text check (char_length(reason) <= 500),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists whatsapp_invite_deliveries_due on public.whatsapp_invite_deliveries(due_at) where status in ('queued', 'sending');
create index if not exists whatsapp_invite_deliveries_gig on public.whatsapp_invite_deliveries(gig_id, created_at desc);

-- Claims up to p_limit due invites (optionally only one application) and leases them for two minutes.
-- A lease that expires (crashed sender) makes the row claimable again; attempts counts every claim.
create or replace function public.claim_whatsapp_invites(p_limit integer, p_application uuid default null)
returns setof public.whatsapp_invite_deliveries
language sql security definer set search_path = '' as $$
  update public.whatsapp_invite_deliveries d
     set status = 'sending', attempts = d.attempts + 1, locked_until = now() + interval '2 minutes'
   where d.application_id in (
     select q.application_id from public.whatsapp_invite_deliveries q
      where q.due_at <= now()
        and (q.status = 'queued' or (q.status = 'sending' and q.locked_until < now()))
        and (p_application is null or q.application_id = p_application)
      order by q.due_at
      limit greatest(1, least(coalesce(p_limit, 25), 100))
      for update skip locked
   )
  returning d.*;
$$;

-- Same posture as the other automation tables: server-only through the service role.
alter table public.gig_whatsapp_invites enable row level security;
alter table public.whatsapp_invite_deliveries enable row level security;
revoke all on public.gig_whatsapp_invites, public.whatsapp_invite_deliveries from public, anon, authenticated;
grant all on public.gig_whatsapp_invites, public.whatsapp_invite_deliveries to service_role;
revoke all on function public.claim_whatsapp_invites(integer, uuid) from public, anon, authenticated;
grant execute on function public.claim_whatsapp_invites(integer, uuid) to service_role;
