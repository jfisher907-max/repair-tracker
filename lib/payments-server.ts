import Stripe from 'stripe'
import { createClient } from '@supabase/supabase-js'
import { splitSettled } from './card-tip'
import { clientForRequest } from './server'

/**
 * Server-only card payment plumbing. Nothing here may be imported from a
 * client component — these keys must never reach the browser bundle.
 */

const SUPABASE_URL =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'https://kccmalbgfekapedgvhar.supabase.co'

/**
 * The Stripe key as it is set, less the space or line break a paste into the
 * host's settings can leave on either end. Such a key reads as right and is
 * refused by Stripe on every call. It never leaves the server.
 */
function stripeKey(): string {
  return (process.env.STRIPE_SECRET_KEY ?? '').trim()
}

/** Stripe's signing secret for the webhook, tidied the same way. '' = not set. */
export function webhookSecret(): string {
  return (process.env.STRIPE_WEBHOOK_SECRET ?? '').trim()
}

/** Card payments are opt-in: with no keys set the app behaves exactly as before. */
export function cardPaymentsConfigured(): boolean {
  return stripeKey() !== ''
}

/**
 * Off switch for customer card payments, independent of the keys. While true,
 * invoice and quote links show customers no "Pay by card" button and
 * /api/pay/session refuses to open a checkout for them. The webhook and
 * return-reconcile paths keep working so anything already in flight still
 * records.
 *
 * It is off. What customers are offered now follows the keys alone: nothing
 * on Stripe's test keys, the card button on live keys (cardPaymentsOffered).
 * Set it back to true (one line) to stop card payments without touching the
 * keys.
 */
export const CARD_PAYMENTS_PAUSED = false

/**
 * Whether CUSTOMERS may start a card payment right now: only on Stripe's live
 * keys, and only while not paused. Test keys take no real money, so a customer
 * is never shown a button that runs on them.
 */
export function cardPaymentsOffered(): boolean {
  return cardPaymentsConfigured() && !CARD_PAYMENTS_PAUSED && cardPaymentsMode() === 'live'
}

/**
 * The rehearsal: on Stripe's TEST keys the signed-in owner, and nobody else,
 * may run a card payment end to end with Stripe's test cards. It is how the
 * whole path gets proven before real money, and Stripe's agreement forbids
 * doing that proof on live keys with a real card. The pause does not apply:
 * the pause is about customers, and a customer cannot reach this.
 *
 * A rehearsal payment IS recorded on the job like a real one (there is one
 * ledger), so it belongs on a test invoice and gets cleared afterwards.
 */
export function cardPaymentsOwnerTest(): boolean {
  return cardPaymentsConfigured() && cardPaymentsMode() === 'test'
}

/**
 * True only when the request carries the owner's own sign-in: a valid bearer
 * token whose account passes is_owner(), the same function every table's RLS
 * policy asks, run as the caller.
 */
export async function isOwnerRequest(request: Request): Promise<boolean> {
  const auth = await clientForRequest(request)
  if (!auth) return false
  const { data, error } = await auth.supabase.rpc('is_owner')
  return !error && data === true
}

/**
 * Which Stripe keys the site runs on, read from the key's own prefix: 'test'
 * keys take no real money. null = no key, or a prefix Stripe doesn't document.
 * The key itself never leaves the server.
 */
export function cardPaymentsMode(): 'live' | 'test' | null {
  const key = stripeKey()
  if (/^(sk|rk)_live_/.test(key)) return 'live'
  if (/^(sk|rk)_test_/.test(key)) return 'test'
  return null
}

export function stripeClient(): Stripe | null {
  const key = stripeKey()
  if (!key) return null
  return new Stripe(key)
}

/**
 * Service-role client, used only to record what Stripe reports as settled.
 * There is no signed-in user on that path, and the invoice/quote token in the
 * URL is shared with the customer, so the write cannot be granted to anon —
 * it would let anyone holding a link mark their own invoice paid. Access is
 * narrowed further by only ever WRITING through the record_* functions with
 * it. Its other use is lib/card-guard, which only reads: the job behind a
 * document before a checkout opens, and a payment after it has been recorded.
 */
