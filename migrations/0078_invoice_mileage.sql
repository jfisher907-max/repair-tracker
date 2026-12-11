-- 0078: the odometer reading on car invoices.
--
-- The owner, 2026-12-11: "It doesn't look like mileage gets written onto the
-- invoices. Can you make that correction". A car job has carried its odometer
-- reading all along (jobs.odometer_miles), and the customer report prints it,
-- but the invoice never froze one, so the invoice had nothing to print. An
-- aircraft invoice already freezes its airframe hours (invoices.aircraft, 0055);
-- this gives car paper the same thing.
--
-- Adds: invoices.odometer_miles (integer; null = no reading), never negative and
-- never on aircraft paper (invoices_odometer_miles_check); frozen from the job
-- when the invoice is created and re-frozen on drafts only, the way the aircraft
-- block is; invoices_paper_frozen freezes it once issued; one key
-- (odometer_miles) on get_public_invoice, which the customer's invoice prints as
-- "Odometer".
--
-- EXISTING INVOICES ARE NOT FILLED IN. Measured 2026-12-11: 24 invoices, none a
-- draft - every one was issued, and an issued document never changes. They read
-- null and print exactly as they did.
--
-- SECURITY: no new table, so no new policy; the column sits under the existing
-- owner_all (is_owner()) policy. anon holds nothing on invoices (0054); the
-- column revoke restates it and the guard asserts it. The public RPC gains one
-- integer the customer's own invoice prints - the reading on their dash. No
-- notes, costs or profit. Function grants restated unchanged.
--
-- get_public_invoice: the live body read 2026-12-11 is the 0065 body (its md5
-- matched once 0065's one comment line inside the body is dropped). Only the
-- 'odometer_miles' key after 'after_hours' is new. No comments inside the body,
-- so the live copy can be hashed against this file as it stands.
--
-- DEPLOY ORDER: apply this BEFORE the app code. The live app runs fine on the
-- new schema (it never names the column). The new app on the old schema cannot
-- create an invoice (it writes the column), so it must not ship first.
--
-- Run as ONE batch (SQL editor): the guard in section 5 rolls the whole file
-- back if any existing public invoice reads differently.
--
-- RE-RUNNING: harmless until the first invoice carries a reading - the guard
-- strips the new key from BOTH sides. After that the guard's "no existing
-- invoice carries a reading" check rolls a re-run back BY DESIGN; run the
-- Verify queries at the end instead.

-- 1. the column ---------------------------------------------------------------
-- service_line is NOT NULL, so the CHECK below is never NULL on a filled row.
alter table public.invoices
  add column if not exists odometer_miles integer;
alter table public.invoices drop constraint if exists invoices_odometer_miles_check;
alter table public.invoices add constraint invoices_odometer_miles_check
  check (odometer_miles is null or (odometer_miles >= 0 and service_line <> 'aviation'));
comment on column public.invoices.odometer_miles is 'Frozen from the job at creation (re-frozen on drafts only): the odometer reading, printed on the invoice as "Odometer". Car paper only (invoices_odometer_miles_check); aircraft paper carries airframe hours in invoices.aircraft. Null = no reading. Frozen once issued (invoices_paper_frozen). 0078.';

-- House lines (0054/0064): logged-out visitors hold nothing on the new column.
revoke all (odometer_miles) on public.invoices from public, anon;

-- 2. an issued invoice's reading is frozen with the rest of its paper ---------
-- The 0065 body plus the one column; the trigger's column list gains it.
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
          or new.odometer_miles is distinct from old.odometer_miles) then
    raise exception 'invoice_paper_frozen'
      using detail = 'This invoice was issued. Void it and issue a new one.';
  end if;
  return new;
end;
$$;
drop trigger if exists invoices_paper_frozen on public.invoices;
create trigger invoices_paper_frozen
  before update of service_line, aircraft, aog, after_hours, odometer_miles on public.invoices
  for each row execute function public.invoices_paper_frozen();
revoke all on function public.invoices_paper_frozen() from public, anon;
grant execute on function public.invoices_paper_frozen() to authenticated, service_role;

-- 3. what the public invoice returns today, for every existing row ------------
-- Void invoices return null today and must still return null.
create temp table _0078_invoice_before as
  select i.public_token as token, public.get_public_invoice(i.public_token) as doc from public.invoices i;

-- 4. the public function ------------------------------------------------------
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

-- 5. guard: existing invoices did not change, or roll everything back ---------
-- Every existing key and value is byte-identical; the new key reads null on
-- every existing invoice that returns a document; no existing invoice carries
-- a reading; anon holds nothing on the new column; and the trigger is the one
-- above. Both sides drop the new key: on a first run "before" lacks it (a
-- no-op), on a re-run it has it.
do $$
declare
  n int;
