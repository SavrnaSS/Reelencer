-- Client tasks on Project gigs paid per task (for example: sign a client up, then send their email as proof).
-- An approved creator sends each acquired client's email; the team approves or rejects it. An approval credits the
-- gig's per-task payout to the creator's wallet exactly once, through the same work_items ledger as every other
-- earning, so withdrawals, payouts and the wallet need no changes.

create table if not exists public.gig_task_submissions (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.gig_applications(id) on delete cascade,
  gig_id text not null references public.gigs(id),
  worker_id uuid not null references public.profiles(id),
  client_email text not null check (char_length(client_email) between 6 and 254 and client_email = lower(btrim(client_email))),
  client_name text check (client_name is null or char_length(client_name) <= 120),
  proof_url text check (proof_url is null or (char_length(proof_url) <= 500 and proof_url ~* '^https://')),
  note text check (note is null or char_length(note) <= 500),
  status text not null default 'Pending' check (status in ('Pending', 'Approved', 'Rejected')),
  reason text check (reason is null or char_length(reason) <= 60),
  review_note text check (review_note is null or char_length(review_note) <= 1000),
  reward_inr numeric(12,2) check (reward_inr is null or reward_inr > 0),
  work_item_id uuid references public.work_items(id),
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  check ((status = 'Approved') = (work_item_id is not null))
);
-- One client counts once per gig, whoever sends it and whatever happened to it: a rejected client can't be resent.
create unique index if not exists gig_task_submissions_one_per_client on public.gig_task_submissions(gig_id, client_email);
create index if not exists gig_task_submissions_application on public.gig_task_submissions(application_id, submitted_at desc);
create index if not exists gig_task_submissions_queue on public.gig_task_submissions(status, submitted_at);
create index if not exists gig_task_submissions_worker on public.gig_task_submissions(worker_id, submitted_at desc);

alter table public.gig_task_submissions enable row level security;
revoke all on public.gig_task_submissions from public, anon, authenticated;
grant select on public.gig_task_submissions to service_role;

-- The gig's per-task rate in INR, or null when the payout isn't a plain rupee amount (same rule as reel credits).
create or replace function public.gig_task_rate(p_gig text) returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare g public.gigs%rowtype; rate numeric;
begin
  select * into g from public.gigs where id = p_gig;
  if not found or lower(btrim(coalesce(g.payout_type, ''))) <> 'per task' then return null; end if;
  if btrim(coalesce(g.payout, '')) !~ '^(₹|INR)?[[:space:]]*([0-9]+|[0-9]{1,3}(,[0-9]{2,3})+)([.][0-9]{1,2})?$' then return null; end if;
  rate := replace(regexp_replace(g.payout, '[^0-9.,]', '', 'g'), ',', '')::numeric;
  if rate <= 0 or rate > 9999999999.99 then return null; end if;
  return rate;
end; $$;

