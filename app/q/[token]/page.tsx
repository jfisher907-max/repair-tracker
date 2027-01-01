'use client'

import { use, useCallback, useEffect, useState } from 'react'
import DocView, { type DocData } from '@/components/DocView'
import { BRAND_NAME } from '@/lib/brand'
import { useDocumentTitle } from '@/lib/title'
import { formatCents } from '@/lib/money'
import { supabase } from '@/lib/supabase'
import { depositForRule } from '@/lib/billing'
import {
  CHECKOUT_NOT_OPENED,
  OPEN_LIMIT_MS,
  asSentence,
  fetchJsonWithLimit,
  leaveForCheckout,
  returnWords,
  useCheckoutReturn,
  usePageRestored,
} from '@/lib/checkout-return'
import { checkoutHeaders, useCardOffer } from '@/lib/card-offer'
import { CARD_MIN_CENTS } from '@/lib/card-tip'
import { isLinkToken } from '@/lib/link-token'
import CardTestNote from '@/components/public/CardTestNote'
import SharedPhotos from '@/components/public/SharedPhotos'
import { PAPER, lineOf, marksOf, type ServiceLine } from '@/lib/service-line'
import type { DepositKind, DocLine } from '@/lib/types'

type PublicQuoteLine = DocLine & { id: string; declined: boolean }

interface PublicQuote {
  quote_number: string
  status: string
  title: string
  description: string | null
  quote_date: string
  valid_until: string | null
  customer_name: string
  vehicle_label: string
  labor_hours: number
  labor_rate_cents: number
  tax_rate_bp: number
  lines: PublicQuoteLine[]
  /** The deposit rule (so the figure can follow the tick-list while deciding). */
  deposit_kind: DepositKind
  deposit_value: number | null
  /** Frozen at approval; a projection before it. */
  deposit_cents: number | null
  /** What is still owed on the deposit, counting every payment since approval. */
  deposit_outstanding_cents: number
  /** False until the shop has put a vehicle on the quote (a deposit books a job). */
  deposit_payable: boolean
  approved_at: string | null
  business: { name: string; phone: string; address: string; email: string }
  /** Which paper (0055): Estimate for a car, Quote for an aircraft. Absent
   *  before that migration: automotive. */
  service_line?: ServiceLine
  /** Aviation with an aircraft attached: its tail and serial number. */
  aircraft?: { registration: string | null; serial_number: string | null } | null
  /** AOG / Nights & weekends (0065); false off aviation. Absent before 0065. */
  aog?: boolean
  after_hours?: boolean
}

/** A first read that fails is tried again by itself: how often, how far apart. */
const READ_AGAIN_TIMES = 5
const READ_AGAIN_MS = 3000
/** How long the page waits for the shop's server to take an approval or a
 *  decline before it says the answer could not be sent. */
const RESPOND_LIMIT_MS = 30000

/**
 * PUBLIC page — no login. The unguessable token in the URL is the only key,
 * and the backing RPC returns customer-safe fields only. This is what the
 * customer opens when the owner texts them a quote. With several line items
 * they can untick the ones they don't want — "do the brakes, skip the flush"
 * in one visit instead of a rebuild-and-resend.
 */
