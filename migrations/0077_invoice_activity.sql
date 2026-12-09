-- 0077: what a customer has done with an invoice link: opened it, opened the
-- card payment page from it. (A payment that went through is already in
-- public.payments; nothing new is needed for that.)
--
-- Owner, 2026-12-09: "I just want a way to see if the invoice has been
-- opened, payment attempt has been made or if a payment has gone through."
--
-- Estimates have had this since 0014 (quotes.viewed_at, first open only).
-- Invoices had nothing: the only way to tell was the API logs, kept a day.
--
-- One row per event, never edited, in its own table rather than on the
-- invoice: a sent invoice is a frozen snapshot, and a customer opening it
-- must not touch it. Rows go when the invoice goes (only an invoice that was
-- never sent can be deleted).
--
--   opened       the customer's link loaded, written by log_invoice_opened
--                from the /i page (logged-out visitors, so anon EXECUTE).
--   pay_started  the customer tapped Pay and Stripe's payment page was
--                handed back, written by the server route that opened it
--                (log_invoice_pay_started, service_role only).
--
-- Each row keeps the visitor's browser description (user agent, cut to 300
-- characters), so the owner can see "opened on an iPhone" and tell a mail
-- program's link check (often a desktop Linux browser, a minute after the
-- email went) from the customer.
--
-- Not written:
--   - the owner's own visits: log_invoice_opened returns at once for a
--     signed-in owner, so checking the customer's link from the shop's phone
--     or PC does not read as the customer;
--   - a void invoice (its link no longer opens);
--   - the same browser again within 10 minutes (a reload, or the trip back
--     from Stripe's page, is one visit). At most 100 opens per invoice per
--     day: a link opened over and over on purpose cannot fill the table.
--
-- Nothing here is ever returned on a customer link: the table is readable by
-- the owner only, and both functions return nothing.

create table if not exists public.invoice_activity (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  kind text not null check (kind in ('opened', 'pay_started')),
  user_agent text check (user_agent is null or length(user_agent) <= 300),
  at timestamptz not null default now()
);

create index if not exists invoice_activity_invoice_at_idx
  on public.invoice_activity (invoice_id, at);

alter table public.invoice_activity enable row level security;

-- The owner reads. Nobody writes through the API: no insert, update or
-- delete policy, so only the two functions below (and service_role) add rows.
drop policy if exists owner_read on public.invoice_activity;
create policy owner_read on public.invoice_activity
  for select to authenticated
  using (public.is_owner());

revoke all on table public.invoice_activity from anon;

comment on table public.invoice_activity is
  'What the customer did with an invoice link: opened it, or opened the card payment page from it. One row per event, never edited. Owner-readable only; written by log_invoice_opened and log_invoice_pay_started.';

-- ---------------------------------------------------------------------------
-- The customer's link was opened. Fire-and-forget from the /i page.
-- ---------------------------------------------------------------------------

create or replace function public.log_invoice_opened(token uuid)
returns void
language plpgsql
volatile security definer
set search_path to 'public'
as $$
declare
  v_invoice uuid;
  v_ua text;
begin
  -- The owner checking the customer's link is not the customer.
  if is_owner() then
    return;
  end if;

  select id into v_invoice
    from invoices
   where public_token = token and status <> 'void';
  if v_invoice is null then
    return;
  end if;

  -- The visitor's browser, as PostgREST passes it on. A missing or unreadable
  -- header records no browser; it never stops the row.
  begin
    v_ua := left(nullif(current_setting('request.headers', true), '')::json ->> 'user-agent', 300);
  exception when others then
    v_ua := null;
  end;
  v_ua := nullif(btrim(v_ua), '');

  -- One visit, not one row per reload.
  if exists (
    select 1 from invoice_activity
     where invoice_id = v_invoice and kind = 'opened'
       and user_agent is not distinct from v_ua
       and at > now() - interval '10 minutes'
  ) then
    return;
  end if;

  -- A ceiling, against a link opened over and over on purpose.
  if (select count(*) from invoice_activity
       where invoice_id = v_invoice and kind = 'opened'
         and at > now() - interval '1 day') >= 100 then
    return;
  end if;

  insert into invoice_activity (invoice_id, kind, user_agent)
  values (v_invoice, 'opened', v_ua);
end;
$$;

revoke all on function public.log_invoice_opened(uuid) from public, anon;
grant execute on function public.log_invoice_opened(uuid) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Stripe's payment page was handed to the customer. Called by
-- /api/pay/session (server, service key) once Stripe has answered.
-- ---------------------------------------------------------------------------

create or replace function public.log_invoice_pay_started(p_token uuid, p_user_agent text)
returns void
language plpgsql
volatile security definer
set search_path to 'public'
as $$
declare
  v_invoice uuid;
  v_ua text := nullif(btrim(left(p_user_agent, 300)), '');
begin
  select id into v_invoice
    from invoices
   where public_token = p_token and status <> 'void';
  if v_invoice is null then
    return;
  end if;

  -- A double tap, or the same checkout handed back again, is one attempt.
  if exists (
    select 1 from invoice_activity
     where invoice_id = v_invoice and kind = 'pay_started'
       and user_agent is not distinct from v_ua
       and at > now() - interval '1 minute'
  ) then
    return;
  end if;

  insert into invoice_activity (invoice_id, kind, user_agent)
  values (v_invoice, 'pay_started', v_ua);
end;
$$;

revoke all on function public.log_invoice_pay_started(uuid, text) from public, anon, authenticated;
grant execute on function public.log_invoice_pay_started(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- End state, checked before this transaction is allowed to finish. Fails on
-- a database without this migration (proven before it was handed over).
-- ---------------------------------------------------------------------------

do $$
begin
  if to_regclass('public.invoice_activity') is null then
    raise exception '0077: invoice_activity was not created';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.invoice_activity'::regclass) then
    raise exception '0077: row security is off on invoice_activity';
  end if;
  if has_table_privilege('anon', 'public.invoice_activity', 'SELECT')
     or has_table_privilege('anon', 'public.invoice_activity', 'INSERT') then
    raise exception '0077: logged-out visitors can reach invoice_activity directly';
  end if;
  if not has_function_privilege('anon', 'public.log_invoice_opened(uuid)', 'EXECUTE') then
    raise exception '0077: customer links cannot record an open';
  end if;
  if has_function_privilege('anon', 'public.log_invoice_pay_started(uuid, text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.log_invoice_pay_started(uuid, text)', 'EXECUTE') then
    raise exception '0077: log_invoice_pay_started is open beyond the server';
  end if;
  if not has_function_privilege('service_role', 'public.log_invoice_pay_started(uuid, text)', 'EXECUTE') then
    raise exception '0077: the server cannot record a payment attempt';
  end if;
end;
$$;

-- ROLLBACK (removes the record of opens and attempts; nothing else uses it):
-- drop function if exists public.log_invoice_pay_started(uuid, text);
-- drop function if exists public.log_invoice_opened(uuid);
-- drop table if exists public.invoice_activity;