create or replace function public.submit_gig_task(
  p_worker uuid, p_application uuid, p_email text,
  p_name text default null, p_proof text default null, p_note text default null, p_daily_limit integer default 50
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare app public.gig_applications%rowtype; g public.gigs%rowtype; v_email text; v_id uuid; recent integer;
  v_owner_email text; prior public.gig_task_submissions%rowtype;
begin
  v_email := lower(btrim(coalesce(p_email, '')));
  if char_length(v_email) > 254 or v_email !~ '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$' then
    raise exception 'invalid_email';
  end if;
  -- Locks the application: one creator's submissions are counted and inserted one at a time.
  select * into app from public.gig_applications where id = p_application for update;
  if not found or public.social_account_owner(app.worker_code) is distinct from p_worker then raise exception 'not_found'; end if;
  if app.status <> 'Accepted' then raise exception 'not_approved'; end if;
  select * into g from public.gigs where id = app.gig_id;
  if lower(btrim(coalesce(g.gig_type, ''))) <> 'project' or lower(btrim(coalesce(g.payout_type, ''))) <> 'per task' then raise exception 'not_task_gig'; end if;
  select email into v_owner_email from public.profiles where id = p_worker and active;
  if not found then raise exception 'worker_inactive'; end if;
  if lower(btrim(coalesce(v_owner_email, ''))) = v_email then raise exception 'own_email'; end if;
  select * into prior from public.gig_task_submissions where gig_id = app.gig_id and client_email = v_email;
  if found then
    if prior.application_id = app.id then raise exception 'already_submitted'; end if;
    raise exception 'duplicate_client';
  end if;
  select count(*) into recent from public.gig_task_submissions where application_id = app.id and submitted_at > now() - interval '24 hours';
  if recent >= greatest(coalesce(p_daily_limit, 50), 1) then raise exception 'daily_limit'; end if;
  insert into public.gig_task_submissions(application_id, gig_id, worker_id, client_email, client_name, proof_url, note)
    values (app.id, app.gig_id, p_worker, v_email, nullif(btrim(coalesce(p_name, '')), ''), nullif(btrim(coalesce(p_proof, '')), ''), nullif(btrim(coalesce(p_note, '')), ''))
    returning id into v_id;
  return jsonb_build_object('id', v_id, 'clientEmail', v_email, 'status', 'Pending');
exception when unique_violation then
  -- Another creator sent the same client in the same instant.
  raise exception 'duplicate_client';
end; $$;

create or replace function public.review_gig_task(p_actor uuid, p_id uuid, p_decision text, p_reason text default null, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s public.gig_task_submissions%rowtype; v_worker uuid; rate numeric; credit uuid;
begin
  if p_actor is null or not public.app_is_admin(p_actor) then raise exception 'forbidden'; end if;
  if p_decision not in ('Approved', 'Rejected') then raise exception 'invalid_decision'; end if;
  select worker_id into v_worker from public.gig_task_submissions where id = p_id;
  if not found then raise exception 'not_found'; end if;
  -- Same lock order as claims and withdrawals: the creator's profile first, then the row being paid.
  perform 1 from public.profiles where id = v_worker for update;
  select * into s from public.gig_task_submissions where id = p_id for update;

  if p_decision = 'Approved' then
    if s.status = 'Approved' then
      return jsonb_build_object('id', s.id, 'status', s.status, 'credited', false, 'amountINR', s.reward_inr, 'idempotent', true);
    end if;
    perform 1 from public.profiles where id = s.worker_id and role = 'Worker' and active;
    if not found then raise exception 'worker_inactive'; end if;
    rate := public.gig_task_rate(s.gig_id);
    if rate is null then raise exception 'invalid_inr_rate'; end if;
    -- The public id makes a second credit for the same client impossible, even after a status change.
    insert into public.work_items(public_id, worker_id, title, type, status, reward_inr, created_by, completed_at, submission, review)
      values ('TASK-' || s.id::text, s.worker_id, 'Approved client task', 'Task payout', 'Approved', rate, p_actor::text, now(),
        jsonb_build_object('taskId', s.id, 'gigId', s.gig_id, 'applicationId', s.application_id, 'clientEmail', s.client_email, 'rateINR', rate),
        jsonb_build_object('source', 'client_task_review', 'taskId', s.id, 'note', coalesce(p_note, '')))
      returning id into credit;
    update public.gig_task_submissions
      set status = 'Approved', reward_inr = rate, work_item_id = credit, reason = null,
          review_note = nullif(btrim(coalesce(p_note, '')), ''), reviewed_at = now(), reviewed_by = p_actor, updated_at = now()
      where id = s.id;
  else
    if s.status = 'Approved' then raise exception 'already_paid'; end if;
    if s.status = 'Rejected' then
      return jsonb_build_object('id', s.id, 'status', s.status, 'credited', false, 'idempotent', true);
    end if;
    update public.gig_task_submissions
      set status = 'Rejected', reason = nullif(btrim(coalesce(p_reason, '')), ''), review_note = nullif(btrim(coalesce(p_note, '')), ''),
          reviewed_at = now(), reviewed_by = p_actor, updated_at = now()
      where id = s.id;
  end if;

  insert into public.audit_events(actor_id, action, resource_id, details)
    values (p_actor, case when p_decision = 'Approved' then 'approved_client_task' else 'rejected_client_task' end, s.id::text,
      jsonb_build_object('workerId', s.worker_id, 'gigId', s.gig_id, 'applicationId', s.application_id, 'previousStatus', s.status,
        'amountINR', rate, 'workItemId', credit, 'reason', p_reason));
  return jsonb_build_object('id', s.id, 'status', p_decision, 'credited', p_decision = 'Approved', 'amountINR', rate, 'workItemId', credit);
end; $$;

revoke all on function public.gig_task_rate(text) from public, anon, authenticated;
revoke all on function public.submit_gig_task(uuid, uuid, text, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.review_gig_task(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.gig_task_rate(text) to service_role;
grant execute on function public.submit_gig_task(uuid, uuid, text, text, text, text, integer) to service_role;
grant execute on function public.review_gig_task(uuid, uuid, text, text, text) to service_role;

-- Admin consoles hear about new and reviewed submissions live (no row contents are sent).
drop trigger if exists admin_live_update on public.gig_task_submissions;
create trigger admin_live_update after insert or update or delete on public.gig_task_submissions
  for each statement execute function public.notify_admin_live();
