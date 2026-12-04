import type Stripe from 'stripe'
import { after } from 'next/server'
import { alertIfOdd, alertNotRecorded } from '@/lib/card-guard'
import { bookFeeWhenReady, externalRefOf, recordCheckoutSession, stripeClient } from '@/lib/payments-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
/** Room for the later look at Stripe's fee (bookFeeWhenReady), which runs
 *  after the response has gone out: about 8 seconds of waiting, at most. */
export const maxDuration = 30

/**
 * Stripe webhook — records what actually settled.
 *
 * The page that sends a customer to Checkout never records anything: a
 * customer could simply not pay, or close the tab mid-flow. Money is recorded
 * here (and by the landing page's reconciliation, which shares the same
 * idempotent recorder) from Stripe's signed report of what settled.
 *
 * Subscribe the endpoint to BOTH events: completed covers cards, which settle
 * instantly; async_payment_succeeded covers any delayed method should one
 * ever be enabled on the account.
 */
const HANDLED = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded'])

export async function POST(request: Request) {
  const stripe = stripeClient()
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  if (!stripe || !secret) {
    return Response.json({ error: 'webhook not configured' }, { status: 501 })
  }

  const signature = request.headers.get('stripe-signature')
  if (!signature) return Response.json({ error: 'unsigned' }, { status: 400 })

  // Raw body: the signature covers the exact bytes Stripe sent.
  const raw = await request.text()
  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(raw, signature, secret)
  } catch (e) {
    // A bad signature means it did not come from Stripe. Never act on it.
    return Response.json(
      { error: `signature check failed: ${e instanceof Error ? e.message : 'unknown'}` },
      { status: 400 },
    )
  }

  if (!HANDLED.has(event.type)) {
    return Response.json({ received: true, ignored: event.type })
  }

  const session = event.data.object as Stripe.Checkout.Session
  if (session.payment_status !== 'paid') {
    // completed-but-unpaid = a delayed method still processing; the
    // async_payment_succeeded event will follow when it settles.
    return Response.json({ received: true, ignored: 'not paid yet' })
  }

  const result = await recordCheckoutSession(stripe, session)
  if (!result.ok) {
    console.error(`[card] webhook could not record ${externalRefOf(session)}: ${result.error}`)
    // Stripe took this money and the job does not show it. The owner is told
    // from here and only from here: this route is the one only Stripe can
    // reach, so nobody else can make it send email.
    if (result.retry) after(() => alertNotRecorded(session, result.error))
    // 500 makes Stripe retry (for days, with backoff) rather than dropping
    // a real payment on the floor — e.g. until the service-role key exists.
    return Response.json({ error: result.error }, { status: result.retry ? 500 : 200 })
  }
  // Recorded. If it landed somewhere that needs the owner's eye (the invoice
  // was already paid, or voided, or its job is deleted), he gets an email.
  // Looked at on every delivery, not only the first write: the customer's
  // return page often records the payment before this report arrives.
  after(() => alertIfOdd(session))
  // Stripe rarely has its fee worked out this early. Look again once this
  // answer is on its way: Stripe gets its 200 at once either way, and a
  // customer who never comes back to the invoice no longer costs the fee row.
  if (!result.feeKnown) after(() => bookFeeWhenReady(stripe, session))
  return Response.json({ received: true, duplicate: result.duplicate, flagged: result.flagged === true })
}
