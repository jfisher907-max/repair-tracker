-- 0075: move the rear rotor work off J021 and onto a new job (a one-off data
-- correction; no schema change).
--
-- Owner, 2026-11-30, after the rule in 0074: "so in this case, the work needs
-- to get moved off the J021 job and moved onto a new job."
--
-- What is on file before this runs (read 2026-11-30):
--   J021  done 2026-11-10, INV-024 issued for $204.74 ($194.99 + 5% tax),
--         paid in full by one payment on 2026-11-11.
--   Q015  rear brake rotors, $289.98 before tax (1 hr labor + two rotors at
--         $99.99), written as extra work on J021 and approved by text on
--         2026-11-11, after J021 was finished and paid.
--   2026-11-30: Q015 was applied to J021. That added the rotor line and 1 hr
--         of labor to J021 (0.5 -> 1.5 hr), a line to its work performed, and
--         took its charge from $194.99 to $484.97 under the paid invoice. The
--         approval check then read J021's own earlier work as $194.99 over
--         the estimate, and an OK was recorded to clear it.
--
-- What this does, in one transaction, and only if every figure above still
-- reads exactly that (otherwise it raises and changes nothing):
--   1. creates the new job the way convert_quote_to_job (0074) would have:
--      same vehicle, today's date, SCHEDULED, Q015's title, description, 1 hr
--      at the quoted rate, and the note of where the work was recommended;
--   2. moves the rotor line to it AS IT IS, so the cost already typed on it
--      stays with it and it stays linked to Q015's line;
--   3. puts J021 back to what INV-024 billed: 0.5 hr labor, and the added
--      "+ Rear Brake Rotors Warped (authorized via Q015)" line comes off its
--      work performed;
--   4. deletes the one OK recorded on J021 on 2026-11-30 (in person, "Rear
--      brake rotors", ceiling $289.98 -> $484.97). It was the app's answer to
--      a question that only existed because of the misplaced quote: with Q015
--      off J021 it would say the customer approved raising J021 to $484.97,
--      which never happened. The rotor work's real approval is Q015's own
--      record (by text, 2026-11-11), which is untouched and now governs the
--      new job;
--   5. moves Q015 onto the new job;
--   6. re-derives both jobs' paid status.
--
-- Not touched: INV-024, the payment on J021, J021's date, stage, clocked
-- time and its recommendation (left as the owner set it), Q015's lines,
-- totals and approval record.
--
-- Proven first: this file's block was run on the live database inside a
-- block that rolled itself back (job number default pointed at a 'ZZ-'
-- literal, so no number was used), and the end state below was read back.
-- Running it twice is safe: the second run finds Q015 no longer on J021 and
-- stops with a notice.

do $fix$
declare
  v_old   jobs%rowtype;
  v_quote quotes%rowtype;
  v_line  part_lines%rowtype;
  v_ok    job_authorizations%rowtype;
  v_new   uuid;
  v_new_number text;
  v_n     integer;
begin
  select * into v_old from jobs where job_number = 'J021' and deleted_at is null for update;
  if not found then raise exception '0075: J021 not found'; end if;
  select * into v_quote from quotes where quote_number = 'Q015' and deleted_at is null for update;
  if not found then raise exception '0075: Q015 not found'; end if;

  if v_quote.job_id is distinct from v_old.id then
    raise notice '0075: Q015 is not on J021 (already corrected). Nothing to do.';
    return;
  end if;

  -- The starting state, exactly.
  if v_quote.applied_at is null or v_quote.status <> 'approved' or v_quote.labor_hours <> 1
     or v_quote.labor_rate_cents <> 9000 or v_quote.vehicle_id is distinct from v_old.vehicle_id then
    raise exception '0075: Q015 is not as read on 2026-11-30';
  end if;
  if v_old.stage <> 'done' or v_old.labor_hours <> 1.5 or v_old.labor_rate_cents <> 9000
     or v_old.parts_charged_override_cents is not null
     or v_old.work_performed is distinct from
        E'Changed oil, Replaced both front low beam bulbs.\n+ Rear Brake Rotors Warped (authorized via Q015)' then
    raise exception '0075: J021 is not as read on 2026-11-30';
  end if;
  if (select total_charged_cents from job_totals where job_id = v_old.id) <> 48497 then
    raise exception '0075: J021 no longer comes to $484.97 before tax';
  end if;
  if (select count(*) from invoices where job_id = v_old.id and status <> 'void') <> 1
     or (select count(*) from invoices where job_id = v_old.id and status = 'paid'
           and invoice_number = 'INV-024' and total_cents = 20474) <> 1
     or (select coalesce(sum(amount_cents), 0) from payments where job_id = v_old.id) <> 20474
     or (select count(*) from payments where job_id = v_old.id and quote_id is not null) <> 0 then
    raise exception '0075: J021''s invoice or payments are not as read on 2026-11-30';
  end if;
  select count(*) into v_n
    from part_lines p join quote_lines l on l.id = p.quote_line_id
   where p.job_id = v_old.id and l.quote_id = v_quote.id;
  if v_n <> 1 or (select count(*) from part_lines where job_id = v_old.id) <> 5 then
    raise exception '0075: J021''s part lines are not as read on 2026-11-30';
  end if;
  select p.* into v_line
    from part_lines p join quote_lines l on l.id = p.quote_line_id
   where p.job_id = v_old.id and l.quote_id = v_quote.id;
  if v_line.line_charge_total_cents <> 19998 or v_line.on_invoice is not true or v_line.receipt_id is not null then
    raise exception '0075: the rotor line is not as read on 2026-11-30';
  end if;
  select count(*) into v_n from job_authorizations where job_id = v_old.id;
  if v_n <> 1 then raise exception '0075: J021 does not carry exactly one recorded OK'; end if;
  select * into v_ok from job_authorizations where job_id = v_old.id;
  if v_ok.id <> '5e0b8acd-5ae2-496d-a3d5-17b28e5ab7e3' or v_ok.previous_ceiling_cents <> 28998
     or v_ok.new_total_cents <> 48497 or v_ok.delta_cents <> 19499 then
    raise exception '0075: the OK on J021 is not the one read on 2026-11-30';
  end if;

  -- 1. the new job
  insert into jobs (vehicle_id, date, title, work_performed, labor_hours, labor_rate_cents, notes,
                    stage, stage_changed_at, aog, after_hours)
  values (v_quote.vehicle_id, shop_today(), v_quote.title, v_quote.description,
          v_quote.labor_hours, v_quote.labor_rate_cents,
          'From quote Q015. Extra work recommended on J021, approved after it was finished.',
          'scheduled', now(), v_quote.aog, v_quote.after_hours)
  returning id, job_number into v_new, v_new_number;

  -- 2. the rotor line, as it is
  update part_lines set job_id = v_new where id = v_line.id;

  -- 3. J021 back to what INV-024 billed
  update jobs
     set labor_hours = v_old.labor_hours - v_quote.labor_hours,
         work_performed = 'Changed oil, Replaced both front low beam bulbs.'
   where id = v_old.id;

  -- 4. the OK that answered the wrong question
  delete from job_authorizations where id = v_ok.id;

  -- 5. the quote follows the work
  update quotes set job_id = v_new where id = v_quote.id;

  -- 6. paid status, re-derived
  perform refresh_job_payment_cache(v_old.id);
  perform refresh_job_payment_cache(v_new);

  -- The end state, or none of it happens.
  if not exists (select 1 from jobs where id = v_old.id and labor_hours = 0.5 and stage = 'done'
                   and payment_status = 'paid' and amount_paid_cents = 20474)
     or (select total_charged_cents from job_totals where job_id = v_old.id) <> 19499
     or (select count(*) from part_lines where job_id = v_old.id) <> 4
     or (select checked from job_authorized_totals where job_id = v_old.id)
     or (select count(*) from job_authorizations where job_id = v_old.id) <> 0
     or (select count(*) from invoices where job_id = v_old.id and status = 'paid' and total_cents = 20474) <> 1
     or (select coalesce(sum(amount_cents), 0) from payments where job_id = v_old.id) <> 20474 then
    raise exception '0075: J021 did not come back to $194.99, paid in full: % / %',
      (select jsonb_build_object('labor', labor_hours, 'status', payment_status, 'paid', amount_paid_cents) from jobs where id = v_old.id),
      (select to_jsonb(t) from job_totals t where job_id = v_old.id);
  end if;
  if not exists (select 1 from jobs where id = v_new and stage = 'scheduled' and labor_hours = 1
                   and labor_rate_cents = 9000 and vehicle_id = v_old.vehicle_id and payment_status <> 'paid')
     or (select total_charged_cents from job_totals where job_id = v_new) <> 28998
     or (select count(*) from part_lines where job_id = v_new) <> 1
     or not exists (select 1 from job_authorized_totals where job_id = v_new and checked
                      and quoted_cents = 28998 and current_cents = 28998 and over_cents = 0)
     or (select count(*) from payments where job_id = v_new) <> 0
     or not exists (select 1 from quotes where id = v_quote.id and job_id = v_new and applied_at is not null) then
    raise exception '0075: the new job is not $289.98, approved in full, nothing paid: % / %',
      (select to_jsonb(t) from job_totals t where job_id = v_new),
      (select to_jsonb(a) from job_authorized_totals a where job_id = v_new);
  end if;

  raise notice '0075: rotor work moved from J021 to % (scheduled, $289.98 before tax). J021 is back to $194.99, paid in full.', v_new_number;
end
$fix$;

-- PROOF (read-only, after):
--   select j.job_number, j.stage, j.labor_hours, j.payment_status, j.amount_paid_cents, t.total_charged_cents
--     from jobs j join job_totals t on t.job_id = j.id
--    where j.job_number = 'J021' or j.id = (select job_id from quotes where quote_number = 'Q015');
--   -- J021 done 0.5 paid 20474 19499; the new job scheduled 1 unpaid 28998
--   select status, total_cents from invoices where invoice_number = 'INV-024';  -- paid 20474, unchanged
-- UNDO: there is none worth having. To put the work back on J021 would be to
-- repeat the mistake; a job created here is an ordinary job and can be binned.
