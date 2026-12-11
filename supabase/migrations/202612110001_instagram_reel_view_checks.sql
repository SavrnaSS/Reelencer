-- Keep an attempt separate from the last verified count so unreadable reels yield their turn.
alter table public.social_account_posts
  add column if not exists instagram_views_checked_at timestamptz;

-- Rotate discovery past undated or unreadable links that never become saved reels.
alter table public.linked_social_accounts
  add column if not exists instagram_reel_discovery_checks text[] not null default '{}';

notify pgrst, 'reload schema';
