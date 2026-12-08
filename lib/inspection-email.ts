// An inspection report written out as an email: the report-side twin of the
// emailed estimate (lib/quote-email) and invoice (lib/invoice-email). Jake,
// 2026-12-01, on "Share report" at the shop computer: "it opens up gmail but
// no preview or verbiage like the quote, just a link."
//
// The same approach as the other two: the To, Subject and Body written out,
// to copy into a new email or open as a mailto: link or Gmail's own
// new-message page (components/EmailHandoff), so it leaves from the shop's
// own address and he can read or change it first.
//
// A mailto body is PLAIN TEXT, so the email is the report's headline and its
// findings in lines; the drawings (the body damage chart, the pad and tire
// gauges) and the full checklist stay on the report, which the link opens.
//
// It is built ONLY from what the customer's link itself returns
// (get_public_inspection, through lib/inspection-report), in the report's own
// words. So it can carry nothing the link does not: no N/A items, no cost
// ranges on a report that hides them, nothing from the job.

import { BRAND_NAME } from './brand'
import { formatDate } from './date'
import { markWords } from './damage-chart'
import { templateFor } from './inspection-templates'
import { RATING_LABEL, snapshotLabel, verdictLabel } from './inspections'
import { costText, measureText, summarizeReport, type PublicInspection, type PublicItem } from './inspection-report'
import { mailtoHref } from './mailto'

export interface InspectionEmailInput {
  /** What the customer's link returns for this report. */
  report: PublicInspection
  /** The job's customer: who the email is written to. Never part of the link. */
  customerName: string
  customerEmail: string | null
  /** The customer's link, /r/<token>. */
  link: string
}

export interface InspectionEmail {
  to: string
  subject: string
  body: string
  /** The mailto: URL that opens the mail app with all of the above. */
  href: string
}

/** "2011 Toyota Sienna LE, plate 32015E": a fleet knows its vehicles by plate. */
function vehicleWords(report: PublicInspection): string {
  const label = snapshotLabel(report.vehicle).trim()
  const plate = report.package === 'fleet' ? (report.vehicle?.plate ?? '').trim() : ''
  if (!label) return ''
  return plate ? `${label}, plate ${plate}` : label
}

/**
 * A pre-buy is for a person. A Vehicle Inspection is most often for a company
 * that runs the vehicle, where a first name ("Hi Airlift,") reads wrong. Jake
 * can change it before sending.
 */
function greeting(report: PublicInspection, customerName: string): string {
  const name = customerName.trim() || (report.prepared_for ?? '').trim()
  if (!name) return 'Hello,'
  return report.package === 'fleet' ? `Hello ${name},` : `Hi ${name.split(/\s+/)[0]},`
}

/** One finding, as the report's "What we found" prints it: what, the note, the numbers, the rough cost. */
function findingLines(it: PublicItem, showCosts: boolean): string[] {
  const out = [`- ${it.label}`]
  const note = it.note?.trim()
  if (note) out.push(note)
  const measured = measureText(it)
  if (measured) out.push(measured)
  const cost = showCosts ? costText(it) : null
  if (cost) out.push(`Rough cost: ${cost}`)
  return out
}

/**
 * What the share sheet puts in a text beside the link, the way "Send link"
 * does on an estimate: the paper, the vehicle, and its one-line result.
 * ASCII hyphen: an em dash would drop an SMS out of GSM-7 into UCS-2.
 */
export function inspectionShareText(report: PublicInspection): string {
  const tpl = templateFor(report.package)
  const vehicle = vehicleWords(report)
  const what = vehicle ? `${tpl.docType} for the ${vehicle}` : `${tpl.docType} ${report.report_number}`
  return `${what} - ${verdictLabel(report.package, report.verdict)}`
}

