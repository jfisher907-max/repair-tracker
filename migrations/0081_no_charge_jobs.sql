-- 0081: no-charge jobs.
--
-- The owner, 2026-12-21: "I also need a way to record jobs I'm doing for free
-- for customers and I'll need to eat the cost for parts. I don't do it often
-- but it does happen sometimes." He chose a No-charge switch on the job, with
-- a reason.
--
-- What it does:
--   jobs.no_charge_reason   courtesy | warranty | other; null = an ordinary job.
--   jobs.no_charge_note     his own note on why. Owner-only: no public
--                           function returns it.
--   job_totals              labor and parts keep their normal prices; the new
--                           LAST column waived_cents = labor + parts charged on
--                           a no-charge job (never below 0), and
--                           total_charged_cents = labor + parts - waived = 0.
--                           profit_cents follows: minus the parts cost. Every
--                           other job reads exactly as before (guarded below).
--   refresh_job_payment_cache  a no-charge job is settled (payment_status
--                           'paid'), so it is never owed and never "to
--                           invoice"; its $0 invoice settles when it is sent.
--                           lib/payments syncJobPayment mirrors it.
--   invoices.no_charge_cents / no_charge_reason  frozen from the job like the
--                           rest of the snapshot (lib/billing): the work at its
--                           normal price, then "No charge (courtesy)" taking it
--                           to $0, no sales tax. Frozen once issued.
--   get_public_invoice      two new keys the customer's invoice prints: the
--                           amount taken off and the reason word. Nothing else.
--
-- WHY THE VIEW AND NOT A NEGATIVE PART LINE: a stored "-$X" line goes stale the
-- moment a part or an hour is added after the switch is on; the view cannot.
--
-- NOTHING EXISTING CHANGES. No job has a reason, so every job_totals row,
-- and every public invoice reads as before; the guard in section 8 compares
-- them all and rolls the whole file back if one differs.
--
-- SECURITY: no new table, so no new policy: the columns sit under owner_all
-- (is_owner()). anon holds nothing on jobs or invoices (0054); the column
-- revokes restate it and the guard asserts it. job_totals stays
-- security_invoker with no anon grant (0050), restated and asserted. The
-- public invoice gains a number and a reason word the customer's own invoice
-- prints - no notes, no costs, no profit. jobs.no_charge_note is returned by
-- no SECURITY DEFINER function.
--
-- LIVE BODIES this replaces (read 2026-12-21): get_public_invoice and
-- invoices_paper_frozen hash-match 0078 exactly; refresh_job_payment_cache is
-- 0020's body less one comment line.
--
-- DEPLOY ORDER: apply this BEFORE the app code. The live app runs fine on the
-- new schema (it never names the new columns, and no job has a reason). The
-- new app on the old schema cannot create an invoice (it writes the columns).

-- 1. the job's switch -----------------------------------------------------------
alter table public.jobs
  add column if not exists no_charge_reason text,
  add column if not exists no_charge_note text;
alter table public.jobs drop constraint if exists jobs_no_charge_reason_check;
alter table public.jobs add constraint jobs_no_charge_reason_check
  check (no_charge_reason is null or no_charge_reason in ('courtesy', 'warranty', 'other'));
-- A note only explains a no-charge job, and is never an empty string.
alter table public.jobs drop constraint if exists jobs_no_charge_note_check;
alter table public.jobs add constraint jobs_no_charge_note_check
  check (no_charge_note is null or (no_charge_reason is not null and btrim(no_charge_note) <> ''));
comment on column public.jobs.no_charge_reason is
  'No-charge job (0081): courtesy | warranty | other. Set = the customer owes nothing; labor and parts keep their prices in job_totals, waived_cents forgives them, and the shop eats the parts cost. Null = an ordinary job.';
comment on column public.jobs.no_charge_note is
  'The owner''s own note on why the job is free (0081). Never printed; no public function returns it.';
revoke all (no_charge_reason, no_charge_note) on public.jobs from public, anon;

-- 2. the invoice's frozen copy --------------------------------------------------
alter table public.invoices
  add column if not exists no_charge_cents integer not null default 0,
  add column if not exists no_charge_reason text;
alter table public.invoices drop constraint if exists invoices_no_charge_check;
alter table public.invoices add constraint invoices_no_charge_check
  check (
    no_charge_cents >= 0
    and (no_charge_reason is null or no_charge_reason in ('courtesy', 'warranty', 'other'))
    -- An amount only with a reason, and a no-charge invoice bills nothing.
    and (no_charge_reason is not null or no_charge_cents = 0)
    and (no_charge_reason is null or (total_cents = 0 and tax_cents = 0))
  );
comment on column public.invoices.no_charge_cents is
  'No-charge invoice (0081): labor + parts at their normal price, taken off to reach $0. Printed as "No charge (reason)". 0 on every other invoice. Frozen once issued (invoices_paper_frozen).';
