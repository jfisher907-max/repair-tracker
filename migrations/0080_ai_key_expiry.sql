-- 0080: when the app's Anthropic API key runs out.
--
-- The owner, 2026-12-21: the key Vercel holds as ANTHROPIC_API_KEY expired on
-- 2026-12-14 and nothing in the app said so; a receipt scan on J036 failed a
-- week later with "extraction failed" (Anthropic answered 401). Anthropic's
-- Console sets an expiry when a key is made and it cannot be extended, so he
-- made a new key that expires Monday 2027-05-03 at 8:00 PM AKDT and asked for
-- a reminder in the app.
--
--   settings.ai_key_expires_at  timestamptz, null = not recorded, or a key
--                               made with "Never". He sets it in Settings
--                               (Receipt AI); Home raises an "AI key" door 14
--                               days before and turns it red once it has run
--                               out (lib/ai-key, components/dashboard/ActionLane).
--
-- The key itself is never stored here or anywhere in the database: only the
-- date he typed.
--
-- This also records the new key's expiry, so the reminder is set from the
-- first day. It fills only a blank, so running the file twice changes nothing.
--
-- NOTHING ELSE CHANGES. No invoice, quote, job or report reads the column.
--
-- SECURITY: no new table, so no new policy. settings sits under owner_all
-- (is_owner()) for authenticated, and anon holds no privilege on it (checked
-- 2026-12-21). The public token RPCs (get_public_quote, get_public_invoice,
-- get_public_statement) build their 'business' object from settings columns
-- named one by one (name, phone, address, email, payment instructions), so
-- this column never reaches a customer link.

alter table public.settings
  add column if not exists ai_key_expires_at timestamptz;

comment on column public.settings.ai_key_expires_at is
  'When the Anthropic API key (Vercel ANTHROPIC_API_KEY) expires; null = not recorded or never. Owner-only: Home warns 14 days before (lib/ai-key).';

update public.settings
   set ai_key_expires_at = '2027-05-03 20:00:00-08'
 where id = 1
   and ai_key_expires_at is null;

-- PROOF (read-only, after running):
--   select ai_key_expires_at at time zone 'America/Juneau' from public.settings;   -- 2027-05-03 20:00:00
--   select grantee from information_schema.role_table_grants
--    where table_schema = 'public' and table_name = 'settings' and grantee = 'anon';  -- no rows
