'use client'

import { use, useCallback, useEffect, useRef, useState } from 'react'
import DocView, { type DocData } from '@/components/DocView'
import { formatCents } from '@/lib/money'
import { BRAND_NAME } from '@/lib/brand'
import { useDocumentTitle } from '@/lib/title'
import { supabase } from '@/lib/supabase'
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
import { CARD_MIN_CENTS, tipOfPick, type TipPick } from '@/lib/card-tip'
import { isLinkToken } from '@/lib/link-token'
import CardTestNote from '@/components/public/CardTestNote'
import SharedPhotos from '@/components/public/SharedPhotos'
import TipPicker from '@/components/public/TipPicker'
import { lineOf, marksOf, type AircraftSnapshot, type ServiceLine } from '@/lib/service-line'
import { isNoChargeReason } from '@/lib/no-charge'
import { invoiceReportName, loadInvoiceReport, type InvoiceReport } from '@/lib/invoice-report'
import type { AuthorizationEntry, DocLine } from '@/lib/types'

interface PublicInvoice {
  invoice_number: string
  status: string
  issue_date: string
  due_date: string | null
  customer_name: string
  vehicle_label: string
  job_title: string
  work_performed: string | null
  lines: DocLine[]
  labor_hours: number
  labor_rate_cents: number
  labor_cents: number
  parts_cents: number
  tax_rate_bp: number
  tax_cents: number
  total_cents: number
  amount_paid_cents: number
  memo: string | null
  paid_at: string | null
  /** The approvals behind the bill; the number called arrives masked to its
   *  last four digits (get_public_invoice, migration 0032). */
  authorizations?: AuthorizationEntry[]
  /** Which paper (0055). Absent before that migration: automotive. */
  service_line?: ServiceLine
  /** Aviation only: the three frozen aircraft keys, never the whole column. */
  aircraft?: AircraftSnapshot | null
  /** AOG / Nights & weekends (0065), frozen with the invoice; false off
   *  aviation. Absent before 0065. */
  aog?: boolean
  after_hours?: boolean
  /** The car's odometer reading frozen with the invoice (0078); null when
   *  none was recorded or on aircraft paper. Absent before 0078. */
  odometer_miles?: number | null
  /** No charge (0081): what the invoice takes off to reach $0, and the reason
   *  word it prints (courtesy / warranty / other). 0 / null on every other
   *  invoice; absent before 0081. */
  no_charge_cents?: number
  no_charge_reason?: string | null
  business: {
    name: string
    phone: string
    address: string
    email: string
    payment_instructions: string
  }
}

/** A first read that fails is tried again by itself: how often, how far apart. */
const READ_AGAIN_TIMES = 5
const READ_AGAIN_MS = 3000

