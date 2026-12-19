-- 0079: how an expense was paid, and a free-text note.
--
-- The owner, 2026-12-18 (by voice): "I need a way in my repair shop ... to
-- track and record expenses for the business ... separate from invoices for
-- customers ... solely for tax purposes". The Expenses page (EXP-2, 0057)
-- already records date, vendor, description, amount, Schedule C line and a
-- receipt. This adds the two fields it was missing for tax-time records:
--
--   expenses.payment_method  text, null = not recorded. One of a fixed list of
--                            keys (lib/expense-payment.ts mirrors it):
--                            card, cash, check, store_account (a charge account
--                            such as O'Reilly or NAPA), bank (transfer, ACH,
--                            online bill pay), personal (paid with personal
--                            money), other.
--   expenses.notes           text, null = none. Business purpose, who it was
--                            for, anything a preparer may ask. 2,000 chars max.
--
-- NOTHING ELSE CHANGES. Existing rows (8, measured 2026-12-19) read null in
-- both and look exactly as they did. book_stripe_fee (0057) does not name the
-- new columns, so Stripe fees keep booking with null. No invoice, quote, job
-- or public RPC reads expenses: nothing here can reach a customer.
--
-- SECURITY: no new table, so no new policy; both columns sit under the
-- existing owner_all (is_owner()) policy. anon holds nothing on expenses
-- (0054); the column revoke restates it.
--
-- DEPLOY ORDER: apply this BEFORE the app code. The live app runs fine on the
-- new schema (it never names the columns). The new app on the old schema
-- cannot save an expense (it writes the columns), so it must not ship first.
--
-- RE-RUNNING: harmless; every step is if-not-exists or drop-then-add.

alter table public.expenses
  add column if not exists payment_method text,
  add column if not exists notes text;

alter table public.expenses drop constraint if exists expenses_payment_method_check;
alter table public.expenses add constraint expenses_payment_method_check
  check (payment_method is null or payment_method = any (array[
    'card', 'cash', 'check', 'store_account', 'bank', 'personal', 'other'
  ]::text[]));

alter table public.expenses drop constraint if exists expenses_notes_length_check;
alter table public.expenses add constraint expenses_notes_length_check
  check (notes is null or char_length(notes) <= 2000);

comment on column public.expenses.payment_method is 'How it was paid: card, cash, check, store_account (charge account such as O''Reilly or NAPA), bank, personal, other. Null = not recorded (rows before 0079, Stripe fees). Keys mirrored in lib/expense-payment.ts. 0079.';
comment on column public.expenses.notes is 'Free-text note for tax records (business purpose, etc.). Null = none. Max 2,000 chars. 0079.';

-- House lines (0054): logged-out visitors hold nothing on the new columns.
revoke all (payment_method, notes) on public.expenses from public, anon;

-- Verify (read-only):
--   select column_name, data_type, is_nullable from information_schema.columns
--    where table_schema = 'public' and table_name = 'expenses'
--      and column_name in ('payment_method', 'notes');
--   -- expect 2 rows, both text, both YES
--   select count(*) from public.expenses where payment_method is not null or notes is not null;
--   -- expect 0 right after applying
