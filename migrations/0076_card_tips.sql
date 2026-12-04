-- 0076: a tip added at card checkout is recorded as a tip, never as a payment.
--
-- Owner, 2026-11-14: "When we get the pay by card set up, we need to have a
-- way to allow customers to leave tips."
--
-- The customer's invoice page now offers an optional tip above "Pay by card".
-- Stripe charges the invoice balance and the tip together, as two lines of one
-- charge. Before this migration the recorder had one place to put that money:
-- record_card_payment posts the whole settled amount as a payment on the
-- invoice. A tip sent down that path lands on the job as money "collected over
-- the bill", which is exactly what 0048 was written to clean up: a tip is the
-- owner's income on its own date, never a payment toward the job, never part
-- of the sale, never in the sales-tax base.
--
-- So the split is made in ONE place, the function that writes the money:
--
--   record_card_payment(p_token, p_external_ref, p_amount_cents, p_fee_cents,
--                       p_tip_cents default 0)
--
--   p_amount_cents is now the part that pays the invoice (the charge less the
--   tip; the server takes the tip off before it calls, lib/card-tip.ts).
--   p_tip_cents, when above zero, becomes one row in public.tips on the same
--   job: method 'card', the shop's date, and the charge's reference.
--
-- Idempotent the same way the payment and the fee already are. Stripe reports
-- a payment more than once (the webhook, its retries, and the customer's own
-- return from checkout), so the tip carries the charge's reference in a new
-- column, tips.external_ref, unique where set, and is inserted with ON
-- CONFLICT DO NOTHING. The same charge can never tip twice.
--
-- A tip the owner records by hand has no reference (null), as before.
--
-- Unchanged, on purpose:
--   - a payment with no tip: the call the app has always made (four named
--     arguments) resolves to this function and does what it did, statement for
--     statement;
--   - the Stripe fee: booked once, on the whole charge, as before. The fee on
--     a tipped charge is larger, and it is still one expense;
--   - record_deposit_payment: a deposit takes no tip;
--   - who may call it: service_role only. The invoice token is shared with the
--     customer, so anon or authenticated EXECUTE would let anyone holding a
--     link mark their own invoice paid. A function with a new signature is a
--     NEW function, and Postgres grants EXECUTE on a new function to PUBLIC,
--     so the revokes below are not optional, and the end state is asserted.
--
-- Order of going live: this migration first, the app code after. Old code
-- calling with four arguments works against the new function; new code
-- calling with p_tip_cents needs it to exist.
--
-- Safe to run twice.

begin;

-- 1. The charge's reference on a tip ---------------------------------------

alter table public.tips add column if not exists external_ref text;

comment on column public.tips.external_ref is
  'The card charge this tip came in on (Stripe PaymentIntent id), the same reference as the payment row it was split from. Null for a tip recorded by hand. Unique where set, so one charge tips once. 0076.';

create unique index if not exists tips_external_ref_key
  on public.tips (external_ref) where external_ref is not null;

-- 2. The recorder ----------------------------------------------------------

drop function if exists public.record_card_payment(uuid, text, integer, integer);

