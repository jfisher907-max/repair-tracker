# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.

# Project conventions

Single-user car repair tracker for Jake (jfisher907@gmail.com). Next.js App Router + TypeScript + Tailwind v4 + Supabase, deployed on Vercel — same stack and conventions as `aeroair-ops`, but a completely separate system (own repo / Supabase project `kccmalbgfekapedgvhar` / Vercel project).

- **Money is integer cents everywhere** (`*_cents` columns, `lib/money.ts` helpers). Never floats, never dollars in the DB.
- **Job money math is defined once** in the `job_totals` Postgres view (server-authoritative) and mirrored in `lib/calc.ts` for optimistic UI. Keep them in sync.
- **Soft delete** (`deleted_at`) on customers/vehicles/jobs — filter `deleted_at is null` in queries; restore lives in Settings. Part lines and receipts hard-delete.
- **Auth**: single account, no signup UI. RLS on every table pins access to the owner's email via the `is_owner()` SQL function — change the email there if the account ever changes.
- **Profit is Jake-only** — it must never appear on the customer report (`app/report`).
- Client-side data access with the shared browser client (`lib/supabase.ts`, RLS enforced). Server routes (`app/api/*`) verify the caller's bearer token before doing anything.
- `ANTHROPIC_API_KEY` is a server-only env var. Never `NEXT_PUBLIC_`, never returned by an endpoint, never in client code.
- Phone-first UI: 44px touch targets, `inputMode` on numeric fields, date defaults to today.
- **Home shows no dollar amounts, at any screen size** (owner's rule, 2026-12-24: customers walk past his monitor). Money lives behind the Today | Money switch (`?view=money`) and is left out of the Today page rather than hidden with CSS. Anything added to Today takes `showMoney={false}` or carries no figure, and links to Home are written `/dashboard?view=today`.
- **Billing**: quotes (`quotes`/`quote_lines`, mirror math in `lib/billing.ts` vs the `quote_totals` view) and invoices. **Invoices are immutable snapshots** — `invoices.lines` jsonb + frozen totals are written once by `buildInvoiceSnapshot`; never recompute a saved invoice from its job. Fix a wrong invoice by voiding and reissuing.
- **"Sent" is never assumed** (owner's rule, 2026-12-31; migration 0082, `components/MarkSent.tsx`). A draft estimate or invoice becomes sent only when he says it went out (`sent_via = 'owner'`) or the customer opens the link (`'opened'`, set by `log_invoice_opened` / `mark_quote_viewed`, never for his own signed-in visits or a mail scanner). A share menu closing or an email's text being copied proves neither: ask, don't mark. An estimate sent once and then edited waits for him, because its old link still opens.
- **Extra work after a job is finished starts a new job** (owner's rule, 2026-11-30; migration 0074, `lib/extra-work.ts`). A job is one bill, so nothing may add charges under a finished job's invoice. An add-on quote ("Quote extra work" on a job) lands on that job only while its stage is scheduled or in progress; once it is done, `apply_quote_to_job` refuses and `convert_quote_to_job` makes a new job from the quote. Any new path that puts approved work on a job must follow the same line.
- **Card checkout** (`docs/card-payments.md`): customers are offered a card only on Stripe's live keys with `CARD_PAYMENTS_PAUSED` off; on test keys only the signed-in owner can open a checkout, checked on the server (`isOwnerRequest`). The invoice amount is always read server-side. **The tip is the one amount the customer supplies** (`lib/card-tip.ts`, migration 0076): whole cents, refused rather than rounded, its own "Optional tip" line, and recorded as a `tips` row, never as a payment — the settled charge is split by `splitSettled` before anything is written.
- **Public token surface**: `/q/[token]` and `/i/[token]` are unauthenticated, backed by SECURITY DEFINER RPCs (`get_public_quote`, `respond_public_quote`, `get_public_invoice`) that must only ever return customer-safe fields — no notes, no costs, no profit. Any new field returned there is customer-visible; treat changes as security-sensitive.
