import { after } from 'next/server'
import { bookFeeWhenReady, externalRefOf, recordCheckoutSession, stripeClient } from '@/lib/payments-server'
import { tipFromMetadata } from '@/lib/card-tip'
import { cardDocOf, expireOtherCheckouts } from '@/lib/card-guard'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
/** Room for the later look at Stripe's fee, as in the webhook. */
export const maxDuration = 30

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]+$/

/**
 * Public: the landing page's reconciliation after Checkout.
 *
 * Stripe's webhook can land a beat after the customer does, and a missing
 * server key can delay it for longer. Rather than show "Pay by card" again
 * over money that has already moved, the page asks Stripe directly: if the
 * session is paid, it is recorded here (same idempotent recorder as the
 * webhook, so the two can never double-post), and the page is told so.
 *
 * The session must belong to the document whose token the caller holds —
 * the session id alone (it appears in the redirect URL) opens nothing.
 * Exposes only status words and, once paid, the tip the customer themself
 * chose (so the page can thank them for it) — never the bill's amounts, never
 * keys.
 */
export async function GET(request: Request) {
  const stripe = stripeClient()
  if (!stripe) return Response.json({ enabled: false })

  const url = new URL(request.url)
  const cs = url.searchParams.get('cs') ?? ''
  // Lower case, as the checkout's own metadata carries it (see the session route).
  const token = (url.searchParams.get('token') ?? '').toLowerCase()
  const kind = url.searchParams.get('kind') === 'quote' ? 'quote' : 'invoice'
  if (!SESSION_ID.test(cs) || !UUID.test(token)) {
    return Response.json({ error: 'bad request' }, { status: 400 })
  }

  let session
  try {
    // With a time limit: the SDK's own is 80 seconds a try, longer than this
    // request may run, and the page would rather hear "could not check".
    session = await stripe.checkout.sessions.retrieve(cs, {}, { timeout: 8000, maxNetworkRetries: 1 })
  } catch (e) {
    // Only Stripe's own "no such checkout" is an answer. Anything else (Stripe
    // slow or down, a refused key) is this server failing to ASK, and the page
    // must not read that as "nothing moved" and offer to take the money again:
    // a 5xx makes it say it could not check, and keep asking.
    if (stripeSaysMissing(e)) return Response.json({ error: 'unknown session' }, { status: 404 })
    console.error(`[card] could not ask Stripe about a checkout: ${e instanceof Error ? e.message : String(e)}`)
    return Response.json({ error: 'could not check' }, { status: 502 })
  }

  const expected = kind === 'quote' ? session.metadata?.quote_token : session.metadata?.invoice_token
  if (!expected || expected.toLowerCase() !== token) {
    return Response.json({ error: 'unknown session' }, { status: 404 })
  }

  let recorded = false
  let takenBack = false
  if (session.payment_status === 'paid') {
    const result = await recordCheckoutSession(stripe, session)
    recorded = result.ok
    takenBack = !result.ok && result.takenBack === true
    // The page is told only "not recorded yet". The reason goes to the log; the
    // owner's email about it comes from the webhook, which fails the same way.
    if (!result.ok) console.error(`[card] return page could not record ${externalRefOf(session)}: ${result.error}`)
    // When this call is the FIRST to record the payment (the webhook has not
    // arrived) and Stripe had no fee yet, look again shortly. Only then: a
    // repeat visit finds the payment already there and schedules nothing, so
    // this public route cannot be made to queue work over and over.
    if (result.ok && !result.duplicate && !result.feeKnown) {
      after(() => bookFeeWhenReady(stripe, session))
    }
    // Likewise only on the first record: the bill is settled, so any other
    // checkout still open for this document is closed (as the webhook does).
    if (result.ok && !result.duplicate) {
      const doc = cardDocOf(session.metadata)
      if (doc) after(() => expireOtherCheckouts(stripe, session.id, doc))
    }
  }

  const paid = session.payment_status === 'paid' && !takenBack
  return Response.json({
    enabled: true,
    status: session.status,
    // A charge refunded or disputed afterwards is not a payment the page
    // should thank anyone for, or hold the pay button back over: the page
    // shows the document as the job's own ledger has it.
    payment_status: takenBack ? 'refunded' : session.payment_status,
    recorded,
    tip_cents: paid ? (tipFromMetadata(session.metadata) ?? 0) : 0,
  })
}

/** Stripe's own answer that there is no such checkout for this key. */
function stripeSaysMissing(e: unknown): boolean {
  const err = e as { code?: unknown; statusCode?: unknown } | null
  return err?.code === 'resource_missing' || err?.statusCode === 404
}