create or replace function public.record_card_payment(
  p_token uuid,
  p_external_ref text,
  p_amount_cents integer,
  p_fee_cents integer default null,
  p_tip_cents integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_inv record;
  v_tip integer := coalesce(p_tip_cents, 0);
begin
  if p_amount_cents is null or p_amount_cents <= 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid amount');
  end if;
  if v_tip < 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid tip');
  end if;
  if p_external_ref is null or length(trim(p_external_ref)) = 0 then
    return jsonb_build_object('ok', false, 'error', 'missing reference');
  end if;

  select i.id, i.job_id, i.invoice_number, i.status
    into v_inv
    from invoices i
   where i.public_token = p_token
     for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'unknown invoice');
  end if;

  perform book_stripe_fee(p_external_ref, p_fee_cents,
    'Card processing fee — ' || coalesce(v_inv.invoice_number, 'invoice'));

  -- 0076: the tip, once per charge, on its own row. Before the duplicate
  -- check, like the fee: a replay finds it already there and adds nothing.
  if v_tip > 0 then
    insert into tips (job_id, date, method, amount_cents, note, external_ref)
    values (v_inv.job_id, shop_today(), 'card', v_tip, 'Added at card checkout', p_external_ref)
    on conflict (external_ref) where external_ref is not null do nothing;
  end if;

  if exists (select 1 from payments where external_ref = p_external_ref) then
    return jsonb_build_object('ok', true, 'duplicate', true, 'job_id', v_inv.job_id);
  end if;

  insert into payments (job_id, invoice_id, date, method, amount_cents, note, external_ref)
  values (v_inv.job_id,
          case when v_inv.status = 'void' then null else v_inv.id end,
          shop_today(), 'card', p_amount_cents,
          case when v_inv.status = 'void'
               then 'Paid online by card (against voided ' || v_inv.invoice_number || ')'
               else 'Paid online by card' end,
          p_external_ref);

  perform refresh_job_payment_cache(v_inv.job_id);

  return jsonb_build_object('ok', true, 'duplicate', false, 'job_id', v_inv.job_id);
end;
$$;

comment on function public.record_card_payment(uuid, text, integer, integer, integer) is
  'Records a settled card charge on an invoice: the fee as an expense, the tip (if any) as a tip, the rest as a payment. Idempotent on the charge reference. service_role only. 0001, 0017, 0022, 0076.';

-- 3. Who may call it -------------------------------------------------------

revoke all on function public.record_card_payment(uuid, text, integer, integer, integer) from public;
revoke all on function public.record_card_payment(uuid, text, integer, integer, integer) from anon;
revoke all on function public.record_card_payment(uuid, text, integer, integer, integer) from authenticated;
grant execute on function public.record_card_payment(uuid, text, integer, integer, integer) to service_role;

-- 4. The end state, asserted: a revoke that did nothing must not pass quietly.

do $$
begin
  if to_regprocedure('public.record_card_payment(uuid, text, integer, integer)') is not null then
    raise exception '0076 refused: the four-argument record_card_payment is still there. Nothing was changed.';
  end if;
  if has_function_privilege('anon', 'public.record_card_payment(uuid, text, integer, integer, integer)', 'execute')
     or has_function_privilege('authenticated', 'public.record_card_payment(uuid, text, integer, integer, integer)', 'execute') then
    raise exception '0076 refused: anon or authenticated can execute record_card_payment. Nothing was changed.';
  end if;
  if exists (
    select 1
      from pg_proc p, aclexplode(p.proacl) a
     where p.oid = 'public.record_card_payment(uuid, text, integer, integer, integer)'::regprocedure
       and a.grantee = 0
  ) then
    raise exception '0076 refused: PUBLIC can execute record_card_payment. Nothing was changed.';
  end if;
  if not has_function_privilege('service_role', 'public.record_card_payment(uuid, text, integer, integer, integer)', 'execute') then
    raise exception '0076 refused: service_role cannot execute record_card_payment. Nothing was changed.';
  end if;
end
$$;

commit;

-- To check afterwards:
--   select pg_get_function_identity_arguments(oid), proacl
--     from pg_proc where proname = 'record_card_payment';
--     -- one row, five arguments, {postgres=X/postgres,service_role=X/postgres}
--   select indexdef from pg_indexes where indexname = 'tips_external_ref_key';
--
-- To undo (only before any card tip exists):
--   begin;
--   drop function public.record_card_payment(uuid, text, integer, integer, integer);
--   -- then re-run the function statement and its four grant lines from 0022,
--   -- with shop_today() in place of current_date (0063)
--   drop index public.tips_external_ref_key;
--   alter table public.tips drop column external_ref;
--   commit;