export function serviceClient() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) return null
  return createClient(SUPABASE_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

/**
 * Notes on the invoice that the customer tapped Pay and Stripe's payment page
 * was handed to them (migration 0077), for the owner's "Customer's link" list
 * on the invoice. Writes through log_invoice_pay_started only, which the
 * service key alone may call. Runs after the customer has their answer and
 * never stands in its way: a failure is logged, nothing more.
 */
export async function logInvoicePayStarted(token: string, userAgent: string | null): Promise<void> {
  const supabase = serviceClient()
  if (!supabase) return
  try {
    const { error } = await supabase.rpc('log_invoice_pay_started', {
      p_token: token,
      p_user_agent: userAgent ? userAgent.slice(0, 300) : null,
    })
    if (error) throw new Error(error.message)
  } catch (e) {
    console.error(`[card] could not note the Pay tap on an invoice: ${e instanceof Error ? e.message : String(e)}`)
  }
}

export function missingConfig(): Response {
  return Response.json(
    { error: 'card payments are not set up on this server' },
    { status: 501 },
  )
}

const CANONICAL_URL = (process.env.APP_URL ?? 'https://wingsnthings.repair').replace(/\/$/, '')
// Both hosts stay live — links already texted to customers use the vercel.app
// address (see docs). Local dev is allowed so the flow can be exercised with
// test keys.
const PUBLIC_ORIGINS = new Set([
  CANONICAL_URL,
  'https://wingsnthings.repair',
  'https://repair-tracker-three-psi.vercel.app',
  ...(process.env.NODE_ENV === 'production' ? [] : ['http://localhost:3000']),
])

/**
 * Base URL for Stripe's success/cancel redirects. Stripe will send the
 * customer to ANY absolute URL we give it, and the Origin header is
 * attacker-supplied (anyone with a token can call the session route), so
 * the header is honored only when it is one of our own hosts; otherwise the
 * canonical domain is used. Never echo Origin or Host into a Stripe URL.
 */
export function publicBaseUrl(request: Request): string {
  const origin = request.headers.get('origin') ?? ''
  return PUBLIC_ORIGINS.has(origin) ? origin : CANONICAL_URL
}

export type RecordResult =
  | {
      ok: true
      duplicate: boolean
      jobId: string | null
      flagged?: boolean
      /** Whether Stripe had a fee figure for this charge when this call looked.
       *  Usually false on the first record of a payment: see bookFeeWhenReady. */
      feeKnown: boolean
    }
  | {
      ok: false
      error: string
      retry: boolean
      /** Stripe shows the charge refunded or disputed. Nothing is written for
       *  it, by any caller: see the look at the charge in recordCheckoutSession. */
      takenBack?: true
    }

/**
 * How long the look at the charge may take. It runs BEFORE the payment is
 * written, so without a limit a slow Stripe could use up the whole request
 * (the SDK's own limit is 80 seconds a try) and the payment would not be
 * written at all. The fee has its later looks (bookFeeWhenReady) either way.
 */
const CHARGE_LOOK = { timeout: 5000, maxNetworkRetries: 1 } as const
/** The second, narrower look (the charge without its fee): one short try. */
const CHARGE_LOOK_AGAIN = { timeout: 4000, maxNetworkRetries: 0 } as const

/**
 * A checkout older than this is not a payment just made. Stripe closes a
 * checkout within 90 minutes of opening it, so a paid one this old was paid
 * hours ago, and there has been time for a refund since.
 */
const NOT_NEW_SECONDS = 3 * 60 * 60

const said = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * Stripe ANSWERED the look and said this key may not make it (as opposed to
 * not answering, being busy, or having no such payment). The case that
 * matters: a restricted key made without the Balance row may not open the fee
 * behind a charge, and Stripe then refuses the whole look, the charge with it.
 */
function stripeRefused(e: unknown): boolean {
  const status = (e as { statusCode?: unknown } | null)?.statusCode
  return status === 403 || status === 401
}

function paymentIntentIdOf(session: Stripe.Checkout.Session): string | undefined {
  return typeof session.payment_intent === 'string'
    ? session.payment_intent
    : session.payment_intent?.id
}

/**
 * The reference a recorded payment carries in the ledger (payments, tips and
 * the fee expense all share it): Stripe's PaymentIntent id.
 */
export function externalRefOf(session: Stripe.Checkout.Session): string {
  return paymentIntentIdOf(session) ?? `cs_${session.id}`
}

function notNew(session: Stripe.Checkout.Session): boolean {
  return typeof session.created === 'number' && Date.now() / 1000 - session.created > NOT_NEW_SECONDS
}

/**
 * Whether the ledger already holds a payment with this Stripe reference.
 * null = could not look (no service key, or the read failed).
 */
export async function paymentInLedger(externalRef: string): Promise<boolean | null> {
  const supabase = serviceClient()
  if (!supabase) return null
  try {
    const { data, error } = await supabase.from('payments').select('id').eq('external_ref', externalRef).limit(1)
    if (error) return null
    return (data ?? []).length > 0
  } catch {
    return null
  }
}

/**
 * Record a completed Checkout Session in the ledger. Shared by the webhook
 * and by the return-from-Checkout reconciliation, and idempotent either way:
 * the PaymentIntent id is the ledger's unique external_ref, so the same
 * money can never post twice no matter how many times this runs.
 *
 * Only the session's own metadata says which document was paid — that is
 * the trust boundary. The amount is Stripe's settled amount_total, less the
 * tip the same metadata names (lib/card-tip): the tip is recorded as a tip, on
 * its own row, and only the rest is a payment toward the document.
 */
export async function recordCheckoutSession(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
): Promise<RecordResult> {
  if (session.payment_status !== 'paid') {
    return { ok: false, error: 'not paid', retry: false }
  }

  const invoiceToken = session.metadata?.invoice_token
  const quoteToken = session.metadata?.quote_token
  if (!invoiceToken && !quoteToken) {
    return { ok: false, error: 'missing document reference', retry: false }
  }

  const paymentIntentId = paymentIntentIdOf(session)
  const externalRef = externalRefOf(session)

  // Stripe deposits net of its fee, so the fee is booked as an expense and
  // the ledger stays on gross. Best effort — never blocks the payment.
  // The balance transaction also carries the settled amount in the
  // account's currency, which is the number to trust if a non-USD
  // presentment ever slipped through.
  let feeCents: number | null = null
  let settledUsd: number | null = null
  let takenBack = false
  let lookFailed = false
  /** The look failed because Stripe will not let this key make it at all. */
  let lookRefused = false
  try {
    if (paymentIntentId) {
      let intent: Stripe.PaymentIntent
      try {
        intent = await stripe.paymentIntents.retrieve(
          paymentIntentId,
          { expand: ['latest_charge.balance_transaction'] },
          CHARGE_LOOK,
        )
      } catch (e) {
        if (!stripeRefused(e)) throw e
        // Refused with the fee attached: look at the charge alone. The refund
        // check below needs only the charge, and must not go blind because
        // the key cannot read fees. Said in the log, because the fee is then
        // never booked and nothing else would say why.
        console.error(`[card] Stripe refused the look at the fee behind ${externalRef}, so no fee is booked for it: ${said(e)}`)
        intent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge'] }, CHARGE_LOOK_AGAIN)
      }
      const charge = intent.latest_charge
      if (charge && typeof charge === 'object') {
        takenBack = charge.refunded === true || (charge.amount_refunded ?? 0) > 0 || charge.disputed === true
        const balanceTx = charge.balance_transaction
        if (balanceTx && typeof balanceTx === 'object') {
          if (typeof balanceTx.fee === 'number') feeCents = balanceTx.fee
          if (balanceTx.currency === 'usd' && typeof balanceTx.amount === 'number') {
            settledUsd = balanceTx.amount
          }
        }
      }
    }
  } catch (e) {
    // The look is best effort: a payment just made is still recorded (below).
    // It is said in the log, because without the look there is no fee and no
    // refund check, and until now nothing said so.
    lookFailed = true
    lookRefused = stripeRefused(e)
    console.error(
      lookRefused
        ? `[card] Stripe will not let this key look at the charge behind ${externalRef}, so it is written with no fee and no refund check: ${said(e)}`
        : `[card] could not look at the charge behind ${externalRef}: ${said(e)}`,
    )
  }

  // A checkout stays "paid" in Stripe for ever, also after its charge has been
  // refunded or disputed. Recording it then would put back money the owner has
  // taken off the job by hand (refund in Stripe, delete the payment), and the
  // customer's old return link reaches this recorder without signing in. So a
  // charge Stripe shows as taken back, in whole or in part, is never written
  // from here: what the job should carry after a refund is the owner's entry.
  // Not a retry: asking again gets the same answer.
  if (takenBack) {
    return { ok: false, error: 'refunded or disputed in Stripe, so not written', retry: false, takenBack: true }
  }

  // The look failed, so whether this charge has since been refunded is not
  // known. For a payment just made that cannot matter, and it is written as
  // before. For an old checkout it can: this is exactly the payment the owner
  // may have refunded and taken off the job, and anyone holding the return
  // link can ask for it to be recorded at a moment Stripe is slow. So an old
  // payment that is not in the ledger waits until Stripe can be asked. Stripe
  // sends its report again, and a later visit asks again.
  //
  // Not when Stripe REFUSED the look (the key has no leave to make it): then
  // waiting never ends, and a real payment would never be written. Nobody
  // outside can bring a refusal about, as they can a slow moment, so it is
  // written as a new payment is. The refund check is simply off with such a
  // key, and the log line above says so each time.
  if (lookFailed && !lookRefused && paymentIntentId && notNew(session) && (await paymentInLedger(externalRef)) !== true) {
    return {
      ok: false,
      error: 'could not look at the charge in Stripe, and this is not a new checkout, so it waits until the look works',
      retry: true,
    }
  }

  let amount: number | null = null
  if (session.currency === 'usd' && typeof session.amount_total === 'number') {
    amount = session.amount_total
  } else if (settledUsd != null) {
    amount = settledUsd
  }
  if (!amount || amount <= 0) {
    // Retry: a transient fee-lookup failure on a non-USD session should get
    // another chance rather than dropping real money.
    return { ok: false, error: `unrecognized amount/currency ${session.currency}`, retry: true }
  }

  // The tip comes off BEFORE anything is written. Unreadable tip figures are
  // retried, never guessed at: recording the whole charge as a payment would
  // put the tip on the invoice, and dropping the event would lose real money.
  const split = splitSettled(amount, session.metadata)
  if (!split.ok) return { ok: false, error: split.error, retry: true }

  const supabase = serviceClient()
  if (!supabase) {
    return { ok: false, error: 'server not configured to record payments', retry: true }
  }

  const rpc = quoteToken
    ? supabase.rpc('record_deposit_payment', {
        p_token: quoteToken,
        p_external_ref: externalRef,
        p_amount_cents: split.paymentCents,
        p_fee_cents: feeCents,
        p_opened_against: session.metadata?.approved_at || null,
      })
    : supabase.rpc('record_card_payment', {
        p_token: invoiceToken,
        p_external_ref: externalRef,
        p_amount_cents: split.paymentCents,
        p_fee_cents: feeCents,
        // Named only when there is one, so a payment with no tip is the same
        // call it has always been (0076 gives the argument a default of 0).
        ...(split.tipCents > 0 ? { p_tip_cents: split.tipCents } : {}),
      })

  const { data, error } = await rpc
  if (error) return { ok: false, error: error.message, retry: true }
  const result = data as {
    ok: boolean
    duplicate?: boolean
    error?: string
    job_id?: string | null
    flagged?: boolean
  }
  if (!result?.ok) {
    return { ok: false, error: result?.error ?? 'could not record payment', retry: true }
  }
  return {
    ok: true,
    duplicate: result.duplicate === true,
    jobId: result.job_id ?? null,
    flagged: result.flagged === true,
    feeKnown: feeCents !== null,
  }
}

/**
 * How long to wait before each later look for Stripe's fee, in milliseconds:
 * about 3 and 8 seconds after the payment was recorded.
 */
export const FEE_LATER_WAITS_MS: readonly number[] = [3000, 5000]

/**
 * Stripe reports a payment as settled a moment before it has worked out its
 * own fee, so the first record of a payment usually carries none. Measured on
 * 2026-12-04, twice: the webhook's call found no fee, and the customer's
 * return page found it 2.8 seconds later. The fee was therefore booked only
 * when the customer's browser made it back to the invoice.
 *
 * This looks again and runs the same recorder. The payment is already in the
 * ledger by then, so the one thing a later call can add is the fee
 * (book_stripe_fee, once per charge). It is bounded, it is best effort, and it
 * never changes the payment. Call it from `after()` so the caller's response
 * has already gone out.
 */
export async function bookFeeWhenReady(
  stripe: Stripe,
  session: Stripe.Checkout.Session,
  waitsMs: readonly number[] = FEE_LATER_WAITS_MS,
): Promise<boolean> {
  for (const ms of waitsMs) {
    await new Promise((resolve) => setTimeout(resolve, ms))
    try {
      const again = await recordCheckoutSession(stripe, session)
      if (again.ok && again.feeKnown) return true
    } catch {
      // The payment is recorded either way; only the fee row is at stake.
    }
  }
  return false
}