comment on column public.invoices.no_charge_reason is
  'No-charge invoice (0081): courtesy | warranty | other, frozen from the job; the word the customer''s invoice prints. Null on every other invoice.';
revoke all (no_charge_cents, no_charge_reason) on public.invoices from public, anon;

-- 3. what exists today, for the guard -------------------------------------------
create temp table _0081_totals_before as select * from public.job_totals;
create temp table _0081_invoice_before as
  select i.public_token as token, public.get_public_invoice(i.public_token) as doc from public.invoices i;

-- 4. job_totals -----------------------------------------------------------------
-- The 0041 body, columns in the same order (CREATE OR REPLACE VIEW may only
-- append), with total and profit net of waived_cents, and waived_cents LAST.
create or replace view public.job_totals with (security_invoker = true) as
  select
    j.id as job_id,
    round(j.labor_hours * j.labor_rate_cents::numeric)::integer as labor_charge_cents,
    (coalesce(sum(pl.line_total_cents), 0::bigint)
      + coalesce((select sum(r.tax_cents) from public.receipts r where r.job_id = j.id), 0::bigint)
    )::integer as parts_cost_cents,
    coalesce(
      j.parts_charged_override_cents::bigint,
      coalesce(sum(pl.line_charge_total_cents), 0::bigint)
    )::integer as parts_charged_cents,
    (round(j.labor_hours * j.labor_rate_cents::numeric)
      + coalesce(
          j.parts_charged_override_cents::bigint,
          coalesce(sum(pl.line_charge_total_cents), 0::bigint)
        )::numeric
      - case when j.no_charge_reason is null then 0::numeric else greatest(0::numeric,
          round(j.labor_hours * j.labor_rate_cents::numeric)
          + coalesce(j.parts_charged_override_cents::bigint, coalesce(sum(pl.line_charge_total_cents), 0::bigint))::numeric)
        end
    )::integer as total_charged_cents,
    (round(j.labor_hours * j.labor_rate_cents::numeric)
      + coalesce(
          j.parts_charged_override_cents::bigint,
          coalesce(sum(pl.line_charge_total_cents), 0::bigint)
        )::numeric
      - case when j.no_charge_reason is null then 0::numeric else greatest(0::numeric,
          round(j.labor_hours * j.labor_rate_cents::numeric)
          + coalesce(j.parts_charged_override_cents::bigint, coalesce(sum(pl.line_charge_total_cents), 0::bigint))::numeric)
        end
      - coalesce(sum(pl.line_total_cents), 0::bigint)::numeric
      - coalesce((select sum(r.tax_cents) from public.receipts r where r.job_id = j.id), 0::numeric)
      - coalesce(
          (select i.included_tax_cents
             from public.invoices i
            where i.job_id = j.id and i.status <> 'void'
            order by i.total_cents desc, i.created_at desc
            limit 1),
          0
        )::numeric
    )::integer as profit_cents,
    coalesce(
      (select i.included_tax_cents
         from public.invoices i
        where i.job_id = j.id and i.status <> 'void'
        order by i.total_cents desc, i.created_at desc
        limit 1),
      0
    )::integer as included_tax_cents,
    -- LAST on purpose (append-only, see 0041).
    (case when j.no_charge_reason is null then 0::numeric else greatest(0::numeric,
       round(j.labor_hours * j.labor_rate_cents::numeric)
       + coalesce(j.parts_charged_override_cents::bigint, coalesce(sum(pl.line_charge_total_cents), 0::bigint))::numeric)
     end)::integer as waived_cents
  from public.jobs j
  left join public.part_lines pl on pl.job_id = j.id
  group by j.id;

comment on view public.job_totals is
  'Per-job money. total_charged_cents = labor + parts charged − waived_cents, BEFORE any sales tax line: the customer''s bill is the governing invoice''s total_cents (largest live invoice, ties to newest), which adds the tax line. waived_cents (0081) = a no-charge job''s labor + parts charged, never below 0; 0 on every other job. profit_cents = total_charged − parts cost (counter tax included) − the sales tax the shop owes on a governing invoice that went out with no tax line (included_tax_cents, 0041/0045). lib/calc.ts computeTotals mirrors it.';
revoke all on public.job_totals from anon;

-- 5. the settled rule -----------------------------------------------------------
create or replace function public.refresh_job_payment_cache(p_job_id uuid) returns void
language plpgsql security invoker
set search_path = public
as $$
declare
  v_paid      integer;
  v_target    integer;
  v_status    text;
  v_inv       record;
  v_last      date;
  v_no_charge boolean;
