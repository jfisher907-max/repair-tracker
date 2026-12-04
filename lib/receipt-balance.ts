import { isCoreDescription } from './cores'
import { formatCents } from './money'

/**
 * A receipt whose printed total leaves its core deposits out.
 *
 * Found on J028 (2026-12-04): an O'Reilly Pro order confirmation prints
 * "Core: $45.00" beside each remanufactured caliper, and its summary reads
 * Parts $426.71, Savings $17.61, Total $409.10. No core is in that total. The
 * reader gives each core its own line, as it should, so the lines came to
 * exactly the two cores over and the screen called it a fault to check.
 *
 * It is not a fault, and it will happen on every such paper, so the screen
 * names the case instead. The test is exact on purpose: the lines and tax are
 * over the printed total by the core deposits to the cent, all of them. One
 * cent off, or only some of the cores, is an ordinary mismatch again.
 */

/** A row as Save will send it: rows with no description, or with a quantity
 *  that is not a count, are not sent and must not be passed in. */
export interface CountedRow {
  /** Where the row sits on the screen, so the caller can act on it. */
  index: number
  description: string
  qty: number
  /** qty x unit cost, rounded the way the total is. */
  cents: number
}

export interface CoresLeftOut {
  /** How many deposits: the quantities added up (two calipers, two cores). */
  count: number
  /** What they come to. */
  cents: number
  /** The screen rows that are those deposits. */
  rows: number[]
}

export function coresLeftOut(
  rows: CountedRow[],
  taxCents: number,
  printedTotalCents: number | null,
): CoresLeftOut | null {
  if (printedTotalCents == null) return null
  const linesCents = rows.reduce((sum, r) => sum + r.cents, 0)
  const overCents = linesCents + taxCents - printedTotalCents
  if (overCents <= 0) return null
  // A deposit is money out, and it is named the way the cores list names one
  // (lib/cores), so what this calls a deposit is what gets tracked as one after
  // Save. A core credit or return on the same ticket stays in the sum like any
  // other line.
  const cores = rows.filter((r) => r.cents > 0 && isCoreDescription(r.description))
  if (cores.length === 0) return null
  const coreCents = cores.reduce((sum, r) => sum + r.cents, 0)
  if (coreCents !== overCents) return null
  const units = cores.reduce((sum, r) => sum + r.qty, 0)
  return {
    count: Number.isInteger(units) ? units : cores.length,
    cents: coreCents,
    rows: cores.map((r) => r.index),
  }
}

/** "2 core deposits" / "1 core deposit". */
export function coreCountWords(count: number): string {
  return `${count} core deposit${count === 1 ? '' : 's'}`
}

/** What is kept on the receipt as the reason it does not balance. */
export function coresLeftOutNote(c: CoresLeftOut): string {
  const kept = c.count === 1 ? 'a deposit' : 'deposits'
  return `Printed total leaves out ${coreCountWords(c.count)} (${formatCents(c.cents)}); kept as ${kept} to get back.`
}
