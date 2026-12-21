/**
 * No-charge jobs (0081). The owner, 2026-12-21: "I also need a way to record
 * jobs I'm doing for free for customers and I'll need to eat the cost for
 * parts. I don't do it often but it does happen sometimes."
 *
 * A job is no-charge when jobs.no_charge_reason is set. Then:
 *  - job_totals keeps labor and parts at their normal prices, adds waived_cents
 *    (labor + parts charged), and total_charged_cents is 0; profit is minus
 *    the parts cost (lib/calc computeTotals mirrors it);
 *  - the job counts as settled: refresh_job_payment_cache / syncJobPayment set
 *    payment_status 'paid', so it is never owed and never "to invoice";
 *  - its invoice snapshot keeps the work at normal prices and freezes
 *    no_charge_cents / no_charge_reason with the rest once issued; no sales
 *    tax; once sent it settles at $0 (status 'paid');
 *  - its paper lists the parts like any invoice but with NO prices, shows the
 *    labor, and a "No charge" line takes the labor off to reach $0
 *    (noChargePrintedCents below).
 *
 * The reason prints on the customer's invoice. The note never does: it lives
 * on the job only (jobs.no_charge_note) and no public function returns it.
 */

export type NoChargeReason = 'courtesy' | 'warranty' | 'other'

export const NO_CHARGE_REASONS: NoChargeReason[] = ['courtesy', 'warranty', 'other']

/** What the owner picks from, on the job. */
export const NO_CHARGE_REASON_LABEL: Record<NoChargeReason, string> = {
  courtesy: 'Courtesy',
  warranty: 'Warranty comeback',
  other: 'Other',
}

/** A line under each choice, so the pick is never a guess. */
export const NO_CHARGE_REASON_HINT: Record<NoChargeReason, string> = {
  courtesy: 'A favor or goodwill: you chose not to charge.',
  warranty: 'Redoing or fixing your own earlier work.',
  other: 'Anything else. Say what in the note.',
}

/** What the customer's paper prints for the line that takes the bill to $0. */
export function noChargeLineLabel(reason: NoChargeReason | null | undefined): string {
  if (reason === 'courtesy') return 'No charge (courtesy)'
  if (reason === 'warranty') return 'No charge (warranty)'
  return 'No charge'
}

/**
 * What the "No charge" line takes off on a free invoice's paper. The owner,
 * 2026-12-21: "Even on no charge invoices, I still want the parts to show up
 * like they do on regular invoices, just no prices attached to the parts."
 * So the parts print with no price and there is no Parts row; the line takes
 * off only the labor the paper shows, and the rows still add to the $0.00
 * Total. The invoice's frozen no_charge_cents (labor + parts) stays the record
 * of what was given away and never prints. Used by the invoice (DocView), its
 * email and the customer report, so all three read alike.
 */
export function noChargePrintedCents(laborCents: number): number {
  return Math.max(0, laborCents)
}

export function isNoChargeReason(v: unknown): v is NoChargeReason {
  return v === 'courtesy' || v === 'warranty' || v === 'other'
}

/** The job is a no-charge job. Optional field: a row read before 0081 is not. */
export function isNoChargeJob(job: { no_charge_reason?: string | null } | null | undefined): boolean {
  return !!job && isNoChargeReason(job.no_charge_reason)
}

/** An invoice written as no-charge (its frozen snapshot says so). */
export function isNoChargeInvoice(
  inv: { no_charge_reason?: string | null; no_charge_cents?: number | null } | null | undefined,
): boolean {
  return !!inv && isNoChargeReason(inv.no_charge_reason)
}

/**
 * The word a status chip shows for an invoice. A no-charge invoice that has
 * gone out settles at $0 (status 'paid'), and "paid" would say money came in:
 * it reads "no charge" instead. A draft or a void one keeps its own word.
 */
export function invoiceStatusText(inv: {
  status: string
  no_charge_reason?: string | null
}): string {
  if (isNoChargeReason(inv.no_charge_reason) && (inv.status === 'sent' || inv.status === 'paid')) return 'no charge'
  return inv.status
}

/** The status the chip's colour comes from: a settled no-charge invoice is green like paid. */
export function invoiceChipStatus(inv: { status: string; no_charge_reason?: string | null }): string {
  return invoiceStatusText(inv) === 'no charge' ? 'paid' : inv.status
}