begin
  select count(*) into n from _0078_invoice_before b
   where (public.get_public_invoice(b.token) - 'odometer_miles')
         is distinct from (b.doc - 'odometer_miles');
  if n <> 0 then
    raise exception '0078: get_public_invoice output changed for % existing invoice(s) - rolling back', n;
  end if;
  select count(*) into n from _0078_invoice_before b
   where b.doc is not null
     and (public.get_public_invoice(b.token)->'odometer_miles') is distinct from 'null'::jsonb;
  if n <> 0 then
    raise exception '0078: % existing public invoice(s) do not read odometer_miles null - rolling back', n;
  end if;
  select count(*) into n from public.invoices where odometer_miles is not null;
  if n <> 0 then
    raise exception '0078: % existing invoice(s) carry a reading - rolling back', n;
  end if;
  -- A REVOKE can be a silent no-op (grantor mismatch), so assert the end state.
  if has_column_privilege('anon', 'public.invoices', 'odometer_miles', 'SELECT, INSERT, UPDATE, REFERENCES') then
    raise exception '0078: anon holds a privilege on invoices.odometer_miles - rolling back';
  end if;
  if (select pg_get_triggerdef(t.oid) from pg_trigger t
       where t.tgname = 'invoices_paper_frozen' and t.tgrelid = 'public.invoices'::regclass)
     not like '%BEFORE UPDATE OF service_line, aircraft, aog, after_hours, odometer_miles ON public.invoices%' then
    raise exception '0078: invoices_paper_frozen does not list odometer_miles - rolling back';
  end if;
end;
$$;
drop table _0078_invoice_before;

-- Verify after applying (read-only):
--   select data_type, is_nullable, column_default from information_schema.columns
--    where table_schema = 'public' and table_name = 'invoices' and column_name = 'odometer_miles';
--     -- integer, YES, null
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'invoices_odometer_miles_check';
--     -- CHECK (((odometer_miles IS NULL) OR ((odometer_miles >= 0) AND (service_line <> 'aviation'::text))))
--   select pg_get_triggerdef(oid) from pg_trigger where tgname = 'invoices_paper_frozen';
--     -- ... BEFORE UPDATE OF service_line, aircraft, aog, after_hours, odometer_miles ON public.invoices ...
--   select proname, proacl from pg_proc where proname in ('get_public_invoice', 'invoices_paper_frozen');
--     -- get_public_invoice: anon, authenticated, service_role (+ postgres).
--     -- invoices_paper_frozen: authenticated, service_role (+ postgres); no anon, no PUBLIC (=X/).
--   select count(*) from invoices where odometer_miles is not null;   -- 0
--   select count(*) from invoices;                                    -- 24
--
-- PROOF (by hand; ends with RAISE so nothing survives). Explicit job and
-- invoice numbers, so no sequence moves.
-- Expected: ERROR: PROOF OK - rolled back. Any "FAIL:" names the rule that broke.
--   do $proof$
--   declare c uuid; car uuid; air uuid; j uuid; ja uuid; inv uuid; d jsonb;
--   begin
--     insert into customers (name) values ('ZZ PROOF 0078') returning id into c;
--     insert into vehicles (customer_id, make, model) values (c, 'Make', 'Car') returning id into car;
--     insert into vehicles (customer_id, service_line, registration, make, model)
--       values (c, 'aviation', 'ZZTEST', 'Make', 'Model') returning id into air;
--     insert into jobs (job_number, vehicle_id, title, odometer_miles)
--       values ('ZZ0078', car, 'proof', 56870) returning id into j;
--     insert into jobs (job_number, vehicle_id, title) values ('ZZ0078A', air, 'proof') returning id into ja;
--     -- a car invoice takes the reading, and the customer's copy returns it
--     insert into invoices (invoice_number, job_id, customer_id, customer_name, odometer_miles)
--       values ('ZZ-0078', j, c, 'ZZ PROOF 0078', 56870) returning id into inv;
--     d := get_public_invoice((select public_token from invoices where id = inv));
--     if d->'odometer_miles' is distinct from '56870'::jsonb then raise exception 'FAIL: public reading %', d->'odometer_miles'; end if;
--     -- a draft can be corrected
--     update invoices set odometer_miles = 56871 where id = inv;
--     -- an issued one cannot
--     update invoices set status = 'sent' where id = inv;
--     begin
--       update invoices set odometer_miles = 1 where id = inv;
--       raise exception 'FAIL: issued invoice took a new reading';
--     exception when raise_exception then
--       if sqlerrm <> 'invoice_paper_frozen' then raise; end if;
--     end;
--     -- never negative, never on aircraft paper
--     begin
--       insert into invoices (invoice_number, job_id, customer_id, customer_name, odometer_miles)
--         values ('ZZ-0078B', j, c, 'ZZ PROOF 0078', -1);
--       raise exception 'FAIL: negative reading saved';
--     exception when check_violation then null; end;
--     begin
--       insert into invoices (invoice_number, job_id, customer_id, customer_name, service_line, odometer_miles)
--         values ('ZZ-0078C', ja, c, 'ZZ PROOF 0078', 'aviation', 100);
--       raise exception 'FAIL: aircraft invoice took a reading';
--     exception when check_violation then null; end;
--     raise exception 'PROOF OK - rolled back';
--   end $proof$;
