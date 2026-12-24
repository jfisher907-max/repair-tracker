import { isCoreDeposit } from './cores'
import { isPassThrough } from './markup'
import type { PartLine } from './types'

// The job's three parts prices side by side: what Jake paid, what O'Reilly
// charges at the counter (walk-in), and what the customer is charged. OWNER
// ONLY: it carries his cost, so nothing here may reach a report, an invoice, an
// estimate or a public link.
//
// THE RULE: the three totals always cover the SAME parts. A walk-in price only
// exists where Jake looked one up, so a part without one is left out of all
// three and counted as missing. Setting every part's charge against only some
// parts' walk-in would show a gap that isn't there.

type Line = Pick<
  PartLine,
  | 'id'
  | 'description'
  | 'qty'
  | 'unit_cost_cents'
  | 'line_total_cents'
  | 'line_charge_total_cents'
  | 'unit_retail_cents'
  | 'quote_line_id'
  | 'substituted_from'
  | 'awaiting_cost'
  | 'on_invoice'
  | 'is_adjustment'
  | 'condition'
  | 'core_deposit_cents'
  | 'core_returned_at'
  | 'core_credited_at'
  | 'core_denied_at'
>

export interface PartsBreakdown<L extends Line = Line> {
  /** Parts on the customer's bill that a store sells: no fees, cores, returns. */
  parts: number
  /** How many of them have a walk-in price. The totals cover these alone. */
  compared: number
  cost_cents: number
  /** Null when no part has a walk-in price: then cost and charge cover every part. */
  walk_in_cents: number | null
  /** Null when the job's parts total was typed over and can't be split by part. */
  charged_cents: number | null
  /** The parts with no walk-in price, in list order. */
  missing: L[]
  /** Parts inside the totals whose cost isn't entered yet, so cost reads low. */
  awaiting: number
  /** Returned parts on the bill. Their credit is not in any of the totals. */
  returns: number
}

/** The walk-in price for one unit: the job line's own, else the estimate line it
 *  came from. Making a job from an estimate doesn't carry the price over. Not
 *  when a different part went in: that price belongs to the part quoted. */
export function walkInFor(l: Line, quoteWalkIns: Record<string, number>): number | null {
  if (l.unit_retail_cents != null && l.unit_retail_cents > 0) return l.unit_retail_cents
  if (!l.quote_line_id || l.substituted_from) return null
  const quoted = quoteWalkIns[l.quote_line_id]
  return quoted > 0 ? quoted : null
}

/** A return: the store's money back, never a part to compare. */
function isReturn(l: Line): boolean {
  return l.line_total_cents < 0 && !isPassThrough(l.description)
}

export function partsBreakdown<L extends Line>(
  lines: L[],
  opts: {
    quoteWalkIns?: Record<string, number>
    /** jobs.parts_charged_override_cents: replaces the lines' own total. */
    overrideCents?: number | null
    /** A no-charge job (0081): prices stay on the lines, the customer pays $0. */
    noCharge?: boolean
  } = {},
): PartsBreakdown<L> {
  const quoteWalkIns = opts.quoteWalkIns ?? {}
  const billed = lines.filter((l) => l.on_invoice !== false)
  const parts = billed.filter(
    (l) =>
      !l.is_adjustment &&
      l.condition !== 'not_part' &&
      !isPassThrough(l.description) &&
      !isCoreDeposit(l) &&
      !isReturn(l) &&
      // Cost nothing and isn't waiting on a cost: customer-supplied, or work
      // entered as a line. No counter price exists to look up.
      (l.unit_cost_cents !== 0 || l.awaiting_cost || walkInFor(l, quoteWalkIns) != null),
  )
  const compared = parts.filter((l) => walkInFor(l, quoteWalkIns) != null)
  const missing = parts.filter((l) => walkInFor(l, quoteWalkIns) == null)
  const inTotals = compared.length > 0 ? compared : parts

  const lineCharges = inTotals.reduce((s, l) => s + l.line_charge_total_cents, 0)
  // A parts total typed over by hand replaces every billed line at once, so it
  // can only stand beside the other two when they cover every billed line too.
  const charged = opts.noCharge
    ? 0
    : opts.overrideCents == null
      ? lineCharges
      : inTotals.length === billed.length
        ? opts.overrideCents
        : null

  return {
    parts: parts.length,
    compared: compared.length,
    cost_cents: inTotals.reduce((s, l) => s + l.line_total_cents, 0),
    walk_in_cents:
      compared.length > 0
        ? compared.reduce((s, l) => s + Math.round(Number(l.qty) * (walkInFor(l, quoteWalkIns) as number)), 0)
        : null,
    charged_cents: charged,
    missing,
    awaiting: inTotals.filter((l) => l.awaiting_cost).length,
    returns: billed.filter(isReturn).length,
  }
}