export function buildInspectionEmail(i: InspectionEmailInput): InspectionEmail {
  const r = i.report
  const tpl = templateFor(r.package)
  const fleet = r.package === 'fleet'
  const business = (r.business?.name ?? '').trim() || BRAND_NAME
  const vehicle = vehicleWords(r)
  const s = summarizeReport(r)

  const opening = fleet
    ? `Here's the ${tpl.docType.toLowerCase()} report from ${business}${vehicle ? ` for your ${vehicle}` : ''}.`
    : `Here's your ${tpl.docType.toLowerCase()} report from ${business}${vehicle ? ` for the ${vehicle}` : ''}.`

  const out: string[] = [greeting(r, i.customerName), '', opening, '']

  // The report's headline, as its top prints it.
  out.push(`${tpl.docType} ${r.report_number}`)
  out.push(`Inspected ${formatDate(r.inspected_on)}`)
  if (r.road_test_done === false) out.push(`Road test: not driven${r.road_test_reason ? ` (${r.road_test_reason})` : ''}`)
  out.push(`Overall: ${verdictLabel(r.package, r.verdict)}`)
  out.push('', s.sentence)

  const summary = r.summary_note?.trim()
  if (summary) out.push('', summary)

  // "What we found", in the report's own order: attention first, then watch.
  const group = (title: string, items: PublicItem[]) => {
    if (items.length === 0) return
    out.push('', title)
    for (const it of items) out.push('', ...findingLines(it, r.show_costs))
  }
  group(`${RATING_LABEL.attention}:`, s.attention)
  group('To watch:', s.watch)
  if (r.show_costs && [...s.attention, ...s.watch].some((it) => costText(it)))
    out.push(
      '',
      fleet
        ? 'Rough ranges for planning, not a repair estimate.'
        : 'Rough ranges for planning and negotiating, not a repair estimate.',
    )

  if (fleet) {
    // The two measurements this sheet was asked for. One that needs attention
    // or watching is already above with its numbers; a healthy one is said here.
    const fine = (
      [
        ['Brake pad life', s.pads],
        ['Tire life', s.tread],
      ] as const
    )
      .filter(([, it]) => it && it.rating === 'ok' && measureText(it))
      .map(([title, it]) => `${title}: ${measureText(it!)} (${RATING_LABEL.ok})`)
    if (fine.length) out.push('', ...fine)

    // The body damage chart's list. The drawing itself is on the report.
    if (s.chart && s.chart.rating !== 'not_checked' && s.marks.length > 0) {
      out.push('', `Body damage, numbered as on the report's chart:`)
      s.marks.forEach((m, n) => out.push(`${n + 1}. ${markWords(m)}${m.note ? ` · ${m.note}` : ''}`))
      const ack = s.chart.measure?.ack_name
      if (ack) {
        const on = s.chart.measure?.ack_at
          ? ` on ${new Date(s.chart.measure.ack_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}`
          : ''
        out.push(`Shown to and acknowledged by ${ack}${on}.`)
      }
    }
  }

  if (s.notChecked.length > 0) {
    out.push('', 'Not checked this visit:')
    for (const it of s.notChecked) out.push(`- ${it.label}${it.note?.trim() ? ` - ${it.note.trim()}` : ''}`)
  }

  out.push(
    '',
    fleet
      ? 'The full report, with the body damage chart and every item we checked, is at the link below. You can save it as a PDF from there.'
      : 'The full report, with every item we checked, is at the link below. You can save it as a PDF from there.',
    '',
    i.link,
    '',
    // The report's own closing paragraph is long; the email points at it.
    'This email is a summary. The report at the link is the full record, including what it does and does not cover.',
    '',
    'Questions? Just reply to this email.',
    '',
    'Thanks,',
    business,
  )
  const phone = (r.business?.phone ?? '').trim()
  if (phone) out.push(phone)

  const body = out.join('\n')
  const subject = `${tpl.docType} ${r.report_number} from ${business}${vehicle ? `: ${vehicle}` : ''}`
  const to = i.customerEmail?.trim() ?? ''

  return { to, subject, body, href: mailtoHref(to, subject, body) }
}
