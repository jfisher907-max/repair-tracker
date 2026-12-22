'use client'

import DocBrand from '@/components/DocBrand'
import { formatCents, formatMiles } from '@/lib/money'
import { formatDate } from '@/lib/date'
import { formatTaxRate } from '@/lib/billing'
import {
  CONDITION_LABEL,
  PAPER,
  REPAIR_ACT_NOTICE,
  SERVICE_MARK_LABEL,
  aircraftMeta,
  needsPartConditions,
  printsRepairActNotice,
  serviceMarkText,
  type AircraftSnapshot,
  type ServiceLine,
  type ServiceMarks,
} from '@/lib/service-line'
import type { AuthorizationEntry, DocLine } from '@/lib/types'
import { isNoChargeReason, noChargeLineLabel, type NoChargeReason } from '@/lib/no-charge'

export interface DocData {
  docType: 'Quote' | 'Invoice'
  number: string
  status: string
  date: string
  /** Quote: valid-until. Invoice: due date. */
  secondaryDate: string | null
  customerName: string
  vehicleLabel: string
  title: string
  bodyText: string | null
  lines: DocLine[]
  laborHours: number
  laborRateCents: number
  laborCents: number
  linesCents: number
  taxRateBp: number
  taxCents: number
  totalCents: number
  memo: string | null
  paymentInstructions: string | null
  paidDate: string | null
  /** Partial payments received so far (invoices) — renders Paid / Balance due rows. */
  paidCents?: number
  /** Quote: deposit due on approval (the resolved figure). */
  depositCents?: number | null
  /** Invoice: the approvals behind the bill, frozen with it (AS 45.45.170(d)). */
  authorizations?: AuthorizationEntry[]
  business: { name: string; phone: string; address: string; email: string }
  /** Which paper this is (AVN-3). REQUIRED on purpose: a caller that forgot it
   *  would send car paper for an aircraft, so tsc names every caller. */
  serviceLine: ServiceLine
  /** Aviation: the aircraft's serial number and, on an invoice, its frozen
   *  airframe hours — printed after the dates. The tail is in vehicleLabel. */
  aircraft?: Partial<AircraftSnapshot> | null
  /** Car invoice: the odometer reading frozen with it (0078), printed after
   *  the dates as "Odometer". Null or absent prints nothing. */
  odometerMiles?: number | null
  /** Aviation: AOG / Nights & weekends (0065), printed as one "Service" item
   *  when either is set. Ignored on car paper. */
  marks?: Partial<ServiceMarks> | null
  /** Invoice: a no-charge job's frozen amount and reason (0081). The paper
   *  prints no money but the $0.00 Total (lib/no-charge): parts with no
   *  prices and no Parts row, labor as hours only, a "No charge (reason)" line
   *  with no amount, and the card says No charge. The frozen amount itself
   *  never prints. Absent / null on every other invoice. */
  noChargeCents?: number | null
  noChargeReason?: NoChargeReason | string | null
}

const METHOD_LABEL: Record<string, string> = {
  online: 'online',
  phone: 'by phone',
  in_person: 'in person',
  text: 'by text',
  // An estimate approved, or an OK past it given, by replying to an email.
  email: 'by email',
}

