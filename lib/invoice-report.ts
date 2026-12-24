// The inspection report an invoice carries. Jake, 2026-12-24: "I don't want to
// send two separate emails for an invoice and a report, they should be in the
// same line of communication."
//
// Which report: the one the customer's invoice link already pointed to (0067's
// get_invoice_inspection_token): the newest FINAL report on the invoice's job
// whose link is on, and none on a void invoice. Looked up live, so a report
// finished after the invoice still shows on its link, and turning the report's
// link off takes it off the invoice.
//
// What it says about it comes from the report's own customer link
// (get_public_inspection), never from the owner's rows: the invoice, its link
// and its email can say nothing about the report that the report's link does
// not. Both functions only read.

import { supabase } from './supabase'
import { templateFor } from './inspection-templates'
import { verdictLabel, VERDICTS, type Verdict } from './inspections'
import type { PublicInspection } from './inspection-report'

export interface InvoiceReport {
  /** The report's own link token: /r/<token>. */
  token: string
  /** "R003". Null when the report's details could not be read (the link still works). */
  number: string | null
  /** "Vehicle Inspection" / "Pre-Purchase Inspection". */
  docType: string | null
  /** The report's overall line, as its top prints it: "Needs attention now". */
  overall: string | null
}

const KNOWN_VERDICTS = new Set<string>(VERDICTS.map((v) => v.value))

/** What the invoice says about the report, from the report link's own payload. */
export function invoiceReportFrom(token: string, r: PublicInspection | null): InvoiceReport {
  if (!r) return { token, number: null, docType: null, overall: null }
  return {
    token,
    number: r.report_number?.trim() || null,
    docType: templateFor(r.package).docType,
    overall: KNOWN_VERDICTS.has(r.verdict) ? verdictLabel(r.package, r.verdict as Verdict) : null,
  }
}

/**
 * The report on the invoice whose link token is `invoiceToken`, or null when
 * there is none (or the lookup failed: the invoice goes on without it).
 */
export async function loadInvoiceReport(invoiceToken: string): Promise<InvoiceReport | null> {
  try {
    const { data: token, error } = await supabase.rpc('get_invoice_inspection_token', { token: invoiceToken })
    if (error || typeof token !== 'string') return null
    const { data: report, error: readError } = await supabase.rpc('get_public_inspection', { token })
    return invoiceReportFrom(token, readError ? null : ((report as PublicInspection | null) ?? null))
  } catch {
    return null
  }
}

/** The report's name as the invoice, its link and its email write it: "Vehicle Inspection report R003". */
export function invoiceReportName(r: InvoiceReport): string {
  if (r.docType && r.number) return `${r.docType} report ${r.number}`
  if (r.number) return `Inspection report ${r.number}`
  return 'Inspection report'
}