/** PUBLIC invoice page — token-keyed, customer-safe fields only (see get_public_invoice). */
export default function PublicInvoicePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params)
  /** null = still reading; 'missing' = the database says there is no such
   *  invoice; 'unreachable' = the read itself failed and nothing is on screen. */
  const [invoice, setInvoice] = useState<PublicInvoice | null | 'missing' | 'unreachable'>(null)
  /** How many reads in a row have failed with nothing on screen (see below). */
  const [failedReads, setFailedReads] = useState(0)

  /** 'live' for every visitor on live keys; 'test' only in the owner's own
   *  signed-in browser while the site is on Stripe's test keys. */
  const cardOffer = useCardOffer()
  /** The tip the customer chose. Starts on none and never moves by itself. */
  const [tipPick, setTipPick] = useState<TipPick>({ kind: 'none' })
  /** The tip on the payment they just came back from, to thank them for it. */
  const [tipThanks, setTipThanks] = useState<number | null>(null)
  /** The job's inspection report, when it has a final, shared one (0067; lib/invoice-report). */
  const [report, setReport] = useState<InvoiceReport | null>(null)
  const [paying, setPaying] = useState(false)
  const [payError, setPayError] = useState<string | null>(null)

  /** The status as last read, for the re-read after a draft is opened. */
  const lastStatus = useRef<string | null>(null)

  // Async, and its promise is the read: the return-from-checkout hook waits
  // for it before it asks Stripe again.
  const reload = useCallback(async () => {
    // Not a link this site ever sent (mistyped, cut off): nothing to read.
    if (!isLinkToken(token)) {
      setInvoice('missing')
      return
    }
    const { data, error } = await supabase.rpc('get_public_invoice', { token })
    if (data && !error) {
      lastStatus.current = (data as PublicInvoice).status
      setInvoice(data as PublicInvoice)
      setFailedReads(0)
      return
    }
    // The database answered and there is no such invoice (a bad link, or one
    // voided since): say so.
    if (!error) {
      setInvoice('missing')
      return
    }
    // A read that FAILED says nothing about the invoice. One already on
    // screen stays there; with nothing on screen the page says it could not
    // load, and tries again (below). The page is read on a phone just back
    // from Stripe's page as often as not, and a dropped connection then must
    // not read as "this link isn't valid" to someone who has just paid.
    setInvoice((was) => (was === null || was === 'unreachable' ? 'unreachable' : was))
    setFailedReads((n) => n + 1)
  }, [token])

  useEffect(() => {
    // reload is async: its setState runs when the read comes back (or, for a
    // token that is no token, on the next tick), not in this effect's body.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload()
  }, [reload])

  // Could not load and nothing to show: read again by itself a few times.
  useEffect(() => {
    if (invoice !== 'unreachable' || failedReads > READ_AGAIN_TIMES) return
    const timer = setTimeout(() => void reload(), READ_AGAIN_MS)
    return () => clearTimeout(timer)
  }, [invoice, failedReads, reload])

  // The report link is asked for once the invoice itself has been read, not
  // at the moment the page opens: on a connection that was down just then, a
  // question asked once at the start was lost and the link never appeared.
  const invoiceRead = !!invoice && invoice !== 'missing' && invoice !== 'unreachable'
  useEffect(() => {
    if (!invoiceRead) return
    // Fire-and-forget: tells the shop the link was opened (0077), so it can
    // tell "never opened it" from "opened it and went quiet". Once the
    // invoice is on screen, never in its way. The shop's own visits, signed
    // in, are not counted (the database skips them).
    supabase.rpc('log_invoice_opened', { token }).then(
      () => {
        // Opening a draft marks it sent (0082): read it again, so the
        // customer's own copy does not go on saying "draft".
        if (lastStatus.current === 'draft') void reload()
      },
      () => {},
    )
    void loadInvoiceReport(token).then(setReport)
  }, [token, invoiceRead, reload])

  // Back from Checkout: confirm with Stripe directly (the webhook can land
  // a beat after the customer does), then let the balance catch up. While
  // that is in flight the pay button stays hidden — never offer a second
  // charge over money that already moved.
  const checkoutReturn = useCheckoutReturn({ token, kind: 'invoice', flag: 'paid', reload, onTip: setTipThanks })
  // Anything other than idle (never came back) or none (backed out / not
  // confirmed) means money is moving or has moved — 'recorded' included, which
  // is the normal instant-card outcome. Keep the pay button hidden throughout.
  const paymentInFlight = checkoutReturn !== 'idle' && checkoutReturn !== 'none'
  // Swiped back from Stripe's page: the button is live again, not left on
  // "Opening secure checkout…".
  usePageRestored(() => setPaying(false))

  // The tip as it would be charged, or why the typed amount cannot be.
  const tip = tipOfPick(tipPick)
  const tipCents = tip.ok ? tip.cents : 0

  async function payByCard() {
    if (!tip.ok) return
    setPaying(true)
    setPayError(null)
    let refusal = CHECKOUT_NOT_OPENED
    try {
      const res = await fetchJsonWithLimit('/api/pay/session', OPEN_LIMIT_MS, {
        method: 'POST',
        headers: await checkoutHeaders(cardOffer),
        // The bill's amount is never sent: the server reads it from the
        // invoice. The tip is the one figure that is the customer's to name.
        body: JSON.stringify(tipCents > 0 ? { token, tipCents } : { token }),
      })
      // An answer that is not JSON (a server fault page) has no body here, and
      // is a failure too, in plain words rather than a parser's.
      const body = res.body as { url?: unknown; cs?: unknown; error?: unknown } | null
      if (res.ok && typeof body?.url === 'string' && body.url) {
        leaveForCheckout('invoice', token, { url: body.url, cs: body.cs })
        return
      }
      // The server's own reason, when it gave one.
      if (typeof body?.error === 'string' && body.error) refusal = asSentence(body.error)
      // Refused because the invoice is no longer what this page shows (paid
      // meanwhile, or the balance moved: 409; voided meanwhile, which the
      // server reads as no such invoice: 404). Read it again, so the page
      // stops offering what the server will not do.
      if (res.status === 409 || res.status === 404) void reload()
    } catch {
      // No answer at all (no signal, a dropped connection, or no answer in
      // time). The browser's own words for that ("Failed to fetch") are not
      // for a customer.
    }
    setPayError(refusal)
    setPaying(false)
  }


  const loaded = invoice && invoice !== 'missing' && invoice !== 'unreachable' ? invoice : null
  useDocumentTitle(
    loaded ? `Invoice ${loaded.invoice_number} — ${loaded.business.name || BRAND_NAME}` : null,
  )

  if (invoice === null) {
    return <div className="p-8 text-center" style={{ color: 'var(--text3)' }}>Loading invoice…</div>
  }
  if (invoice === 'missing' || invoice === 'unreachable') {
    return (
      <div className="p-8 text-center" style={{ color: 'var(--text2)' }}>
        {/* Back from Stripe's page with no invoice to show under it: what
            became of the payment is still said, and said first. */}
        {paymentInFlight && (
          <p className="mb-4 font-semibold" role="status">
            {returnWords(checkoutReturn, 'payment', 'invoice')}
          </p>
        )}
        {invoice === 'missing'
          ? "This invoice link isn't valid anymore. Please contact the shop."
          : failedReads > READ_AGAIN_TIMES
            ? 'We could not load this invoice. Please check your connection, then reload this page.'
            : 'We could not load this invoice just now. Trying again…'}
      </div>
    )
  }

  /** A no-charge invoice (0081): nothing to pay, ever. */
  const noCharge = isNoChargeReason(invoice.no_charge_reason)
  const balanceCents = noCharge ? 0 : Math.max(0, invoice.total_cents - (invoice.amount_paid_cents ?? 0))
  /** Whether a card button belongs on this invoice at all. */
  const payable =
    !noCharge && invoice.status !== 'paid' && invoice.status !== 'void' && balanceCents >= CARD_MIN_CENTS

  const doc: DocData = {
    docType: 'Invoice',
    number: invoice.invoice_number,
    status: invoice.status,
    date: invoice.issue_date,
    secondaryDate: invoice.due_date,
    customerName: invoice.customer_name,
    vehicleLabel: invoice.vehicle_label,
    title: invoice.job_title,
    bodyText: invoice.work_performed,
    lines: invoice.lines,
    laborHours: Number(invoice.labor_hours),
    laborRateCents: invoice.labor_rate_cents,
    laborCents: invoice.labor_cents,
    linesCents: invoice.parts_cents,
    taxRateBp: invoice.tax_rate_bp,
    taxCents: invoice.tax_cents,
    totalCents: invoice.total_cents,
    memo: invoice.memo,
    paymentInstructions: invoice.business.payment_instructions || null,
    paidDate: invoice.paid_at,
    paidCents: invoice.amount_paid_cents,
    authorizations: invoice.authorizations ?? [],
    business: invoice.business,
    serviceLine: lineOf(invoice),
    aircraft: invoice.aircraft ?? null,
    odometerMiles: invoice.odometer_miles ?? null,
    marks: marksOf(invoice),
    noChargeCents: invoice.no_charge_cents ?? 0,
    noChargeReason: invoice.no_charge_reason ?? null,
  }

  return (
    <div className="min-h-dvh" style={{ background: '#e9ebef' }}>
      {/* No charge (0081): the work is listed for the customer's records and
          nothing is owed, so it never says "paid". */}
      {noCharge && invoice.status !== 'void' && (
        <div
          className="no-print px-4 py-3 text-center font-semibold"
          style={{ background: 'rgba(76,217,123,0.16)', color: '#0f3d24' }}
        >
          No charge for this work. Nothing to pay.
        </div>
      )}
      {invoice.status === 'paid' && !noCharge && (
        <div
          className="no-print px-4 py-3 text-center font-semibold"
          style={{ background: 'rgba(76,217,123,0.16)', color: '#0f3d24' }}
        >
          ✓ This invoice has been paid — thank you!
          {tipThanks != null && ` Your ${formatCents(tipThanks)} tip was received too.`}
        </div>
      )}
      {paymentInFlight && invoice.status !== 'paid' && (
        <div
          className="no-print px-4 py-3 text-center font-semibold"
          style={{ background: 'rgba(92,168,222,0.14)', color: '#1f4f73' }}
        >
          {returnWords(checkoutReturn, 'payment', 'invoice')}
          {(checkoutReturn === 'paid' || checkoutReturn === 'recorded') &&
            tipThanks != null &&
            ` Your ${formatCents(tipThanks)} tip was received too.`}
        </div>
      )}
      {/* The same band "Checking on your payment…" was in, so the answer lands
          where the customer was already reading, at the same weight. */}
      {checkoutReturn === 'none' && invoice.status !== 'paid' && (
        <div
          className="no-print px-4 py-3 text-center"
          role="status"
          style={{ background: 'rgba(92,168,222,0.14)', color: '#1f4f73' }}
        >
          <span className="font-semibold">No charge was made.</span>
          {cardOffer !== 'off' && payable && " You can pay below whenever you're ready."}
        </div>
      )}
      {cardOffer !== 'off' && !paymentInFlight && payable && (
        <div className="no-print flex flex-col items-center gap-3 px-4 py-4" style={{ background: '#0b0e13' }}>
          {cardOffer === 'test' && <CardTestNote paper="invoice" />}
          <TipPicker pick={tipPick} onPick={setTipPick} error={tip.ok ? null : tip.error} disabled={paying} />
          <button
            className="btn btn-primary w-full max-w-sm !min-h-[48px] text-base"
            disabled={paying || !tip.ok}
            onClick={payByCard}
          >
            {paying
              ? 'Opening secure checkout…'
              : `${cardOffer === 'test' ? 'Test: pay' : 'Pay'} ${formatCents(balanceCents + tipCents)} by card`}
          </button>
          {tipCents > 0 && (
            <span className="text-xs" style={{ color: '#c9cfdb' }}>
              Invoice <b className="money">{formatCents(balanceCents)}</b> + tip{' '}
              <b className="money">{formatCents(tipCents)}</b>
            </span>
          )}
          <span className="text-xs" style={{ color: '#8b94a7' }}>
            Secure payment by card — processed by Stripe.
          </span>
          {payError && (
            <span className="text-xs" style={{ color: '#f58e8b' }}>{payError}</span>
          )}
        </div>
      )}
      {/* The job's inspection report, sent with the invoice (lib/invoice-report):
          what it is and its overall line, then its own link. */}
      {report && (
        <a
          href={`/r/${report.token}`}
          className="no-print flex items-center justify-between gap-3 px-4 py-3"
          style={{ background: '#f4f5f8', color: '#1f4f73', minHeight: 56, borderBottom: '1px solid #dde1e8' }}
          aria-label={`View ${invoiceReportName(report)}`}
        >
          <span className="min-w-0">
            <span className="block font-semibold">{invoiceReportName(report)}</span>
            {report.overall && (
              <span className="block text-sm" style={{ color: '#4a5468' }}>
                {`Overall: ${report.overall}`}
              </span>
            )}
          </span>
          <span className="shrink-0 font-semibold">View the report →</span>
        </a>
      )}
      <SharedPhotos token={token} kind="invoice" title="The work" />
      <DocView doc={doc} />
    </div>
  )
}
