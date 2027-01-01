/**
 * What the customer has done with an invoice link (migration 0077), in the
 * owner's words: opened it, tapped Pay, paid.
 *
 * Owner, 2026-12-09: "I just want a way to see if the invoice has been
 * opened, payment attempt has been made or if a payment has gone through."
 *
 * The opens and Pay taps come from public.invoice_activity (owner-readable
 * only); a payment that went through is a card payment on the invoice in
 * public.payments, written by Stripe's report the moment it settles. Nothing
 * here is ever shown on a customer link.
 */
import { formatCents } from './money'

export type ActivityKind = 'opened' | 'pay_started'

/**
 * When opens and Pay taps started being written: 0077 was applied on live at
 * about 08:05 UTC on 2026-12-09, and the pages that write to it went live a
 * few minutes after; this is set just past that, so the error, if any, is on
 * the side of not saying "not opened". An invoice sent before then may well
 * have been opened with nothing to show for it, so it is never called "not
 * opened".
 */
export const ACTIVITY_RECORDED_SINCE = '2026-12-09T08:20:00Z'

/** Sent before opens were written down: no rows proves nothing. */
function sentBeforeRecording(sentAt: string | null): boolean {
  return !!sentAt && Date.parse(sentAt) < Date.parse(ACTIVITY_RECORDED_SINCE)
}

export interface InvoiceActivity {
  invoice_id: string
  kind: ActivityKind
  user_agent: string | null
  at: string
}

/** A payment as far as this needs it. */
export interface ActivityPayment {
  invoice_id: string | null
  method: string
  amount_cents: number
  created_at: string
  external_ref?: string | null
}

export interface Device {
  /** "an iPhone", "a Windows PC", … */
  label: string
  /** Looks like a mail program checking the link rather than a person. */
  checker: boolean
}

/**
 * The visitor's device, from the browser's own description of itself.
 *
 * Mail filters (a hospital system's, say) open links in an email to check
 * them, usually from a desktop Linux browser or something that calls itself a
 * bot, often within a minute of the email going. That is flagged so an open
 * from one is not read as the customer (an estimate was, 2026-11-30).
 *
 * link_open_is_person (0082) is the database's copy of this, which decides
 * whether an open marks a draft sent. Keep the two together; it is stricter in
 * one way: a browser that does not say what it is never marks anything.
 */
export function deviceOf(ua: string | null | undefined): Device {
  if (!ua) return { label: 'an unknown browser', checker: false }
  if (/bot|crawl|spider|preview|scan|headless|python|curl|wget|java\//i.test(ua)) {
    return { label: 'an automated link checker', checker: true }
  }
  if (/iPhone/.test(ua)) return { label: 'an iPhone', checker: false }
  if (/iPad/.test(ua)) return { label: 'an iPad', checker: false }
  if (/Android/.test(ua)) {
    return { label: /Mobile/.test(ua) ? 'an Android phone' : 'an Android tablet', checker: false }
  }
  if (/Windows/.test(ua)) return { label: 'a Windows PC', checker: false }
  if (/CrOS/.test(ua)) return { label: 'a Chromebook', checker: false }
  if (/Macintosh|Mac OS X/.test(ua)) return { label: 'a Mac', checker: false }
  if (/Linux|X11/.test(ua)) return { label: 'a Linux computer', checker: true }
  return { label: 'an unknown browser', checker: false }
}

/** The card payments the customer made through the link, on this invoice. */
export function cardPaymentsOn(invoiceId: string, payments: ActivityPayment[]): ActivityPayment[] {
  return payments.filter((p) => p.invoice_id === invoiceId && p.method === 'card' && !!p.external_ref)
}

/** "Dec 8, 5:20 PM", in the device's own time (the shop's, on the owner's). */
export function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

export type Tone = 'muted' | 'info' | 'wait' | 'good'

export interface ActivityLine {
  at: string
  words: string
  /** Said after the line, smaller: why it may not be the customer. */
  note?: string
  tone: Tone
}

/** Sent, opened, tapped Pay, paid: one line each, oldest first. */
export function activityLines(
  sentAt: string | null,
  rows: InvoiceActivity[],
  cardPayments: ActivityPayment[],
  /** How it was marked sent (0082). Missing = before 0082, by the old rule. */
  sentVia?: 'owner' | 'opened' | null,
): ActivityLine[] {
  const lines: ActivityLine[] = []
  // Marked by the open itself: the two share one time, so it goes after it.
  const sent: ActivityLine | null = sentAt
    ? {
        at: sentAt,
        words:
          sentVia === 'owner' ? 'Marked sent by you' : sentVia === 'opened' ? 'Marked sent, because it was opened' : 'Sent',
        tone: 'muted',
      }
    : null
  if (sent && sentVia !== 'opened') lines.push(sent)
  for (const r of rows) {
    const device = deviceOf(r.user_agent)
    if (r.kind === 'opened') {
      lines.push({
        at: r.at,
        words: `Opened on ${device.label}`,
        note: device.checker ? 'Often an email program checking the link, not the customer.' : undefined,
        tone: device.checker ? 'muted' : 'info',
      })
    } else {
      lines.push({ at: r.at, words: `Tapped Pay by card on ${device.label}`, tone: 'wait' })
    }
  }
  if (sent && sentVia === 'opened') lines.push(sent)
  for (const p of cardPayments) {
    lines.push({ at: p.created_at, words: `Paid ${formatCents(p.amount_cents)} by card`, tone: 'good' })
  }
  return lines.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

/** Where the invoice stands with the customer, in one line. */
export function activitySummary(
  status: string,
  sentAt: string | null,
  rows: InvoiceActivity[],
  cardPayments: ActivityPayment[],
): { words: string; tone: Tone } {
  if (status === 'void') return { words: 'Void: the link no longer opens', tone: 'muted' }
  if (status === 'paid') {
    return { words: cardPayments.length > 0 ? 'Paid by card' : 'Paid', tone: 'good' }
  }
  if (rows.some((r) => r.kind === 'pay_started')) {
    return { words: 'Tapped Pay, no payment yet', tone: 'wait' }
  }
  const opens = rows.filter((r) => r.kind === 'opened')
  if (opens.some((r) => !deviceOf(r.user_agent).checker)) {
    return { words: 'Opened, not paid yet', tone: 'info' }
  }
  if (opens.length > 0) {
    return { words: 'Only opened by what looks like an email program', tone: 'muted' }
  }
  if (sentBeforeRecording(sentAt)) {
    return { words: 'Sent before the app started recording opens', tone: 'muted' }
  }
  return { words: 'Not opened yet', tone: 'muted' }
}

/** The short word for the invoice list, or null when there is nothing to say. */
export function activityChip(
  status: string,
  sentAt: string | null,
  rows: InvoiceActivity[],
): { words: string; tone: Tone } | null {
  if (status === 'paid' || status === 'void') return null
  if (rows.some((r) => r.kind === 'pay_started')) return { words: 'tapped Pay', tone: 'wait' }
  if (rows.some((r) => r.kind === 'opened' && !deviceOf(r.user_agent).checker)) {
    return { words: 'opened', tone: 'info' }
  }
  if (sentAt && !sentBeforeRecording(sentAt)) return { words: 'not opened', tone: 'muted' }
  return null
}

/** Colours for each tone, from the app's own status colours. */
export const TONE_COLOR: Record<Tone, string> = {
  muted: 'var(--text3)',
  info: 'var(--status-info-fg)',
  wait: 'var(--status-wait-fg)',
  good: 'var(--green)',
}
