import { createHash, randomUUID } from 'node:crypto'
import type Stripe from 'stripe'
import { after } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import {
  cardPaymentsConfigured,
  cardPaymentsOffered,
  cardPaymentsOwnerTest,
  isOwnerRequest,
  logInvoicePayStarted,
  missingConfig,
  publicBaseUrl,
  stripeClient,
} from '@/lib/payments-server'
import { expireOtherCheckouts, jobBlocksPayment, type CardDoc } from '@/lib/card-guard'
import { CARD_MIN_CENTS, TIP_LINE_DESCRIPTION, TIP_LINE_NAME, TIP_METADATA_KEY, parseTipCents } from '@/lib/card-tip'
import { PAPER, lineOf } from '@/lib/service-line'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
/** Room for the two tries at opening a checkout, as the other card routes have. */
export const maxDuration = 30

const SUPABASE_URL =
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'https://kccmalbgfekapedgvhar.supabase.co'
const SUPABASE_ANON =
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? 'sb_publishable_90jiDuHcej7FyYxnb-vP-w_DM8LYmzp'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Stripe's floor for a card charge (the pages hide the button under it too). */
const MIN_CHARGE = CARD_MIN_CENTS

/** The bucket quantum for expires_at (see below). 1800s is Stripe's floor for
 *  how far out a session may expire; the actual session lifetime lands at
 *  60–90 min because expires_at is anchored three buckets ahead. Short enough
 *  that a changed invoice/deposit can't be paid at an old figure much later. */
const SESSION_TTL_SECONDS = 30 * 60

/** How many closed checkouts in a row are followed before a key of its own is
 *  taken (see the reopen loop). Each round is two calls to Stripe. */
const MAX_REOPENS = 4

/**
 * Time limits on this route's calls to Stripe. The SDK's own is 80 seconds a
 * try, and a customer looking at "Opening secure checkout…" has gone long
 * before that. Ten seconds twice for opening, five twice for a look-up; the
 * page gives up at 25 (lib/checkout-return) and says to try again.
 */
const OPEN_CALL = { timeout: 10000, maxNetworkRetries: 1 } as const
const LOOK_UP = { timeout: 5000, maxNetworkRetries: 1 } as const

/**
 * Whether Stripe answered from its memory of an earlier, identical request
 * instead of making a new checkout. Stripe says so in a header; the age of the
 * session is the second opinion, for a client that does not hand headers over.
 */
function wasReplayed(session: Stripe.Response<Stripe.Checkout.Session>, askedAtSeconds: number): boolean {
  const headers = session.lastResponse?.headers as Record<string, unknown> | undefined
  if (String(headers?.['idempotent-replayed'] ?? '').toLowerCase() === 'true') return true
  return typeof session.created === 'number' && session.created < askedAtSeconds - 10
}

/**
 * Opens a Stripe Checkout session for ONE of:
 *   { token }       — the remaining balance on an invoice
 *   { quoteToken }  — the outstanding deposit on an approved quote
 *
 * The caller is an unauthenticated customer, so what is accepted from them
 * is the token and, on an invoice, a tip. What the DOCUMENT costs is read on
 * the server from the document itself — never sent up from the page — so a
 * tampered request cannot change what is charged for the work. The tip is the
 * one amount a customer supplies, because only they can: a whole number of
 * cents, zero or more, under a cap (lib/card-tip), and it rides as its own
 * line so it can never be mistaken for part of the bill. Redirect URLs come
 * from an allowlisted base, never from the request's Origin header.
 *
 * Customers reach this only on live keys with the pause off. On Stripe's test
 * keys it opens for the signed-in owner alone (the rehearsal, see
 * cardPaymentsOwnerTest): the page sends their sign-in, and it is checked here.
 */
