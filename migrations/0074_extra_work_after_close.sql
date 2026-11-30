-- 0074: extra work approved after a job is finished starts a new job.
--
-- Owner, 2026-11-30: "if extra / recommended work gets approved after the job
-- is closed, it needs to get added onto a new job. If the work gets approved
-- while the job is still open, it can just get added onto the open job."
--
-- What went wrong (J021). An add-on quote is one written from a job's
-- "Quote extra work" button: it carries that job's id, and applying it puts
-- its lines and labor ON that job (apply_quote_to_job). Nothing checked the
-- job's state. J021 was done, invoiced and paid; three weeks later its add-on
-- quote was applied and the job's charge more than doubled under a paid
-- invoice. A job is one bill here (every invoice snapshots the whole job), so:
--   - the paid invoice could not grow and a second one is refused;
--   - the balance was the before-tax job total less a tax-INCLUDED payment,
--     a figure on no paper;
--   - the sales tax figures read invoices, so the new sale was counted nowhere;
--   - a done job counts as earned, so the work was earned on the old date;
--   - the approval check switched on with only the add-on as its ceiling, so
--     the job's own earlier work read as an overage.
--
-- The rule, in the database so no screen can go round it. "Closed" is the
-- job's stage: DONE. Scheduled and in progress are open.
--
--   1. apply_quote_to_job REFUSES a done job (error 'job_closed'), unless the
--      quote was declined: a declined quote adds nothing to the bill, it only
--      files its lines as follow-ups on the job, and that is still right.
--   2. convert_quote_to_job, given an add-on quote that was never applied and
--      whose job is now done, creates a NEW job from it exactly as it would
--      from any quote (scheduled, today's date, lines awaiting their cost,
--      declined lines to follow-ups), moves the quote onto that job, and notes
--      where the work was recommended. The finished job is not touched.
--      A deposit already taken on that quote was booked on the finished job
--      (record_deposit_payment uses the quote's job); it follows the work.
--
-- Unchanged, on purpose:
--   - an add-on on an OPEN job: applied to that job, as before;
--   - a quote with no job: converted as before, byte for byte (notes read
--     'From quote Q0xx');
--   - convert stays idempotent: a quote already on a job returns that job;
--   - both functions keep their signature, so their grants stand (0054).
--   - a job marked done by mistake, with no money on it, can be moved back to
--     In progress on the job page; the work then goes onto it.
--
-- Deploy order: either. Before this, the new screens still work: the app
-- sends a finished job's add-on to convert, which (old body) hands back the
-- finished job without adding anything, and the app says the update is
-- missing. After this with old screens, "Apply to job" on a finished job is
-- refused with the words below.

-- 1. apply_quote_to_job: the live body (read 2026-11-30, md5
-- 99e72383a67fe8a9d5dac89bfbc38e4f) plus the one guard.
create or replace function public.apply_quote_to_job(p_quote_id uuid)
returns void
language plpgsql
security invoker
as $$
declare
  q record;
  j record;
  scope_note text;
  approved_charges integer;
begin
  select * into q from quotes where id = p_quote_id and deleted_at is null for update;
  if not found then raise exception 'Quote not found'; end if;
  if q.job_id is null then raise exception 'This quote is not linked to a job'; end if;
  if q.applied_at is not null then raise exception 'This quote was already applied'; end if;

  select * into j from jobs where id = q.job_id and deleted_at is null for update;
  if not found then raise exception 'The job this quote belongs to no longer exists'; end if;

  -- 0074: a finished job takes no more work. The words after the code are for
  -- a person; the app matches on 'job_closed'.
  if j.stage = 'done' and q.status <> 'declined' then
    raise exception 'job_closed: % is finished, so this work starts a new job', j.job_number;
  end if;

  if q.status <> 'declined' then
    insert into part_lines (job_id, description, qty, unit_cost_cents, unit_charge_cents,
                            quote_line_id, awaiting_cost)
    select q.job_id, l.description, l.qty, 0, l.unit_charge_cents, l.id, true
    from quote_lines l
    where l.quote_id = q.id and not l.declined;

    select coalesce(sum(l.line_total_cents), 0) into approved_charges
    from quote_lines l
    where l.quote_id = q.id and not l.declined;

    scope_note := '+ ' || q.title || ' (authorized via ' || q.quote_number || ')';
    update jobs set
      labor_hours = j.labor_hours + q.labor_hours,
      work_performed = case
        when j.work_performed is null or j.work_performed = '' then scope_note
        else j.work_performed || E'\n' || scope_note
      end,
      parts_charged_override_cents = case
        when j.parts_charged_override_cents is null then null
        else j.parts_charged_override_cents + approved_charges
      end
    where id = j.id;
  end if;

  insert into recommendations (job_id, vehicle_id, description, estimate_cents, status)
  select q.job_id, q.vehicle_id,
         l.description || ' (declined on ' || q.quote_number || ')',
         l.line_total_cents, 'open'
  from quote_lines l
  where l.quote_id = q.id and (l.declined or q.status = 'declined');

  update quotes set applied_at = now() where id = q.id;
end
$$;

-- 2. convert_quote_to_job: the live body (the 0065 one, md5
-- 29a092c4d9d6bc27912eb4fd3df4cea1) with the finished-job branch. Still
-- SECURITY INVOKER, still idempotent, still callable headless.
create or replace function public.convert_quote_to_job(p_quote_id uuid) returns uuid
language plpgsql security invoker
set search_path = public
as $$
declare
  v_quote       record;
  v_job         uuid;
  -- 0074: the finished job an add-on was written against, when that is why a
  -- new job is being made. Null on every other path.
  v_from_id     uuid;
  v_from_number text;
  v_from_stage  text;
  v_from_gone   boolean;
  v_moved       integer;
begin
  select * into v_quote from quotes where id = p_quote_id for update;
  if not found then
    raise exception 'quote not found';
  end if;
  if v_quote.job_id is not null then
    -- Already landed (converted or applied): the same job, every time.
    if v_quote.applied_at is not null then
      return v_quote.job_id;
    end if;
    -- An add-on not yet applied. While its job is open that job owns the work
    -- (apply_quote_to_job), and a declined one adds no work anywhere, so there
    -- is nothing to create. Only a FINISHED job sends the work to a new one.
    select job_number, stage, deleted_at is not null
      into v_from_number, v_from_stage, v_from_gone
      from jobs where id = v_quote.job_id for update;
    if not found or v_from_gone or v_from_stage <> 'done' or v_quote.status = 'declined' then
      return v_quote.job_id;
    end if;
    v_from_id := v_quote.job_id;
  end if;
  if v_quote.vehicle_id is null then
    raise exception 'set a vehicle on this quote first — jobs are always tied to a vehicle';
  end if;
  insert into jobs (vehicle_id, date, title, work_performed, labor_hours, labor_rate_cents, notes,
                    stage, stage_changed_at, aog, after_hours)
  values (v_quote.vehicle_id, shop_today(), v_quote.title, v_quote.description,
          v_quote.labor_hours, v_quote.labor_rate_cents,
          'From quote ' || v_quote.quote_number
            || case when v_from_id is null then ''
                    else '. Extra work recommended on ' || v_from_number
                         || ', approved after it was finished.' end,
          'scheduled', now(), v_quote.aog, v_quote.after_hours)
  returning id into v_job;
  insert into part_lines (job_id, description, qty, unit_cost_cents, unit_charge_cents,
                          quote_line_id, awaiting_cost)
  select v_job, l.description, l.qty, 0, l.unit_charge_cents, l.id, true
    from quote_lines l
   where l.quote_id = p_quote_id and not l.declined
   order by l.created_at;
  insert into recommendations (job_id, vehicle_id, description, estimate_cents, status)
  select v_job, v_quote.vehicle_id,
         l.description || ' (declined on ' || v_quote.quote_number || ')',
         l.line_total_cents, 'open'
    from quote_lines l
   where l.quote_id = p_quote_id and l.declined
   order by l.created_at;
  update quotes
     set job_id = v_job, applied_at = now()
   where id = p_quote_id;
  if v_from_id is not null then
    -- A deposit on this quote sits on the finished job. It pays for THIS work.
    -- (One tied to an invoice is that invoice's money and stays put.)
    update payments
       set job_id = v_job
     where quote_id = p_quote_id and job_id = v_from_id and invoice_id is null;
    get diagnostics v_moved = row_count;
    if v_moved > 0 then
      perform refresh_job_payment_cache(v_from_id);
      perform refresh_job_payment_cache(v_job);
    end if;
  end if;
  return v_job;
end;
$$;

-- 3. The end state, asserted so a silent no-op cannot pass: both bodies carry
-- the new branch, and neither function is open to anon or PUBLIC (0054; a
-- REVOKE can be a silent no-op, so this reads the result, not the statement).
do $$
begin
  if position('job_closed' in pg_get_functiondef('public.apply_quote_to_job(uuid)'::regprocedure)) = 0 then
    raise exception '0074: apply_quote_to_job does not refuse a finished job';
  end if;
  if position('approved after it was finished' in pg_get_functiondef('public.convert_quote_to_job(uuid)'::regprocedure)) = 0 then
    raise exception '0074: convert_quote_to_job has no finished-job branch';
  end if;
  if has_function_privilege('anon', 'public.apply_quote_to_job(uuid)', 'execute')
     or has_function_privilege('anon', 'public.convert_quote_to_job(uuid)', 'execute') then
    raise exception '0074: anon can execute a quote-to-job function';
  end if;
  if not has_function_privilege('authenticated', 'public.apply_quote_to_job(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.convert_quote_to_job(uuid)', 'execute') then
    raise exception '0074: the owner can no longer execute a quote-to-job function';
  end if;
end $$;

-- PROOF: run before shipping on the live database, 2026-11-30, as one DO block
-- that created both bodies, ran the cases below on made-up rows and then
-- raised, so everything rolled back (the job number default was pointed at
-- 'ZZ-' literals first, so no number was used up). Each case was checked by
-- reading the rows back:
--   a. open job + approved add-on: apply lands the line and the labor on that
--      job; convert returns that job and creates nothing;
--   b. finished job + approved add-on: apply raises job_closed and adds
--      nothing; convert creates one new scheduled job with the line (linked to
--      its quote line, awaiting cost) and the labor, moves the quote onto it,
--      and leaves the finished job's labor, lines, total and paid status as
--      they were; the new job's approval check reads exactly the quote;
--   c. convert again: the same new job, no twin;
--   d. finished job + declined add-on: apply files the follow-up on the
--      finished job and adds no line; convert creates nothing;
--   e. a deposit paid on the add-on moves to the new job, and the finished
--      job's paid status is re-derived;
--   f. a quote with no job converts as before, notes exactly 'From quote …'.
-- After: select last_value from job_number_seq / quote_number_seq / invoice_number_seq
--   -- unchanged; and the jobs.job_number default is the nextval expression.
--
-- UNDO: re-run the two bodies from 0030 (apply) and 0065 (convert). Jobs
-- already created by the new branch are ordinary jobs and stay.