begin
  select coalesce(sum(amount_cents), 0), max(date) into v_paid, v_last
    from payments where job_id = p_job_id;

  select greatest(
           coalesce((select total_charged_cents from job_totals where job_id = p_job_id), 0),
           coalesce((select max(total_cents) from invoices
                      where job_id = p_job_id and status <> 'void'), 0))
    into v_target;

  -- A no-charge job (0081) is settled at $0 whatever the ledger says.
  select coalesce((select no_charge_reason is not null from jobs where id = p_job_id), false)
    into v_no_charge;

  v_status := case
                when v_no_charge then 'paid'
                when v_paid <= 0 then 'unpaid'
                when v_target > 0 and v_paid >= v_target then 'paid'
                else 'partial'
              end;

  update jobs
     set payment_status    = v_status,
         amount_paid_cents = nullif(v_paid, 0)
   where id = p_job_id;

  for v_inv in
    select id, total_cents, status, sent_at from invoices
     where job_id = p_job_id and status <> 'void'
  loop
    if (v_inv.total_cents > 0 and v_paid >= v_inv.total_cents)
       or (v_no_charge and v_inv.total_cents = 0 and v_inv.sent_at is not null) then
      if v_inv.status <> 'paid' then
        update invoices
           set status = 'paid',
               paid_at = case
                           when v_no_charge and v_inv.total_cents = 0 then v_inv.sent_at
                           else coalesce((v_last::timestamp at time zone 'UTC'), now())
                         end
         where id = v_inv.id;
      end if;
    elsif v_inv.status = 'paid' then
      update invoices
         set status  = case when v_inv.sent_at is null then 'draft' else 'sent' end,
             paid_at = null
       where id = v_inv.id;
    end if;
  end loop;
end;
$$;
revoke all on function public.refresh_job_payment_cache(uuid) from public, anon;
grant execute on function public.refresh_job_payment_cache(uuid) to authenticated, service_role;

-- 6. an issued invoice's no-charge amount is frozen with the rest of its paper --
create or replace function public.invoices_paper_frozen() returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.status in ('sent', 'paid', 'void')
     and (new.service_line is distinct from old.service_line
          or new.aircraft is distinct from old.aircraft
          or new.aog is distinct from old.aog
          or new.after_hours is distinct from old.after_hours
          or new.odometer_miles is distinct from old.odometer_miles
          or new.no_charge_cents is distinct from old.no_charge_cents
          or new.no_charge_reason is distinct from old.no_charge_reason) then
    raise exception 'invoice_paper_frozen'
      using detail = 'This invoice was issued. Void it and issue a new one.';
  end if;
  return new;
end;
$$;
drop trigger if exists invoices_paper_frozen on public.invoices;
create trigger invoices_paper_frozen
  before update of service_line, aircraft, aog, after_hours, odometer_miles, no_charge_cents, no_charge_reason
  on public.invoices
  for each row execute function public.invoices_paper_frozen();
revoke all on function public.invoices_paper_frozen() from public, anon;
grant execute on function public.invoices_paper_frozen() to authenticated, service_role;

-- 7. the customer's invoice: two keys after odometer_miles ----------------------
create or replace function public.get_public_invoice(token uuid)
returns jsonb
language sql
stable security definer
set search_path = public
as $$
  select jsonb_build_object(
    'invoice_number', i.invoice_number,
    'status', i.status,
    'issue_date', i.issue_date,
    'due_date', i.due_date,
    'customer_name', i.customer_name,
    'vehicle_label', i.vehicle_label,
    'job_title', i.job_title,
    'work_performed', i.work_performed,
    'lines', i.lines,
    'labor_hours', i.labor_hours,
    'labor_rate_cents', i.labor_rate_cents,
    'labor_cents', i.labor_cents,
    'parts_cents', i.parts_cents,
    'tax_rate_bp', i.tax_rate_bp,
    'tax_cents', i.tax_cents,
    'total_cents', i.total_cents,
    'amount_paid_cents', invoice_paid_cents(i.id),
    'memo', i.memo,
    'paid_at', (i.paid_at at time zone 'UTC')::date,
    'authorizations', coalesce((
      select jsonb_agg(
               (a - 'phone_called')
               || jsonb_build_object('phone_called',
                    case when coalesce(a->>'phone_called', '') = '' then null
                         else '•••' || right(regexp_replace(a->>'phone_called', '[^0-9]', '', 'g'), 4)
                    end)
               order by t.ord)
        from jsonb_array_elements(coalesce(i.authorizations, '[]'::jsonb)) with ordinality as t(a, ord)
    ), '[]'::jsonb),
    'service_line', i.service_line,
    'aircraft', case when i.aircraft is null then null else jsonb_build_object(
        'registration',   i.aircraft->>'registration',
        'serial_number',  i.aircraft->>'serial_number',
        'airframe_hours', i.aircraft->'airframe_hours') end,
    'aog', i.aog,
    'after_hours', i.after_hours,
    'odometer_miles', i.odometer_miles,
    'no_charge_cents', i.no_charge_cents,
    'no_charge_reason', i.no_charge_reason,
    'business', (
      select jsonb_build_object(
        'name', s.business_name, 'phone', s.business_phone,
        'address', s.business_address, 'email', s.business_email,
        'payment_instructions', s.invoice_payment_instructions
      ) from public.settings s limit 1
    )
  )
  from public.invoices i
  where i.public_token = token and i.status <> 'void'
