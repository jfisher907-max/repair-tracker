-- 0082: "sent" means somebody knows it was sent.
--
-- Owner, 2026-12-31, after an invoice the customer already had still read
-- "draft": "I don't want to accidentally say a link has been sent if it hasn't
-- for sure been sent". The app used to mark a draft sent when the share menu
-- closed or the email's text was copied, which proves neither. He chose the
-- stricter rule. A draft becomes sent in exactly two ways:
--
--   owner    the owner says it went out (the app asks; nothing is assumed).
--   opened   the customer opened the link, so it must have reached them.
--
-- What it does:
--   invoices.sent_via / quotes.sent_via   'owner' | 'opened'. Null = marked
--                         before this migration, by the old rule.
--   link_open_is_person   whether an open looks like a person's phone or
--                         computer. Mirrors deviceOf in lib/invoice-activity:
--                         a mail program checking the link, or a browser that
--                         does not say what it is, never marks anything.
--   log_invoice_opened    0077's function, plus: a never-sent draft opened by
--                         a person becomes sent. A no-charge invoice settles
--                         the moment it is sent (0081), so its job is
--                         refreshed then too.
--   mark_quote_viewed     the same for estimates, and it now skips the owner's
--                         own signed-in visits, as invoices always have (they
--                         were being stamped as the customer's first view).
--
-- NEVER-SENT DRAFTS ONLY (sent_at is null). An estimate that was sent and then
-- edited goes back to draft but keeps its sent_at, and its old link still
-- opens: the customer looking at it again must not put a half-finished edit up
-- for approval. Those wait for the owner.
--
-- SECURITY: no new table or policy. Both link functions keep their names,
-- arguments, grants and empty answers, so a customer link learns nothing new,
-- and what one can now cause is limited to draft -> sent on the one document
-- whose unguessable token it holds. sent_via is returned by no public
-- function. The two helpers are not callable through the API at all.
--
-- LIVE BODIES this replaces (read 2026-12-31): log_invoice_opened is 0077's;
-- mark_quote_viewed is 0014's.
--
-- DEPLOY ORDER: apply this BEFORE the app code. The live app runs fine on the
-- new schema. The new app on the old schema cannot mark anything sent (it
-- writes sent_via).
--
-- IT TESTS ITSELF: section 5 makes stand-in rows, opens them as an iPhone, a
-- mail scanner, an unnamed browser and the owner, checks every outcome, and
-- removes them again. If any check fails, the whole file is undone. The
-- stand-ins carry their own numbers, so no invoice, job or estimate number is
-- used up.

-- 1. how each one came to be marked sent ----------------------------------------
alter table public.invoices add column if not exists sent_via text;
alter table public.invoices drop constraint if exists invoices_sent_via_check;
alter table public.invoices add constraint invoices_sent_via_check
  check (sent_via is null or sent_via in ('owner', 'opened'));
comment on column public.invoices.sent_via is
  'How this was marked sent (0082): owner = the owner said so; opened = the customer opened the link. Null = a draft, or marked before 0082. Owner-only: no public function returns it.';

alter table public.quotes add column if not exists sent_via text;
alter table public.quotes drop constraint if exists quotes_sent_via_check;
alter table public.quotes add constraint quotes_sent_via_check
  check (sent_via is null or sent_via in ('owner', 'opened'));
comment on column public.quotes.sent_via is
  'How this was marked sent (0082): owner = the owner said so; opened = the customer opened the link. Null = never sent, or marked before 0082. Owner-only: no public function returns it.';

revoke all (sent_via) on public.invoices from public, anon;
revoke all (sent_via) on public.quotes from public, anon;

-- 2. who is opening the link ----------------------------------------------------
-- The visitor's browser, as PostgREST passes it on, cut to 300 characters.
-- Missing or unreadable is null, never an error.
create or replace function public.request_user_agent()
returns text
language plpgsql
stable
set search_path to 'public'
as $$
begin
  return nullif(btrim(left(
    nullif(current_setting('request.headers', true), '')::json ->> 'user-agent', 300)), '');
exception when others then
  return null;
end;
$$;
revoke all on function public.request_user_agent() from public, anon, authenticated;

create or replace function public.link_open_is_person(p_ua text)
returns boolean
language sql
immutable
set search_path to 'public'
as $$
  select coalesce(
    p_ua !~* '(bot|crawl|spider|preview|scan|headless|python|curl|wget|java/)'
    and p_ua ~ '(iPhone|iPad|Android|Windows|CrOS|Macintosh|Mac OS X)',
    false)
$$;
revoke all on function public.link_open_is_person(text) from public, anon, authenticated;

-- 3. the invoice link -----------------------------------------------------------
create or replace function public.log_invoice_opened(token uuid)
returns void
language plpgsql
volatile security definer
set search_path to 'public'
as $$
declare
  v_invoice uuid;
  v_ua text;
  v_job uuid;
  v_free boolean;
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

  v_ua := request_user_agent();

  -- A person has it, so it went out (0082). Before the one-visit check below:
  -- a reload must still count if the owner put it back to draft in between.
  -- Trouble here never costs the record of the open.
  if link_open_is_person(v_ua) then
    begin
      update invoices
         set status = 'sent', sent_at = now(), sent_via = 'opened'
       where id = v_invoice and status = 'draft' and sent_at is null
      returning job_id, no_charge_reason is not null into v_job, v_free;
      if found and v_free then
        -- A no-charge invoice settles at $0 the moment it is sent (0081).
        perform refresh_job_payment_cache(v_job);
      end if;
    exception when others then
      raise warning '0082: invoice % was opened but not marked sent: %', v_invoice, sqlerrm;
    end;
  end if;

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
revoke all on function public.log_invoice_opened(uuid) from public;
grant execute on function public.log_invoice_opened(uuid) to anon, authenticated, service_role;

-- 4. the estimate link ----------------------------------------------------------
create or replace function public.mark_quote_viewed(token uuid)
returns void
language plpgsql
volatile security definer
set search_path to 'public'
as $$
begin
  if is_owner() then
    return;
  end if;

  update quotes set viewed_at = now()
   where public_token = token and deleted_at is null and viewed_at is null;

  if link_open_is_person(request_user_agent()) then
    begin
      update quotes
         set status = 'sent', sent_at = now(), sent_via = 'opened'
       where public_token = token and deleted_at is null
         and status = 'draft' and sent_at is null and applied_at is null
         -- An aircraft quote cannot go out without its aircraft (0055).
         and not (service_line = 'aviation' and vehicle_id is null);
    exception when others then
      raise warning '0082: an estimate was opened but not marked sent: %', sqlerrm;
    end;
  end if;
end;
$$;
revoke all on function public.mark_quote_viewed(uuid) from public;
grant execute on function public.mark_quote_viewed(uuid) to anon, authenticated, service_role;

-- 5. it tests itself, or undoes the whole file ----------------------------------
do $$
declare
  c_iphone  constant text := '{"user-agent":"Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1"}';
  c_scanner constant text := '{"user-agent":"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Safari/537.36"}';
  -- What a phone's own link preview calls itself: a Mac, and a bot.
  c_preview constant text := '{"user-agent":"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0"}';
  v_owner text;
  v_cust uuid; v_veh uuid; v_job uuid; v_free uuid;
  v_inv uuid; v_tok uuid; v_finv uuid; v_ftok uuid;
  v_q uuid; v_qtok uuid; v_rq uuid; v_rtok uuid; v_aq uuid; v_atok uuid;
  r record;
begin
  -- The owner's address, as is_owner() itself has it.
  select substring(prosrc from '''([^'']+@[^'']+)''') into v_owner
    from pg_proc where oid = 'public.is_owner()'::regprocedure;
  if v_owner is null then raise exception '0082: could not read the owner from is_owner()'; end if;

  begin
    perform set_config('request.jwt.claims', '', true);

    insert into customers (name) values ('0082 stand-in') returning id into v_cust;
    insert into vehicles (customer_id) values (v_cust) returning id into v_veh;
    insert into jobs (vehicle_id, job_number, title) values (v_veh, 'T0082-1', 'stand-in') returning id into v_job;
    insert into jobs (vehicle_id, job_number, title, no_charge_reason)
      values (v_veh, 'T0082-2', 'stand-in', 'courtesy') returning id into v_free;
    insert into invoices (invoice_number, job_id, customer_id, customer_name, total_cents)
      values ('T0082-1', v_job, v_cust, 'stand-in', 10000) returning id, public_token into v_inv, v_tok;
    insert into invoices (invoice_number, job_id, customer_id, customer_name, no_charge_cents, no_charge_reason)
      values ('T0082-2', v_free, v_cust, 'stand-in', 10000, 'courtesy') returning id, public_token into v_finv, v_ftok;
    insert into quotes (quote_number, customer_id, title) values ('T0082-1', v_cust, 'never sent')
      returning id, public_token into v_q, v_qtok;
    insert into quotes (quote_number, customer_id, title, sent_at) values ('T0082-2', v_cust, 'sent, then edited', now() - interval '2 days')
      returning id, public_token into v_rq, v_rtok;
    insert into quotes (quote_number, customer_id, title, service_line) values ('T0082-3', v_cust, 'no aircraft yet', 'aviation')
      returning id, public_token into v_aq, v_atok;

    -- The owner's own visit marks nothing and records nothing.
    perform set_config('request.headers', c_iphone, true);
    perform set_config('request.jwt.claims', json_build_object('email', v_owner)::text, true);
    perform log_invoice_opened(v_tok);
    perform mark_quote_viewed(v_qtok);
    if exists (select 1 from invoices where id = v_inv and (status <> 'draft' or sent_at is not null))
       or exists (select 1 from invoice_activity where invoice_id = v_inv)
       or exists (select 1 from quotes where id = v_q and (status <> 'draft' or viewed_at is not null)) then
      raise exception '0082 self-test: the owner''s own visit counted as the customer';
    end if;
    perform set_config('request.jwt.claims', '', true);

    -- A mail scanner, a link preview and an unnamed browser mark nothing.
    perform set_config('request.headers', c_scanner, true);
    perform log_invoice_opened(v_tok); perform mark_quote_viewed(v_qtok);
    perform set_config('request.headers', c_preview, true);
    perform log_invoice_opened(v_tok); perform mark_quote_viewed(v_qtok);
    perform set_config('request.headers', '', true);
    perform log_invoice_opened(v_tok); perform mark_quote_viewed(v_qtok);
    if exists (select 1 from invoices where id = v_inv and status <> 'draft')
       or exists (select 1 from quotes where id = v_q and status <> 'draft') then
      raise exception '0082 self-test: something other than a person marked a draft sent';
    end if;
    if (select count(*) from invoice_activity where invoice_id = v_inv) <> 3 then
      raise exception '0082 self-test: an open was not recorded';
    end if;

    -- A person does: the invoice...
    perform set_config('request.headers', c_iphone, true);
    perform log_invoice_opened(v_tok);
    select status, sent_at, sent_via, total_cents, included_tax_rate_bp into r from invoices where id = v_inv;
    if r.status <> 'sent' or r.sent_at is null or r.sent_via is distinct from 'opened'
       or r.total_cents <> 10000 or r.included_tax_rate_bp is null then
      raise exception '0082 self-test: opening a draft invoice did not mark it sent: %', r;
    end if;
    -- ...again after the owner took it back, inside the same ten minutes...
    update invoices set status = 'draft', sent_at = null, sent_via = null where id = v_inv;
    perform log_invoice_opened(v_tok);
    if (select status from invoices where id = v_inv) <> 'sent'
       or (select count(*) from invoice_activity where invoice_id = v_inv) <> 4 then
      raise exception '0082 self-test: a second open after an Undo went wrong';
    end if;
    -- ...and an already sent one keeps its first date and how it was marked.
    update invoices set sent_at = '2026-01-02T03:04:05Z', sent_via = 'owner' where id = v_inv;
    perform log_invoice_opened(v_tok);
    if not exists (select 1 from invoices where id = v_inv and sent_at = '2026-01-02T03:04:05Z' and sent_via = 'owner') then
      raise exception '0082 self-test: opening a sent invoice changed it';
    end if;

    -- A no-charge invoice settles with it.
    perform log_invoice_opened(v_ftok);
    if not exists (select 1 from invoices where id = v_finv and status = 'paid' and sent_via = 'opened' and paid_at = sent_at)
       or (select payment_status from jobs where id = v_free) <> 'paid' then
      raise exception '0082 self-test: a no-charge invoice did not settle when it was opened';
    end if;

    -- The never-sent estimate becomes sent; the edited one and the aircraft
    -- quote with no aircraft stay drafts.
    perform mark_quote_viewed(v_qtok);
    perform mark_quote_viewed(v_rtok);
    perform mark_quote_viewed(v_atok);
    if not exists (select 1 from quotes where id = v_q and status = 'sent' and sent_at is not null and sent_via = 'opened' and viewed_at is not null) then
      raise exception '0082 self-test: opening a draft estimate did not mark it sent';
    end if;
    if exists (select 1 from quotes where id in (v_rq, v_aq) and (status <> 'draft' or sent_via is not null)) then
      raise exception '0082 self-test: an estimate that must wait for the owner was marked sent';
    end if;
    if exists (select 1 from quotes where id in (v_rq, v_aq) and viewed_at is null) then
      raise exception '0082 self-test: a viewed estimate was not stamped';
    end if;

    -- The column takes nothing else.
    begin
      update invoices set sent_via = 'guess' where id = v_inv;
      raise exception '0082 self-test: sent_via took a word it must refuse';
    exception when check_violation then null;
    end;

    -- All passed: throw the stand-ins away.
    raise exception using errcode = 'P0082', message = '0082 self-test passed';
  exception when sqlstate 'P0082' then
    null;
  end;
  perform set_config('request.headers', '', true);
  perform set_config('request.jwt.claims', '', true);

  if exists (select 1 from customers where name = '0082 stand-in')
     or exists (select 1 from invoices where invoice_number like 'T0082-%')
     or exists (select 1 from quotes where quote_number like 'T0082-%')
     or exists (select 1 from jobs where job_number like 'T0082-%')
     or exists (select 1 from invoices where sent_via is not null)
     or exists (select 1 from quotes where sent_via is not null) then
    raise exception '0082: the self-test left something behind - rolling back';
  end if;

  -- Who may call what. A REVOKE can be a silent no-op, so assert the end state.
  if has_function_privilege('anon', 'public.link_open_is_person(text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.link_open_is_person(text)', 'EXECUTE')
     or has_function_privilege('anon', 'public.request_user_agent()', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.request_user_agent()', 'EXECUTE') then
    raise exception '0082: a helper is callable through the API - rolling back';
  end if;
  if not has_function_privilege('anon', 'public.log_invoice_opened(uuid)', 'EXECUTE')
     or not has_function_privilege('anon', 'public.mark_quote_viewed(uuid)', 'EXECUTE') then
    raise exception '0082: customer links cannot record an open - rolling back';
  end if;
  if has_column_privilege('anon', 'public.invoices', 'sent_via', 'SELECT, INSERT, UPDATE, REFERENCES')
     or has_column_privilege('anon', 'public.quotes', 'sent_via', 'SELECT, INSERT, UPDATE, REFERENCES') then
    raise exception '0082: anon holds a privilege on sent_via - rolling back';
  end if;
end;
$$;

-- Verify after applying (read-only):
--   select count(*) from invoices where sent_via is not null;   -- 0 until the first one
--   select count(*) from quotes where sent_via is not null;     -- 0 until the first one
--   select conname, pg_get_constraintdef(oid) from pg_constraint
--    where conname in ('invoices_sent_via_check', 'quotes_sent_via_check');

-- ROLLBACK: put back log_invoice_opened from 0077 and mark_quote_viewed from
-- 0014, then:
--   drop function if exists public.link_open_is_person(text);
--   drop function if exists public.request_user_agent();
--   alter table public.invoices drop column if exists sent_via;
--   alter table public.quotes drop column if exists sent_via;
