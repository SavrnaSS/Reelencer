-- Brand Studio in the live admin console. Applications, campaigns, payments and brand accounts send the same
-- content-free "changed" signal as other admin records, so the Brand Studio queue and its counts update as soon as a
-- brand applies, submits a campaign or pays, without a reload.

do $$
declare t text;
begin
  foreach t in array array['brand_applications','brand_campaigns','campaign_payments','brand_accounts'] loop
    execute format('drop trigger if exists admin_live_update on public.%I', t);
    execute format('create trigger admin_live_update after insert or update or delete on public.%I for each statement execute function public.notify_admin_live()', t);
  end loop;
end $$;