$$;
revoke all on function public.get_public_invoice(uuid) from public;
grant execute on function public.get_public_invoice(uuid) to anon, authenticated, service_role;

-- 8. guard: nothing existing changed, or roll everything back -------------------
do $$
declare
  n int;
begin
  -- No job is no-charge yet, and every existing job_totals row is identical
  -- in every old column; waived_cents reads 0 on all of them.
  select count(*) into n from public.jobs where no_charge_reason is not null or no_charge_note is not null;
  if n <> 0 then raise exception '0081: % job(s) already carry a no-charge field - rolling back', n; end if;
  select count(*) into n
    from _0081_totals_before b
    full join public.job_totals t on t.job_id = b.job_id
   where t.job_id is null or b.job_id is null
      or t.labor_charge_cents is distinct from b.labor_charge_cents
      or t.parts_cost_cents is distinct from b.parts_cost_cents
      or t.parts_charged_cents is distinct from b.parts_charged_cents
      or t.total_charged_cents is distinct from b.total_charged_cents
      or t.profit_cents is distinct from b.profit_cents
      or t.included_tax_cents is distinct from b.included_tax_cents
      or t.waived_cents is distinct from 0;
  if n <> 0 then raise exception '0081: job_totals changed for % job(s) - rolling back', n; end if;

  -- Every existing public invoice reads the same; the new keys read 0 / null.
  select count(*) into n from _0081_invoice_before b
   where (public.get_public_invoice(b.token) - 'no_charge_cents' - 'no_charge_reason')
         is distinct from (b.doc - 'no_charge_cents' - 'no_charge_reason');
  if n <> 0 then raise exception '0081: get_public_invoice output changed for % invoice(s) - rolling back', n; end if;
  select count(*) into n from _0081_invoice_before b
   where b.doc is not null
     and ((public.get_public_invoice(b.token)->'no_charge_cents') is distinct from '0'::jsonb
          or (public.get_public_invoice(b.token)->'no_charge_reason') is distinct from 'null'::jsonb);
  if n <> 0 then raise exception '0081: % public invoice(s) do not read no charge 0 / null - rolling back', n; end if;

  -- Logged-out visitors hold nothing new. A REVOKE can be a silent no-op, so
  -- assert the end state.
  if has_column_privilege('anon', 'public.jobs', 'no_charge_reason', 'SELECT, INSERT, UPDATE, REFERENCES')
     or has_column_privilege('anon', 'public.jobs', 'no_charge_note', 'SELECT, INSERT, UPDATE, REFERENCES')
     or has_column_privilege('anon', 'public.invoices', 'no_charge_cents', 'SELECT, INSERT, UPDATE, REFERENCES')
     or has_column_privilege('anon', 'public.invoices', 'no_charge_reason', 'SELECT, INSERT, UPDATE, REFERENCES') then
    raise exception '0081: anon holds a privilege on a no-charge column - rolling back';
  end if;
  if has_table_privilege('anon', 'public.job_totals', 'SELECT') then
    raise exception '0081: anon can read job_totals - rolling back';
  end if;
  if not coalesce((select 'security_invoker=true' = any(reloptions) from pg_class
                    where oid = 'public.job_totals'::regclass), false) then
    raise exception '0081: job_totals lost security_invoker - rolling back';
  end if;
  if (select pg_get_triggerdef(t.oid) from pg_trigger t
       where t.tgname = 'invoices_paper_frozen' and t.tgrelid = 'public.invoices'::regclass)
     not like '%BEFORE UPDATE OF service_line, aircraft, aog, after_hours, odometer_miles, no_charge_cents, no_charge_reason ON public.invoices%' then
    raise exception '0081: invoices_paper_frozen does not list the no-charge columns - rolling back';
  end if;
end;
$$;
drop table _0081_totals_before;
drop table _0081_invoice_before;

-- Verify after applying (read-only):
--   select count(*) from jobs where no_charge_reason is not null;          -- 0 until he uses it
--   select count(*) from job_totals where waived_cents <> 0;               -- 0 until he uses it
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conname in ('jobs_no_charge_reason_check', 'jobs_no_charge_note_check', 'invoices_no_charge_check');
--   select pg_get_triggerdef(oid) from pg_trigger where tgname = 'invoices_paper_frozen';
--   select reloptions from pg_class where oid = 'public.job_totals'::regclass;   -- {security_invoker=true}
