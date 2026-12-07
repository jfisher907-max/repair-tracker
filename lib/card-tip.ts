import { parseMoney } from './money'

/**
 * A tip added at card checkout (owner, 2026-11-14: "When we get the pay by
 * card set up, we need to have a way to allow customers to leave tips").
 *
 * A tip is the customer's own money on top of the bill: income on its own
 * date, never a payment toward the job and never in the sales-tax base (0048).
 * So it travels as its OWN line on Stripe's page and its own figure in the
 * session's metadata, and the recorder splits it back out before anything is
 * written. Posting the whole charge as a payment would put the tip on the
 * invoice as money "collected over the bill", which is the mess 0048 was
 * written to clean up.
 *
 * It is also the one amount in the card flow that the customer supplies.
 * Every other figure is read on the server from the document. That exception
 * is kept narrow here: a whole number of cents, zero or more, under a cap.
 *
 * Pure rules only: no keys, no network. The customer's page, the session
 * route and the recorder all read the same file.
 */

/**
 * Stripe's floor for a card charge. Not a tip rule, but it lives here because
 * this is the file the customer's pages and the session route both read: a
 * balance under it gets no card button, and the server refuses one.
 */
export const CARD_MIN_CENTS = 50

/** The most a tip may be. Past this, cash or a second visit. */
export const TIP_MAX_CENTS = 50_000

/** The amounts offered beside "No tip" and "Other". */
export const TIP_CHOICES_CENTS = [1000, 2000, 5000] as const

/**
 * The tip's line on Stripe's page and on Stripe's receipt. The words matter:
 * a suggested tip stays out of the sales-tax base only while the paper says in
 * writing that the customer may decline it (the owner's reading of the CBJ
 * gratuity guideline, 2026-11-14). Do not shorten these to a bare "Tip".
 */
export const TIP_LINE_NAME = 'Optional tip'
export const TIP_LINE_DESCRIPTION =
  'You chose to add this tip. It is optional: you may decline it or change the amount before you pay.'

/** The same promise, on the customer's own page beside the choices. */
export const TIP_OPTIONAL_NOTE =
  'A tip is optional and is not part of your invoice. Leave it at No tip, or choose any amount.'

export type TipParse = { ok: true; cents: number } | { ok: false; error: string }

function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

/**
 * What the customer's page may send up as `tipCents`: nothing at all, or a
 * whole number of cents from zero to the cap. Anything else is refused, never
 * rounded or clamped: the customer must see the figure they are charged.
 */
export function parseTipCents(raw: unknown): TipParse {
  if (raw === undefined || raw === null) return { ok: true, cents: 0 }
  if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0) {
    return { ok: false, error: 'that tip amount is not valid' }
  }
  if (raw > TIP_MAX_CENTS) {
    return { ok: false, error: `a tip can be at most ${dollars(TIP_MAX_CENTS)}` }
  }
  return { ok: true, cents: raw }
}

/**
 * The "Other" box, typed in dollars. Empty is no tip. Anything that is not a
 * plain amount ("15", "15.5", "$15.50") or runs past the cap is an error the
 * page shows instead of charging a guess.
 */
export function tipFromText(text: string): TipParse {
  const trimmed = text.trim()
  if (trimmed === '') return { ok: true, cents: 0 }
  if (!/^\$?\d{1,6}(\.\d{0,2})?$/.test(trimmed)) {
    return { ok: false, error: 'Enter the tip in dollars, like 15 or 15.50.' }
  }
  const cents = parseMoney(trimmed)
  if (cents == null || cents < 0) {
    return { ok: false, error: 'Enter the tip in dollars, like 15 or 15.50.' }
  }
  if (cents > TIP_MAX_CENTS) {
    return { ok: false, error: `A tip can be at most ${dollars(TIP_MAX_CENTS)}.` }
  }
  return { ok: true, cents }
}

/** What the customer has chosen on the page: nothing, an offered amount, or their own. */
export type TipPick =
  | { kind: 'none' }
  | { kind: 'preset'; cents: number }
  | { kind: 'other'; text: string }

/** The tip a choice stands for, or why it cannot be charged as typed. */
export function tipOfPick(pick: TipPick): TipParse {
  if (pick.kind === 'none') return { ok: true, cents: 0 }
  if (pick.kind === 'preset') return parseTipCents(pick.cents)
  return tipFromText(pick.text)
}

/** The metadata key the session route writes and the recorder reads. */
export const TIP_METADATA_KEY = 'tip_cents'

/**
 * The tip a checkout session carried, from the metadata this server wrote when
 * it opened the session (the customer cannot write metadata). 0 when there was
 * none; null when the value is there but is not a plain number of cents, which
 * only a bug of ours could produce.
 */
export function tipFromMetadata(metadata: Record<string, string> | null | undefined): number | null {
  const raw = metadata?.[TIP_METADATA_KEY]
  if (raw === undefined || raw === null || raw === '') return 0
  if (!/^\d{1,9}$/.test(raw)) return null
  return Number(raw)
}

export type SettledSplit =
  | { ok: true; paymentCents: number; tipCents: number }
  | { ok: false; error: string }

/**
 * Split what Stripe settled into the part that pays the document and the tip.
 * The charge is always the document's amount plus the tip, so the payment is
 * what is left once the tip is taken off; it must still be money.
 *
 * A deposit carries no tip (the session route refuses one), so a tip figure on
 * a quote's session is refused here too instead of being quietly dropped.
 */
export function splitSettled(
  amountTotal: number,
  metadata: Record<string, string> | null | undefined,
): SettledSplit {
  const tip = tipFromMetadata(metadata)
  if (tip === null) return { ok: false, error: 'the tip on this checkout session is unreadable' }
  if (tip === 0) return { ok: true, paymentCents: amountTotal, tipCents: 0 }
  if (metadata?.quote_token) return { ok: false, error: 'a deposit session carries a tip' }
  if (tip >= amountTotal) return { ok: false, error: 'the tip is not smaller than the charge' }
  return { ok: true, paymentCents: amountTotal - tip, tipCents: tip }
}
