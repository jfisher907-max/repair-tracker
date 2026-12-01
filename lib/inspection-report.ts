// What an inspection report says, worked out once from what the customer's
// link returns (get_public_inspection, 0067). Read by the report itself
// (app/r/[token]) and by the email that carries it (lib/inspection-email), so
// the email cannot say something the report does not.
//
// Everything here takes the PUBLIC payload, never the owner's own rows: that
// function already leaves off N/A items and blanks the cost ranges when the
// report hides them, so nothing built from it can show more than the link.

import { formatCents } from './money'
import { cleanMarks, type DamageMark } from './damage-chart'
import type { InspectionPackage, MeasureKind } from './inspection-templates'
import { findings, type ItemMeasure, type Rating, type Verdict, type VehicleSnapshot } from './inspections'

/** One checklist item as the customer's link returns it. */
export interface PublicItem {
  section: string
  label: string
  rating: Rating | null
  note: string | null
  measure_kind: MeasureKind | null
  measure: ItemMeasure | null
  cost_low_cents: number | null
  cost_high_cents: number | null
}

/** A final report whose link is on, as get_public_inspection returns it. */
export interface PublicInspection {
  report_number: string
  package: InspectionPackage
  prepared_for: string | null
  seller_name: string | null
  odometer_miles: number | null
  inspected_on: string
  road_test_done: boolean | null
  road_test_reason: string | null
  recalls_note: string | null
  verdict: Verdict
  summary_note: string | null
  show_costs: boolean
  vehicle: VehicleSnapshot | null
  signed_by_name: string | null
  items: PublicItem[]
  business: { name: string; phone: string; address: string; email: string }
}

/** The numbers behind a rating: "LF 7/32 · RF 7/32", "LF 5 mm · RF 5.5 mm", the battery test. */
export function measureText(it: PublicItem): string | null {
  const m = it.measure
  if (!m) return null
  if (it.measure_kind === 'tread') {
    const parts = (['lf', 'rf', 'lr', 'rr', 'spare'] as const)
      .filter((k) => typeof m[k] === 'number')
      .map((k) => `${k === 'spare' ? 'Spare' : k.toUpperCase()} ${m[k]}/32`)
    return parts.length ? parts.join(' · ') : null
  }
  if (it.measure_kind === 'pads') {
    const parts = (['lf', 'rf', 'lr', 'rr'] as const)
      .filter((k) => typeof m[k] === 'number')
      .map((k) => `${k.toUpperCase()} ${m[k]} mm`)
    return parts.length ? parts.join(' · ') : null
  }
  if (it.measure_kind === 'battery' && m.rated_cca && m.measured_cca != null) {
    return `${m.measured_cca} CCA measured vs ${m.rated_cca} rated (${Math.round((m.measured_cca / m.rated_cca) * 100)}%)`
  }
  return null
}

/** An item's rough cost: one figure, or a low-high range. */
export function costText(it: PublicItem): string | null {
  if (it.cost_low_cents == null && it.cost_high_cents == null) return null
  if (it.cost_low_cents != null && it.cost_high_cents != null && it.cost_high_cents !== it.cost_low_cents)
    return `${formatCents(it.cost_low_cents)}–${formatCents(it.cost_high_cents)}`
  return formatCents((it.cost_low_cents ?? it.cost_high_cents)!)
}

export interface ReportSummary {
  /** The findings that print: rated, not N/A, the damage chart left out. */
  items: PublicItem[]
  /** The body damage chart, which has its own part of the report. */
  chart: PublicItem | null
  marks: DamageMark[]
  /** Brake pad life and tire life, when they were measured. */
  pads: PublicItem | null
  tread: PublicItem | null
  attention: PublicItem[]
  watch: PublicItem[]
  notChecked: PublicItem[]
  /** Rough cost to fix the attention items, low and high. */
  low: number
  high: number
  /** "2 items that need attention, 3 to watch, 1 not checked". */
  counts: string
  /** " No body damage was found." / " Body damage is marked in 2 places on the chart." / "". */
  damageLine: string
  /** The line under "Overall": the counts, then damage, rough cost and recalls where they apply. */
  sentence: string
}

export function summarizeReport(
  report: Pick<PublicInspection, 'package' | 'odometer_miles' | 'show_costs' | 'recalls_note' | 'items'>,
): ReportSummary {
  const fleet = report.package === 'fleet'
  // The damage chart is not a finding: it has its own part of the report.
  const items = findings(report.items).filter((i) => i.rating && i.rating !== 'na')
  const chart = report.items.find((i) => i.measure_kind === 'damage' && i.rating && i.rating !== 'na') ?? null
  const marks = cleanMarks(chart?.measure?.marks)
  const pads = items.find((i) => i.measure_kind === 'pads' && i.rating !== 'not_checked') ?? null
  const tread = items.find((i) => i.measure_kind === 'tread' && i.rating !== 'not_checked') ?? null
  const attention = items.filter((i) => i.rating === 'attention')
  const watch = items.filter((i) => i.rating === 'watch')
  const notChecked = items.filter((i) => i.rating === 'not_checked')
  const low = [...attention].reduce((s, i) => s + (i.cost_low_cents ?? 0), 0)
  const high = [...attention].reduce((s, i) => s + (i.cost_high_cents ?? i.cost_low_cents ?? 0), 0)
  const damageLine =
    !chart || chart.rating === 'not_checked'
      ? ''
      : marks.length === 0
        ? ' No body damage was found.'
        : ` Body damage is marked in ${marks.length} place${marks.length === 1 ? '' : 's'} on the chart.`

  const counts = [
    `${attention.length} item${attention.length === 1 ? '' : 's'} that need${attention.length === 1 ? 's' : ''} attention`,
    `${watch.length} to watch`,
    `${notChecked.length} not checked`,
  ].join(', ')

  const sentence =
    (report.odometer_miles != null
      ? `At ${report.odometer_miles.toLocaleString('en-US')} miles we found ${counts}.`
      : `We found ${counts}.`) +
    (fleet ? damageLine : '') +
    (report.show_costs && low > 0
      ? ` Rough cost to fix the attention items: ${low === high ? formatCents(low) : `${formatCents(low)}–${formatCents(high)}`}.`
      : '') +
    (report.recalls_note ? ` Open recalls: ${report.recalls_note}.` : '')

  return { items, chart, marks, pads, tread, attention, watch, notChecked, low, high, counts, damageLine, sentence }
}