export default function PublicQuotePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params)
  /** null = still reading; 'missing' = the database says there is no such
   *  estimate; 'unreachable' = the read itself failed and nothing is on screen. */
  const [quote, setQuote] = useState<PublicQuote | null | 'missing' | 'unreachable'>(null)
  /** How many reads in a row have failed (see the retry below). */
  const [failedReads, setFailedReads] = useState(0)
  const [responding, setResponding] = useState(false)
  const [signerName, setSignerName] = useState('')
  const [consented, setConsented] = useState(false)
  const [respondError, setRespondError] = useState<string | null>(null)
  /** Line ids the customer has unticked while deciding. */
  const [unchecked, setUnchecked] = useState<Record<string, boolean>>({})
  /** 'live' for every visitor on live keys; 'test' only in the owner's own
   *  signed-in browser while the site is on Stripe's test keys. */
  const cardOffer = useCardOffer()
  const cardEnabled = cardOffer !== 'off'
  const [paying, setPaying] = useState(false)
  const [payError, setPayError] = useState<string | null>(null)

  const load = useCallback(async () => {
    // Not a link this site ever sent (mistyped, cut off): nothing to read.
    if (!isLinkToken(token)) {
      setQuote('missing')
      return
    }
    // Fire-and-forget: stamps first-view time so the shop can tell "never
    // opened it" from "opened it and went quiet". Must never block the page.
    const marked = supabase.rpc('mark_quote_viewed', { token }).then(
      () => {},
      () => {},
    )
    const { data, error } = await supabase.rpc('get_public_quote', { token })
    if (data && !error) {
      setQuote(data as PublicQuote)
      setFailedReads(0)
      // Opening a draft marks it sent (0082), and only a sent one can be
      // approved. This read can beat that, so read it once more after it.
      if ((data as PublicQuote).status === 'draft') {
        await marked
        const again = await supabase.rpc('get_public_quote', { token })
        if (again.data && !again.error) setQuote(again.data as PublicQuote)
      }
      return
    }
    // No such estimate (the database said so): the link is not valid.
    if (!error) {
      setQuote('missing')
      return
    }
    // A read that FAILED says nothing about the estimate. One already on
    // screen stays there; with nothing on screen the page says it could not
    // load, and tries again (as on the invoice page).
    setQuote((was) => (was === null || was === 'unreachable' ? 'unreachable' : was))
    setFailedReads((n) => n + 1)
  }, [token])

  useEffect(() => {
    // load is async: its setState runs when the read comes back, not in this
    // effect's body, which is what the rule is about.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load()
  }, [load])

  // Could not load and nothing to show: read again by itself a few times.
  useEffect(() => {
    if (quote !== 'unreachable' || failedReads > READ_AGAIN_TIMES) return
    const timer = setTimeout(() => void load(), READ_AGAIN_MS)
    return () => clearTimeout(timer)
  }, [quote, failedReads, load])

  // Back from Stripe: confirm with Stripe directly, then let the figures
  // catch up. Never show "Pay deposit" again over money that already moved.
  const checkoutReturn = useCheckoutReturn({ token, kind: 'quote', flag: 'deposit', reload: load })
  // 'recorded' (instant-card success) included — anything but idle/none means
  // the deposit is moving or has moved; keep the pay button suppressed.
  const depositInFlight = checkoutReturn !== 'idle' && checkoutReturn !== 'none'
  // Swiped back from Stripe's page: the button is live again.
  usePageRestored(() => setPaying(false))

  async function payDeposit() {
    setPaying(true)
    setPayError(null)
    let refusal = CHECKOUT_NOT_OPENED
    try {
      const res = await fetchJsonWithLimit('/api/pay/session', OPEN_LIMIT_MS, {
        method: 'POST',
        headers: await checkoutHeaders(cardOffer),
        body: JSON.stringify({ quoteToken: token }),
      })
      // An answer that is not JSON (a server fault page) has no body here, and
      // is a failure too, in plain words rather than a parser's.
      const body = res.body as { url?: unknown; cs?: unknown; error?: unknown } | null
      if (res.ok && typeof body?.url === 'string' && body.url) {
        leaveForCheckout('quote', token, { url: body.url, cs: body.cs })
        return
      }
      // The server's own reason, when it gave one.
      if (typeof body?.error === 'string' && body.error) refusal = asSentence(body.error)
      // Refused because the estimate is no longer what this page shows (the
      // deposit was covered meanwhile: 409; the estimate is gone: 404): read
      // it again.
      if (res.status === 409 || res.status === 404) void load()
    } catch {
      // No answer at all (no signal, a dropped connection, or no answer in
      // time). The browser's own words for that ("Failed to fetch") are not
      // for a customer.
    }
    setPayError(refusal)
    setPaying(false)
  }

  const loaded = quote && quote !== 'missing' && quote !== 'unreachable' ? quote : null
  /** The paper's own word — Estimate (car) or Quote (aircraft) — everywhere
   *  on this page, from the tab title to the approval banner. */
  const paper = PAPER[lineOf(loaded)]
  useDocumentTitle(
    loaded ? `${paper.quote} ${loaded.quote_number} — ${loaded.business.name || BRAND_NAME}` : null,
  )

  // Neutral on purpose: which paper this is isn't known until it loads.
  if (quote === null) {
    return <div className="p-8 text-center" style={{ color: 'var(--text3)' }}>Loading…</div>
  }
  if (quote === 'missing' || quote === 'unreachable') {
    return (
      <div className="p-8 text-center" style={{ color: 'var(--text2)' }}>
        {/* Back from Stripe's page with nothing to show under it: what became
            of the deposit is still said, and said first. */}
        {depositInFlight && (
          <p className="mb-4 font-semibold" role="status">
            {returnWords(checkoutReturn, 'deposit', paper.quoteLower)}
          </p>
        )}
        {quote === 'missing'
          ? "This link isn't valid anymore. Please contact the shop."
          : failedReads > READ_AGAIN_TIMES
            ? 'We could not load this page. Please check your connection, then reload it.'
            : 'We could not load this page just now. Trying again…'}
      </div>
    )
  }

  const isSent = quote.status === 'sent'
  const labor = Math.round(Number(quote.labor_hours) * quote.labor_rate_cents)

  // While deciding, the DOCUMENT shows the full proposal and the chooser shows
  // the live selection. Once decided, the document is what was agreed to —
  // declined lines drop out of it and out of the totals.
  const docLines = isSent ? quote.lines : quote.lines.filter((l) => !l.declined)
  const docLineSum = docLines.reduce((s, l) => s + l.line_total_cents, 0)
  const docTax = Math.round(((labor + docLineSum) * quote.tax_rate_bp) / 10000)

  const keptSum = quote.lines
    .filter((l) => !unchecked[l.id])
    .reduce((s, l) => s + l.line_total_cents, 0)
  const keptTax = Math.round(((labor + keptSum) * quote.tax_rate_bp) / 10000)
  const keptTotal = labor + keptSum + keptTax
  const skippedCount = quote.lines.filter((l) => unchecked[l.id]).length
  const nothingKept = labor === 0 && keptSum === 0 && quote.lines.length > 0
  const declinedAfterDecision = quote.lines.filter((l) => l.declined)

  // While deciding, the deposit follows the tick-list (same rule the server
  // freezes at approval — mirrored, never sent up). Once approved, the frozen
  // figure is the only one that exists.
  const depositDue = isSent
    ? (depositForRule(quote.deposit_kind, quote.deposit_value, {
        lines_cents: keptSum,
        total_cents: keptTotal,
      }) ?? 0)
    : (quote.deposit_cents ?? 0)
  const depositOutstanding = quote.status === 'approved' ? quote.deposit_outstanding_cents : 0
  /** Whether the deposit still owed can be taken by card here: cards are on,
   *  the shop has finished setting the estimate up, and what is owed is not
   *  under the smallest charge a card takes. */
  const depositByCard = cardEnabled && quote.deposit_payable && depositOutstanding >= CARD_MIN_CENTS

  const doc: DocData = {
    docType: 'Quote',
    number: quote.quote_number,
    status: quote.status,
    date: quote.quote_date,
    secondaryDate: quote.valid_until,
    customerName: quote.customer_name,
    vehicleLabel: quote.vehicle_label,
    title: quote.title,
    bodyText: quote.description,
    lines: docLines,
    laborHours: Number(quote.labor_hours),
    laborRateCents: quote.labor_rate_cents,
    laborCents: labor,
    linesCents: docLineSum,
    taxRateBp: quote.tax_rate_bp,
    taxCents: docTax,
    totalCents: labor + docLineSum + docTax,
    depositCents: depositDue > 0 ? depositDue : null,
    memo: null,
    paymentInstructions: null,
    paidDate: null,
    business: quote.business,
    serviceLine: lineOf(quote),
    aircraft: quote.aircraft ?? null,
    marks: marksOf(quote),
  }

  async function respond(response: 'approved' | 'declined') {
    const verb = response === 'approved' ? 'Approve' : 'Decline'
    const detail =
      response === 'approved' && skippedCount > 0
        ? ` (leaving out ${skippedCount} item${skippedCount === 1 ? '' : 's'})`
        : ''
    const deposit =
      response === 'approved' && depositDue > 0
        ? ` A ${formatCents(depositDue)} deposit is due on approval.`
        : ''
    if (!confirm(`${verb} this ${paper.quoteLower}${detail}?${deposit}`)) return
    setResponding(true)
    // What the customer reads if the answer does not go through. It starts as
    // the words for no answer at all (no signal, a dropped connection, or no
    // answer in time): the browser's own ("Failed to fetch") are not for a
    // customer.
    let problem: string | null = 'Your answer could not be sent. Please check your connection and try again.'
    // Through the server, so the IP and browser are observed rather than
    // self-reported by the page making the claim.
    try {
      const declinedIds = loaded ? loaded.lines.filter((l) => unchecked[l.id]).map((l) => l.id) : []
      // With a time limit, so the buttons are never left on "…" for as long as
      // a stalled connection lasts. If the answer did reach the server and
      // only its reply was lost, sending it again is answered 409, and the
      // page reads the estimate again (below).
      const res = await fetchJsonWithLimit('/api/quote/respond', RESPOND_LIMIT_MS, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          response,
          name: signerName,
          consent: consented,
          declinedIds: response === 'approved' ? declinedIds : [],
        }),
      })
      // An answer that is not JSON (a server fault page) has no body here, and
      // is a failure too, in plain words rather than a parser's.
      const body = res.body as { error?: unknown } | null
      if (res.ok) {
        problem = null
        await load()
      } else if (res.status === 409) {
        // Already answered or expired. The route says "estimate"; this page
        // says its own word. Read it again: when the first answer did go
        // through and only its reply was lost, the page then shows it as
        // approved (with its deposit) instead of an approve form that can
        // only refuse.
        problem = `This ${paper.quoteLower} is no longer open.`
        await load()
      } else {
        problem =
          typeof body?.error === 'string' && body.error
            ? asSentence(body.error)
            : 'Something went wrong. Please try again, or contact the shop.'
      }
    } catch {
      // No answer at all: the words above.
    }
    setRespondError(problem)
    setResponding(false)
  }

  return (
    <div className="min-h-dvh" style={{ background: '#e9ebef' }}>
      {isSent && (
        <div
          className="no-print sticky top-0 z-10 flex flex-col items-center gap-2 px-4 py-3"
          style={{ background: '#0b0e13' }}
        >
          {quote.lines.length >= 2 && (
            <div className="w-full max-w-sm space-y-1">
              <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: '#8b94a7' }}>
                Untick anything you&apos;d like to skip for now
              </p>
              {quote.lines.map((l) => (
                <label
                  key={l.id}
                  className="flex min-h-[44px] items-center justify-between gap-2 rounded-md px-2 py-2 text-sm"
                  style={{
                    background: unchecked[l.id] ? 'transparent' : '#1a202c',
                    color: unchecked[l.id] ? '#8b94a7' : '#e9ebef',
                    textDecoration: unchecked[l.id] ? 'line-through' : 'none',
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={!unchecked[l.id]}
                      onChange={(e) =>
                        setUnchecked((prev) => ({ ...prev, [l.id]: !e.target.checked }))
                      }
                    />
                    <span className="truncate">{l.description}</span>
                  </span>
                  <span className="money flex-none">{formatCents(l.line_total_cents)}</span>
                </label>
              ))}
              <p className="text-right text-sm" style={{ color: '#e9ebef' }}>
                Your total:{' '}
                <b className="money">{formatCents(keptTotal)}</b>
                {skippedCount > 0 && (
                  <span className="text-xs" style={{ color: '#8b94a7' }}>
                    {' '}
                    ({skippedCount} item{skippedCount === 1 ? '' : 's'} skipped)
                  </span>
                )}
              </p>
            </div>
          )}
          {depositDue > 0 && (
            <p className="w-full max-w-sm text-sm" style={{ color: '#f7dca4' }}>
              A <b className="money">{formatCents(depositDue)}</b> deposit is due when you approve
              {cardEnabled && quote.deposit_payable
                ? ' — you can pay it by card right after.'
                : ' — the shop will arrange it with you.'}
            </p>
          )}
          <input
            className="input w-full max-w-sm"
            placeholder="Type your name to approve"
            aria-label="Your name"
            value={signerName}
            onChange={(e) => setSignerName(e.target.value)}
          />
          <label
            className="flex w-full max-w-sm items-start gap-2 text-xs"
            style={{ color: '#aeb6c4' }}
          >
            <input
              type="checkbox"
              className="mt-0.5"
              checked={consented}
              onChange={(e) => setConsented(e.target.checked)}
            />
            <span>
              I authorize {quote.business.name || 'the shop'} to perform the selected work at the
              price shown
              {depositDue > 0 && (
                <>
                  , with a <b className="money">{formatCents(depositDue)}</b> deposit due on approval
                </>
              )}
              , and I agree to approve it electronically.
            </span>
          </label>
          <div className="flex items-center gap-3">
            <button
              className="btn btn-primary"
              disabled={responding || signerName.trim().length < 2 || !consented || nothingKept}
              onClick={() => respond('approved')}
            >
              {responding
                ? 'Sending…'
                : skippedCount > 0
                  ? `✓ Approve ${formatCents(keptTotal)}`
                  : `✓ Approve ${paper.quoteLower}`}
            </button>
            <button className="btn" disabled={responding} onClick={() => respond('declined')}>
              Decline all
            </button>
          </div>
          {nothingKept && (
            <span className="text-xs" style={{ color: '#f58e8b' }}>
              Everything is unticked — there&apos;s nothing left to approve.
            </span>
          )}
          {respondError && (
            <span className="text-xs" style={{ color: '#f58e8b' }}>{respondError}</span>
          )}
        </div>
      )}
      {(quote.status === 'approved' || quote.status === 'declined') && (
        <div
          className="no-print px-4 py-3 text-center font-semibold"
          style={{
            background: quote.status === 'approved' ? 'rgba(76,217,123,0.16)' : 'rgba(239,111,108,0.14)',
            color: quote.status === 'approved' ? '#0f3d24' : '#8f2018',
          }}
        >
          {quote.status === 'approved'
            ? `✓ You approved this ${paper.quoteLower} — the shop has been notified.`
            : `This ${paper.quoteLower} was declined.`}
          {quote.status === 'approved' && declinedAfterDecision.length > 0 && (
            <div className="mt-1 text-sm font-normal">
              Left out for now: {declinedAfterDecision.map((l) => l.description).join(', ')}
            </div>
          )}
        </div>
      )}
      {quote.status === 'approved' && (depositDue > 0 || depositInFlight) && (
        <div className="no-print mx-auto max-w-2xl px-4 pb-2 pt-3">
          <div className="card space-y-2">
            <span className="label !mb-0">Deposit</span>
            {depositInFlight && (depositOutstanding > 0 || depositDue <= 0) ? (
              <p className="text-sm" style={{ color: 'var(--green)' }}>
                {returnWords(checkoutReturn, 'deposit', paper.quoteLower)}
              </p>
            ) : depositOutstanding <= 0 ? (
              <p className="text-sm" style={{ color: 'var(--green)' }}>
                ✓ Deposit of <b className="money">{formatCents(depositDue)}</b>{' '}received — thank you.
                We&apos;ll get your parts ordered and get you scheduled.
              </p>
            ) : (
              <>
                <p className="text-sm">
                  Deposit due: <b className="money">{formatCents(depositOutstanding)}</b>
                  {depositOutstanding < depositDue && (
                    <span style={{ color: 'var(--text3)' }}> (of {formatCents(depositDue)})</span>
                  )}
                </p>
                {/* Above the button, not under it in small print: it is the
                    answer to "was I charged?", read before paying again. */}
                {checkoutReturn === 'none' && (
                  <p
                    className="rounded-lg border px-3 py-2 text-sm"
                    role="status"
                    style={{ borderColor: 'var(--border)', color: 'var(--text2)' }}
                  >
                    <b style={{ color: 'var(--text-heading)' }}>No charge was made.</b>
                    {depositByCard && " You can pay the deposit whenever you're ready."}
                  </p>
                )}
                {depositByCard ? (
                  <>
                    {cardOffer === 'test' && <CardTestNote paper="estimate" />}
                    <button className="btn btn-primary w-full" disabled={paying} onClick={payDeposit}>
                      {paying
                        ? 'Opening secure checkout…'
                        : `${cardOffer === 'test' ? 'Test: pay' : 'Pay'} ${formatCents(depositOutstanding)} deposit by card`}
                    </button>
                  </>
                ) : (
                  <p className="text-sm" style={{ color: 'var(--text2)' }}>
                    The shop will arrange the deposit with you
                    {quote.business.phone ? ` — ${quote.business.phone}` : ''}.
                  </p>
                )}
                {payError && <p className="text-sm" style={{ color: 'var(--red)' }}>{payError}</p>}
                {depositByCard && (
                  <p className="text-xs" style={{ color: 'var(--text3)' }}>
                    Secure checkout by Stripe. Card details never touch this site.
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      )}
      <SharedPhotos token={token} kind="quote" title="What we found" />
      <DocView doc={doc} />
    </div>
  )
}