/** AS 45.45.170(d) wants the date AND the time of an OK — in shop time. */
function formatWhen(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('en-US', {
    timeZone: 'America/Anchorage',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/**
 * The customer-facing quote/invoice document ("Bold Brand" template).
 * Shared by the owner's print pages and the public token pages, so both
 * always render identically. Charge basis only — costs and profit never
 * appear here.
 */
export default function DocView({ doc }: { doc: DocData }) {
  const isQuote = doc.docType === 'Quote'
  /** Every word that differs between car and aircraft paper (lib/service-line). */
  const paper = PAPER[doc.serviceLine]
  /** The word the customer reads. Internally it is a quote (quotes table,
   *  Q-numbers, "Jobs & Quotes"); on a car customer's paper it is an ESTIMATE —
   *  what AS 45.45 calls a written estimate, and what the footer below
   *  already says it is. Aircraft paper says QUOTE: that statute covers motor
   *  vehicles only (AVN-3). The number (Q008) is unchanged either way. */
  const docLabel = isQuote ? paper.quote : 'Invoice'
  /** AS 45.45.190's New / Used / Rebuilt / Reconditioned — car paper only. */
  const partTags = needsPartConditions(doc.serviceLine)
  const aircraftRows = doc.serviceLine === 'aviation' ? aircraftMeta(doc.aircraft) : []
  /** The car's reading as the customer's inspection report prints it ("56,870 mi"). */
  const odometer =
    doc.serviceLine !== 'aviation' && doc.odometerMiles != null ? `${formatMiles(doc.odometerMiles)} mi` : null
  /** "AOG", "Nights & weekends" or both — aircraft paper with a marker only,
   *  so car paper and unmarked aircraft paper render exactly as before 0065. */
  const serviceMark = doc.serviceLine === 'aviation' ? serviceMarkText(doc.marks) : null
  /** A no-charge invoice (0081): nothing is owed, ever, so no balance and no tax. */
  const noCharge = !isQuote && isNoChargeReason(doc.noChargeReason)
  /** The owner, 2026-12-21: a free invoice lists the parts "just no prices
   *  attached to the parts", and labor as hours with no rate or amount. */
  const showLinePrices = !noCharge && (doc.lines.length > 1 || doc.lines.some((l) => Number(l.qty) !== 1))

  const paid = doc.paidCents ?? 0
  /** Dates inside the due-card sub line wrap as a unit, never mid-date.
   *  String.fromCharCode(160), never a literal non-breaking space: the
   *  literal was flattened to an ordinary space once already, which left
   *  this replacing a space with a space and quietly doing nothing. */
  const nbsp = (s: string) => s.replace(/ /g, String.fromCharCode(160))
  const isSettled = !isQuote && (doc.paidDate != null || (paid > 0 && paid >= doc.totalCents))
  const isVoid = doc.status === 'void'
  const balanceCents = Math.max(0, doc.totalCents - paid)
  const trail = !isQuote ? (doc.authorizations ?? []) : []

  // The charcoal card carries the one number that matters: what the
  // customer owes (invoice), what the work will run (quote), or PAID.
  const card = isVoid
    ? null
    : noCharge
      ? { settled: true, label: 'No charge', sub: 'nothing to pay', amount: 0 }
      : isQuote
      ? {
          settled: false,
          label: paper.quotedTotal,
          sub: doc.secondaryDate ? `valid until ${nbsp(formatDate(doc.secondaryDate))}` : null,
          amount: doc.totalCents,
        }
      : isSettled
        ? {
            settled: true,
            label: 'Paid in full',
            sub: doc.paidDate ? `received ${nbsp(formatDate(doc.paidDate))}` : null,
            amount: doc.totalCents,
          }
        : {
            settled: false,
            label: 'Balance due',
            sub: doc.secondaryDate ? `by ${nbsp(formatDate(doc.secondaryDate))}` : null,
            amount: balanceCents,
          }

  return (
    <div className="doc-root">
      <DocBrand
        business={doc.business}
        docType={docLabel}
        docRef={doc.number}
        // A sent no-charge invoice is settled at $0 (status paid): "paid" would
        // say money came in.
        badge={noCharge && (doc.status === 'sent' || doc.status === 'paid') ? 'no charge' : doc.status}
      />

      <div className="doc-body">
        <dl className="doc-meta">
          <div>
            <dt>{isQuote ? 'Prepared for' : 'Billed to'}</dt>
            <dd>{doc.customerName}</dd>
          </div>
          {doc.vehicleLabel && (
            <div>
              <dt>{paper.asset}</dt>
              <dd>{doc.vehicleLabel}</dd>
            </div>
          )}
          <div>
            <dt>{isQuote ? paper.quoteDate : 'Issue date'}</dt>
            <dd>{formatDate(doc.date)}</dd>
          </div>
          {/* Nothing falls due on a no-charge invoice (0081). */}
          {doc.secondaryDate && !noCharge && (
            <div>
              <dt>{isQuote ? 'Valid until' : 'Due date'}</dt>
              <dd>{formatDate(doc.secondaryDate)}</dd>
            </div>
          )}
          {/* Aircraft: serial number, and the airframe hours frozen with the
              invoice. They wrap into the same 4-column grid (2 on a phone). */}
          {aircraftRows.map((r) => (
            <div key={r.label}>
              <dt>{r.label}</dt>
              <dd>{r.value}</dd>
            </div>
          ))}
          {/* Car: the odometer reading frozen with the invoice, in the same grid. */}
          {odometer && (
            <div>
              <dt>Odometer</dt>
              <dd>{odometer}</dd>
            </div>
          )}
          {serviceMark && (
            <div>
              <dt>{SERVICE_MARK_LABEL}</dt>
              <dd>{serviceMark}</dd>
            </div>
          )}
        </dl>

        <div className="doc-job">
          <h2>{doc.title}</h2>
          {doc.bodyText && <p>{doc.bodyText}</p>}
        </div>

        {doc.lines.length > 0 && (
          <table className="doc-table">
            <thead>
              <tr>
                <th>Description</th>
                <th className="doc-n">Qty</th>
                {showLinePrices && (
                  <>
                    <th className="doc-n">Unit</th>
                    <th className="doc-n">Amount</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {doc.lines.map((l, i) => (
                <tr key={i}>
                  <td className="doc-desc">
                    {l.description}
                    {/* AS 45.45.190: each part replaced is identified as new,
                        used, rebuilt or reconditioned. Its own small word —
                        never appended to the description text. */}
                    {partTags && l.condition && <span className="doc-cond">{CONDITION_LABEL[l.condition]}</span>}
                  </td>
                  <td className="doc-n doc-dim">{Number(l.qty)}</td>
                  {showLinePrices && (
                    <>
                      <td className="doc-n doc-dim">{formatCents(l.unit_charge_cents)}</td>
                      <td className="doc-n">{formatCents(l.line_total_cents)}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <div className="doc-settle">
          {doc.memo && (
            <div className="doc-memo">
              <span className="doc-memo-label">Notes</span>
              <p>{doc.memo}</p>
            </div>
          )}
          <div className="doc-totals">
            {/* A free invoice's parts carry no prices, so no Parts row either. */}
            {doc.linesCents !== 0 && !noCharge && (
              <div className="doc-trow">
                <span className="doc-tl">Parts</span>
                <span className="doc-tv">{formatCents(doc.linesCents)}</span>
              </div>
            )}
            {(doc.laborCents !== 0 || (noCharge && doc.laborHours > 0)) && (
              <div className="doc-trow">
                <span className="doc-tl">
                  Labor
                  {/* A free invoice shows the hours only: no rate, no amount. */}
                  {doc.laborHours > 0 &&
                    (noCharge ? (
                      <> · {Number(doc.laborHours)} hr</>
                    ) : (
                      <> · {Number(doc.laborHours)} hr @ {formatCents(doc.laborRateCents)}/hr</>
                    ))}
                </span>
                {!noCharge && <span className="doc-tv">{formatCents(doc.laborCents)}</span>}
              </div>
            )}
            {/* A free invoice names its reason above the $0.00 Total, no amount. */}
            {noCharge && (
              <div className="doc-trow">
                <span className="doc-tl">{noChargeLineLabel(doc.noChargeReason as NoChargeReason)}</span>
              </div>
            )}
            {/* Nothing is sold on a no-charge invoice, so it carries no tax line. */}
            {doc.taxRateBp > 0 && !noCharge && (
              <div className="doc-trow">
                <span className="doc-tl">Sales tax ({formatTaxRate(doc.taxRateBp)})</span>
                <span className="doc-tv">{formatCents(doc.taxCents)}</span>
              </div>
            )}
            {!isQuote && (
              <div className="doc-trow doc-total">
                <span className="doc-tl">Total</span>
                <span className="doc-tv">{formatCents(doc.totalCents)}</span>
              </div>
            )}
            {!isQuote && paid > 0 && paid < doc.totalCents && (
              <div className="doc-trow doc-paid">
                <span className="doc-tl">Paid to date</span>
                <span className="doc-tv">−{formatCents(paid)}</span>
              </div>
            )}
            {card && (
              <div className={`doc-due-card${card.settled ? ' doc-settled' : ''}`}>
                <div>
                  <span className="doc-due-label">{card.label}</span>
                  {card.sub && <span className="doc-due-sub">{card.sub}</span>}
                </div>
                <div className="doc-due-amt">{formatCents(card.amount)}</div>
              </div>
            )}
            {isQuote && (doc.depositCents ?? 0) > 0 && (
              <div className="doc-trow doc-paid">
                <span className="doc-tl">Deposit due on approval</span>
                <span className="doc-tv">{formatCents(doc.depositCents ?? 0)}</span>
              </div>
            )}
          </div>
        </div>

        {trail.length > 0 && (
          <div className="doc-auth">
            <span className="doc-memo-label">Authorized</span>
            <ul>
              {trail.map((a, i) => (
                <li key={i}>
                  {formatWhen(a.at)} — {a.label}
                  {a.by_name && <> by {a.by_name}</>}
                  {a.method && (
                    <>
                      {' '}
                      ({METHOD_LABEL[a.method] ?? a.method}
                      {a.phone_called && <>, called {a.phone_called}</>})
                    </>
                  )}
                  {' · '}
                  {formatCents(a.amount_cents)} before tax
                </li>
              ))}
            </ul>
          </div>
        )}

        <footer className="doc-foot">
          {isQuote ? (
            /* Mirrors the posted notice AS 45.45.150 requires: the estimate is
               a ceiling, never exceeded without the customer's OK (AS 45.45.140
               and .170 — Alaska has no percentage grace, so the app enforces it
               and this sentence states it).

               The wording is the owner's (2026-09-13), raised to a more formal
               register. Two things it must not become. Not a bare "prices are
               subject to change": that would put a claim on a customer document
               that Alaska does not allow and the app does not do, and room for
               prices to move comes from the expiry in the meta row above, not
               from disclaiming the ceiling. And no promise that the bill may
               come in LOWER — the owner will happily bill under the estimate
               when he can, but he does not want the customer arriving expecting
               it. The ceiling is stated; the floor is not.

               Said actively rather than as a promise (his wording, 2026-09-13):
               the authorization is a requirement on the customer's side, which
               is both how AS 45.45.170 actually works and how it reads with
               most authority.

               The car sentence lives in PAPER.automotive, word for word. An
               aircraft quote makes the same promise without the word estimate
               (AVN-3, the owner's CHOICE 1 in lib/service-line). */
            <p>{paper.quoteFooter}</p>
          ) : (
            <>
              {/* The owner's words (2026-12-08): "a thank you for trusting us
                  with your business statement onto the invoices". Every
                  invoice, car or aircraft, but not a void one: nobody is being
                  thanked for a bill that was cancelled. */}
              {!isVoid && <p className="doc-thanks">Thank you for trusting us with your business.</p>}
              {/* Nothing to pay on a no-charge invoice (0081), so no "how to pay". */}
              {doc.paymentInstructions && !noCharge && (
                <p>
                  <b>Payment:</b> {doc.paymentInstructions}
                </p>
              )}
              {/* The motor-vehicle notice: never on aircraft paper. */}
              {printsRepairActNotice(doc.serviceLine) && <p className="doc-legal">{REPAIR_ACT_NOTICE}</p>}
            </>
          )}
        </footer>
      </div>
    </div>
  )
}
