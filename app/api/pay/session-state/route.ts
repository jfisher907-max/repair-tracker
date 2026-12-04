import { after } from 'next/server'
import { bookFeeWhenReady, externalRefOf, recordCheckoutSession, stripeClient } from '@/lib/payments-server'
import { tipFromMetadata } from '@/lib/card-tip'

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
  const token = url.searchParams.get('token') ?? ''
  const kind = url.searchParams.get('kind') === 'quote' ? 'quote' : 'invoice'
  if (!SESSION_ID.test(cs) || !UUID.test(token)) {
    return Response.json({ error: 'bad request' }, { status: 400 })
  }

  let session
  try {
    session = await stripe.checkout.sessions.retrieve(cs)
  } catch {
    return Response.json({ error: 'unknown session' }, { status: 404 })
  }

  const expected = kind === 'quote' ? session.metadata?.quote_token : session.metadata?.invoice_token
  if (!expected || expected !== token) {
    return Response.json({ error: 'unknown session' }, { status: 404 })
  }

  let recorded = false
  if (session.payment_status === 'paid') {
    const result = await recordCheckoutSession(stripe, session)
    recorded = result.ok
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
  }

  return Response.json({
    enabled: true,
    status: session.status,
    payment_status: session.payment_status,
    recorded,
    tip_cents: session.payment_status === 'paid' ? (tipFromMetadata(session.metadata) ?? 0) : 0,
  })
}