export async function POST(request: Request) {
  if (!cardPaymentsConfigured()) return missingConfig()
  // True for the owner's rehearsal on test keys: the one caller who is shown
  // Stripe's own words when it refuses.
  const ownerTest = !cardPaymentsOffered()
  if (ownerTest) {
    const signedIn = cardPaymentsOwnerTest() && !!request.headers.get('authorization')
    if (!signedIn) {
      return Response.json({ error: 'card payments are not available right now' }, { status: 503 })
    }
    if (!(await isOwnerRequest(request))) {
      return Response.json(
        { error: 'Sign in to the app again on this device, then retry the test payment.' },
        { status: 401 },
      )
    }
  }
  const stripe = stripeClient()
  if (!stripe) return missingConfig()

  let token = ''
  let quoteToken = ''
  let tipRaw: unknown
  try {
    const body = await request.json()
    // Lower case from here on. The database reads a token the same in either
    // case, but the checkout's metadata keeps it as written, and both the
    // one-open-checkout guard and the return page match on that text.
    token = String(body?.token ?? '').toLowerCase()
    quoteToken = String(body?.quoteToken ?? '').toLowerCase()
    tipRaw = body?.tipCents
  } catch {
    return Response.json({ error: 'bad request' }, { status: 400 })
  }
  // Exactly one document per request.
  if ((token && quoteToken) || (!token && !quoteToken)) {
    return Response.json({ error: 'bad request' }, { status: 400 })
  }
  if ((token && !UUID.test(token)) || (quoteToken && !UUID.test(quoteToken))) {
    return Response.json({ error: 'bad request' }, { status: 400 })
  }
  // The tip: refused outright when it is not a plain amount under the cap,
  // never rounded or clamped. A deposit is money down on work not yet done,
  // so it takes none.
  const tipParsed = parseTipCents(tipRaw)
  if (!tipParsed.ok) return Response.json({ error: tipParsed.error }, { status: 400 })
  const tip = tipParsed.cents
  if (quoteToken && tip > 0) {
    return Response.json({ error: 'a deposit cannot carry a tip' }, { status: 400 })
  }

  const supabase = createClient(SUPABASE_URL, SUPABASE_ANON, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const base = publicBaseUrl(request)

  let amount: number
  let name: string
  let description: string | undefined
  let metadata: Record<string, string>
  let returnUrl: string
  let successFlag: string
  let idempotencyKey: string

  if (quoteToken) {
    const { data, error } = await supabase.rpc('get_public_quote', { token: quoteToken })
    if (error || !data) return Response.json({ error: 'estimate not found' }, { status: 404 })
    const quote = data as {
      quote_number: string
      status: string
      title: string
      deposit_cents: number | null
      deposit_outstanding_cents: number
      deposit_payable: boolean
      approved_at: string | null
      /** 0055: an aircraft's paper says Quote, and so does its checkout. */
      service_line?: string | null
    }
    // The customer's own word for the document, read from the document itself.
    const paper = PAPER[lineOf(quote)]
    if (quote.status !== 'approved') {
      return Response.json({ error: `this ${paper.quoteLower} has not been approved yet` }, { status: 409 })
    }
    if (!quote.deposit_payable) {
      return Response.json(
        { error: `the shop needs to finish setting this ${paper.quoteLower} up before a deposit can be taken` },
        { status: 409 },
      )
    }
    const outstanding = quote.deposit_outstanding_cents ?? 0
    if (outstanding <= 0) {
      return Response.json({ error: 'this deposit is already covered' }, { status: 409 })
    }
    if (outstanding < MIN_CHARGE) {
      return Response.json({ error: 'the remaining deposit is too small to pay by card' }, { status: 409 })
    }
    // The estimate's own figures are fine; its JOB may not be (lib/card-guard).
    if (await jobBlocksPayment({ kind: 'quote', token: quoteToken })) {
      return Response.json(
        { error: `the shop needs to finish setting this ${paper.quoteLower} up before a deposit can be taken` },
        { status: 409 },
      )
    }
    amount = outstanding
    name = `Deposit — ${paper.quote} ${quote.quote_number}`
    description = quote.title?.slice(0, 300) || undefined
    metadata = {
      quote_token: quoteToken,
      quote_number: quote.quote_number,
      approved_at: quote.approved_at ?? '',
    }
    returnUrl = `${base}/q/${quoteToken}`
    successFlag = 'deposit=1'
    idempotencyKey = `dep_${quoteToken}_${amount}`
  } else {
    const { data, error } = await supabase.rpc('get_public_invoice', { token })
    if (error || !data) return Response.json({ error: 'invoice not found' }, { status: 404 })
    const invoice = data as {
      invoice_number: string
      status: string
      job_title: string
      total_cents: number
      amount_paid_cents: number
    }
    // Legacy invoices settled before the payments ledger existed carry status
    // 'paid' with no ledger rows, so the status must be checked as well as the
    // balance — otherwise they look payable and could be charged twice.
    if (invoice.status === 'paid') {
      return Response.json({ error: 'this invoice is already paid' }, { status: 409 })
    }
    if (invoice.status === 'void') {
      return Response.json({ error: 'this invoice was voided' }, { status: 409 })
    }
    const balance = invoice.total_cents - (invoice.amount_paid_cents ?? 0)
    if (balance <= 0) {
      return Response.json({ error: 'this invoice is already paid' }, { status: 409 })
    }
    if (balance < MIN_CHARGE) {
      return Response.json({ error: 'balance is too small to pay by card' }, { status: 409 })
    }
    // A deleted job's invoice link still opens. It takes no card payment.
    if (await jobBlocksPayment({ kind: 'invoice', token })) {
      return Response.json(
        { error: 'This invoice cannot be paid online. Please contact the shop.' },
        { status: 409 },
      )
    }
    amount = balance
    name = `Invoice ${invoice.invoice_number}`
    description = invoice.job_title?.slice(0, 300) || undefined
    // The recorder reads the tip back from here, and only from here.
    metadata = {
      invoice_token: token,
      invoice_number: invoice.invoice_number,
      ...(tip > 0 ? { [TIP_METADATA_KEY]: String(tip) } : {}),
    }
    returnUrl = `${base}/i/${token}`
    successFlag = 'paid=1'
    idempotencyKey = `inv_${token}_${amount}_${tip}`
  }

  const successUrl = `${returnUrl}?${successFlag}&cs={CHECKOUT_SESSION_ID}`
  const cancelUrl = `${returnUrl}?canceled=1`

  // expires_at is a timestamp, so it must be a pure function of a coarse clock
  // bucket or a retry's params would differ. Anchor it THREE buckets out: at
  // the very end of a bucket the distance to (bucket+3) is still 2×TTL = 60min,
  // comfortably clear of Stripe's 30-min floor even with network/clock skew.
  const bucket = Math.floor(Date.now() / 1000 / SESSION_TTL_SECONDS)
  const expiresAt = (bucket + 3) * SESSION_TTL_SECONDS

  // Stripe rejects a reused idempotency key whose params differ at all, so the
  // key must fold in EVERYTHING that can vary within a bucket: the amount, the
  // tip (a customer who changes their tip must get a new session, not be handed
  // the one opened at the old figure), the line-item name/description (a
  // job/quote title the owner may edit), and the redirect host (publicBaseUrl
  // echoes an allowlisted Origin, so the same document opened from the custom
  // domain and the vercel.app link differ). A
  // genuine same-page double-click sends identical params → same key → Stripe
  // returns the same session; only the truly-different cases fork. The
  // metadata is in there too: an estimate approved again inside the same
  // half-hour carries a new approved_at, which is a changed param.
  const keyMaterial = JSON.stringify({ idempotencyKey, name, description, amount, tip, successUrl, cancelUrl, bucket, metadata })
  const keyStem = idempotencyKey
  idempotencyKey = `${keyStem}_${createHash('sha256').update(keyMaterial).digest('hex').slice(0, 24)}`

  try {
    const askedAt = Math.floor(Date.now() / 1000)
    // The same request each time it is sent; only the key differs (below).
    const open = (key: string) => stripe.checkout.sessions.create(
      {
        mode: 'payment',
        // Card family only (includes Apple Pay / Google Pay / Link): keeps
        // settlement synchronous, so the customer sees the result on return.
        payment_method_types: ['card'],
        // Always dollars. Stripe can otherwise offer a visitor whose phone
        // reads as abroad their own currency, and the recorder takes only USD.
        adaptive_pricing: { enabled: false },
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'usd',
              unit_amount: amount,
              product_data: { name, description },
            },
          },
          // The tip is its own line, in the words that say it is optional, so
          // Stripe's page and Stripe's receipt both show it apart from the bill.
          ...(tip > 0
            ? [
                {
                  quantity: 1,
                  price_data: {
                    currency: 'usd',
                    unit_amount: tip,
                    product_data: { name: TIP_LINE_NAME, description: TIP_LINE_DESCRIPTION },
                  },
                },
              ]
            : []),
        ],
        // The recorder trusts this, and only this, to identify the document.
        metadata,
        payment_intent_data: { metadata },
        expires_at: expiresAt,
        // {CHECKOUT_SESSION_ID} lets the landing page reconcile with Stripe
        // directly instead of waiting on the webhook.
        success_url: successUrl,
        cancel_url: cancelUrl,
      },
      { idempotencyKey: key, ...OPEN_CALL },
    )

    // A key Stripe has seen before gets back the answer it gave the FIRST time,
    // as it read then: "open", with its URL, also when that checkout has been
    // closed since. That is what a repeat tap wants. It is not what a customer
    // wants who chose no tip, went back and chose $10 (which closed the first
    // checkout, below), then went back to no tip inside the same half hour:
    // identical request, same key, and they would be handed the closed
    // checkout, with the open one closed behind them for good measure. So an
    // answer from Stripe's memory is looked up as it stands now.
    let session = await open(idempotencyKey)
    let paidAlready: string | null = null
    /** The remembered checkout could not be looked up, so whether the one
     *  handed back is the open one is not known. */
    let notLookedUp = false
    for (let hop = 0; wasReplayed(session, askedAt); hop++) {
      let now: Stripe.Checkout.Session
      try {
        now = await stripe.checkout.sessions.retrieve(session.id, {}, LOOK_UP)
      } catch (e) {
        // Could not look. Hand back what Stripe remembered, as this route did
        // before the look existed: for a repeat tap, by far the usual reason
        // for a remembered answer, that is the open checkout and it is right.
        console.error(`[card] could not look up a remembered checkout: ${e instanceof Error ? e.message : String(e)}`)
        notLookedUp = true
        break
      }
      // Still open: the repeat tap. Hand the same one back.
      if (now.status === 'open') break
      if (now.status === 'complete') {
        // Paid on that checkout, and the invoice has not caught up or this
        // request would have been refused above. No second checkout: the
        // customer goes to the return page for the one they paid, which
        // records it and says so.
        paidAlready = now.id
        break
      }
      // Closed. Open a new one under a key that follows from the closed one,
      // so two taps at once still agree on which. After a few rounds of the
      // same two choices, stop following the chain and take a key of its own.
      const link = hop < MAX_REOPENS ? `${idempotencyKey}|${now.id}` : `${idempotencyKey}|${randomUUID()}`
      idempotencyKey = `${keyStem}_${createHash('sha256').update(link).digest('hex').slice(0, 24)}`
      session = await open(idempotencyKey)
      if (hop >= MAX_REOPENS) break
    }

    const doc: CardDoc = quoteToken ? { kind: 'quote', token: quoteToken } : { kind: 'invoice', token }
    if (paidAlready) {
      const settled = paidAlready
      after(() => expireOtherCheckouts(stripe, settled, doc))
      return Response.json({ url: `${returnUrl}?${successFlag}&cs=${settled}`, cs: settled })
    }
    if (!session.url) throw new Error('Stripe returned no checkout URL')
    // One open checkout per document: close the earlier ones once the customer
    // has their answer (lib/card-guard). A repeat tap gets this same session
    // back, and it is the one left open. Not when the remembered checkout
    // could not be looked up: if it is the closed one after all, "the others"
    // would be the customer's open checkout, and nothing is closed on a guess.
    // (For the repeat tap the first tap has already closed the earlier ones.)
    const opened = session.id
    if (!notLookedUp) after(() => expireOtherCheckouts(stripe, opened, doc))
    // The owner sees on the invoice that the customer got as far as Stripe's
    // page (0077). Not the owner's own rehearsal on test keys.
    if (doc.kind === 'invoice' && !ownerTest) {
      const userAgent = request.headers.get('user-agent')
      after(() => logInvoicePayStarted(token, userAgent))
    }
    // The session id goes back with the URL (which already carries it) so the
    // page can ask what became of this checkout if the customer returns by the
    // browser's back button, which tells it nothing (lib/checkout-return).
    return Response.json({ url: session.url, cs: session.id })
  } catch (e) {
    // Stripe's own words can name a key, a permission and the account. They go
    // to the log and to the owner's rehearsal. A customer gets plain words.
    const refusal = e instanceof Error ? e.message : String(e)
    console.error(`[card] could not open a checkout: ${refusal}`)
    return Response.json(
      {
        error: ownerTest
          ? `Stripe would not open the checkout: ${refusal}`
          : 'The card checkout could not be opened. Please try again in a minute, or contact the shop.',
      },
      { status: 502 },
    )
  }
}
