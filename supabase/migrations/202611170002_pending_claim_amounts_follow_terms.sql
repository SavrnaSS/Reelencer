-- Pending view claims follow their reel's current pay terms.
--
-- Lowering a reel's CPM (202611110002) or switching it between base pay and plain CPM (202611170001) rewrites the
-- terms of every live interval, pending claims included, so approval credits the new amount. But the pending
-- interval's requested amount, and its claim's total, kept the old figure: the review screen's "Requested" and the
-- creator's pending wallet money (social_post_wallet_state sums pending amount_inr) disagreed with what approval
-- would credit. Now:
--   * a pending interval whose terms change is repriced at once (view_claim_item_amount, the same function approval
--     uses), and
--   * its claim's total is recomputed from its intervals. A claim's total must stay above ₹0
--     (view_payout_claims_amount_inr_check), so a claim with nothing payable left (a base-only claim on a reel
--     switched to CPM) keeps its last total; approval then refuses it with claim_no_eligible_views and the reviewer
--     sees ₹0 payable.

create or replace function public.view_claim_item_follow_terms() returns trigger
language plpgsql security definer set search_path='' as $$
declare claim_status text; claim_rate numeric; priced public.view_payout_claim_items;
begin
 if new.reviewed_amount_inr is not null then return new; end if;
 select status,rate_inr into claim_status,claim_rate from public.view_payout_claims where id=new.claim_id;
 if claim_status is distinct from 'Pending' then return new; end if;
 -- Requested amounts never carry review exclusions (those are applied when the claim is approved).
 priced:=new;
 priced.excluded_views:=0;
 new.amount_inr:=greatest(public.view_claim_item_amount(priced,claim_rate),0);
 return new;
end; $$;

drop trigger if exists view_claim_item_follow_terms on public.view_payout_claim_items;
create trigger view_claim_item_follow_terms before update of payout_mode,item_rate_inr,standard_rate_inr,cpm_after_views,base_inr,threshold_views,opens_plan,from_views,to_views
 on public.view_payout_claim_items for each row execute function public.view_claim_item_follow_terms();

-- Statement-level, so a reprice touching many intervals updates each claim once.
create or replace function public.view_claim_totals_follow_items() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update public.view_payout_claims c set amount_inr=t.total
  from (select i.claim_id,sum(i.amount_inr) as total from public.view_payout_claim_items i
         where i.claim_id in (select distinct claim_id from changed) group by i.claim_id) t
  where c.id=t.claim_id and c.status='Pending' and t.total>0 and c.amount_inr<>t.total;
 return null;
end; $$;

drop trigger if exists view_claim_totals_follow_items on public.view_payout_claim_items;
create trigger view_claim_totals_follow_items after update on public.view_payout_claim_items
 referencing new table as changed for each statement execute function public.view_claim_totals_follow_items();

revoke all on function public.view_claim_item_follow_terms(),public.view_claim_totals_follow_items() from public,anon,authenticated;

-- Bring any pending claim that drifted before this migration in line (no-op when none did).
update public.view_payout_claim_items i set amount_inr=greatest(public.view_claim_item_amount(i,c.rate_inr),0)
 from public.view_payout_claims c
 where c.id=i.claim_id and c.status='Pending' and i.reviewed_amount_inr is null and i.excluded_views=0
  and i.amount_inr<>greatest(public.view_claim_item_amount(i,c.rate_inr),0);

notify pgrst,'reload schema';
