// What the estimate email (lib/quote-email) and the invoice email
// (lib/invoice-email) share: the greeting, the line and quantity wording, and
// the mailto: URL itself. One copy, so the two emails can't drift apart.

import { formatCents } from './money'
import type { ServiceLine } from './service-line'

/** "2" not "2.00", "1.5" not "1.50". */
export function qtyText(n: number): string {
  return String(Number(n.toFixed(2)))
}

/**
 * A car customer is a person; an aircraft customer is often an operator,
 * where "Hi Airlift," would read wrong. Jake can change it before sending.
 */
export function greetingFor(customerName: string, line: ServiceLine): string {
  const name = customerName.trim()
  return line === 'automotive' && name ? `Hi ${name.split(/\s+/)[0]},` : name ? `Hello ${name},` : 'Hello,'
}

/** " for your 2014 Subaru Outback" / " for N254AL · 2008 Learjet 45" / "". */
export function forWhatText(vehicleLabel: string, line: ServiceLine): string {
  const label = vehicleLabel.trim()
  if (!label) return ''
  return line === 'automotive' ? ` for your ${label}` : ` for ${label}`
}

/**
 * One document line: "- Oil change: $49.00" or "- Wiper blade (2 x $14.50): $29.00".
 * `tag` is a car invoice's part condition, as its own word the way the paper
 * prints it: "- Brake pads · New: $89.00".
 */
export function lineText(
  l: { description: string; qty: number; unit_charge_cents: number; line_total_cents: number },
  tag?: string | null,
): string {
  const qty = Number(l.qty)
  const what = tag ? `${l.description} · ${tag}` : l.description
  return qty === 1
    ? `- ${what}: ${formatCents(l.line_total_cents)}`
    : `- ${what} (${qtyText(qty)} x ${formatCents(l.unit_charge_cents)}): ${formatCents(l.line_total_cents)}`
}

/**
 * The same line with no price, for a no-charge invoice (lib/no-charge
 * noChargePrintedCents): "- Brake pads · New" or "- Wiper blade (qty 2)".
 */
export function lineNameText(l: { description: string; qty: number }, tag?: string | null): string {
  const qty = Number(l.qty)
  const what = tag ? `${l.description} · ${tag}` : l.description
  return qty === 1 ? `- ${what}` : `- ${what} (qty ${qtyText(qty)})`
}

/**
 * RFC 6068: percent-encoded UTF-8, CRLF line breaks. The address keeps its @
 * and + literal (both are legal there) so no mail app has to decode it.
 */
export function mailtoHref(to: string, subject: string, body: string): string {
  return (
    `mailto:${encodeURIComponent(to).replace(/%40/g, '@').replace(/%2B/g, '+')}` +
    `?subject=${encodeURIComponent(subject)}` +
    `&body=${encodeURIComponent(body.replace(/\n/g, '\r\n'))}`
  )
}

/** A Gmail address is a Google account by definition; any other may not be. */
export function isGmailAddress(address: string | null | undefined): boolean {
  return /^[^\s@]+@(gmail|googlemail)\.com$/i.test(address?.trim() ?? '')
}

/**
 * The same email as a Gmail compose window in the browser.
 *
 * A mailto: link only wakes the device's own mail app. On a computer that app
 * is often one the shop's mail was never set up in (Outlook on a new Windows
 * PC) or nothing at all, and the browser then does nothing and says nothing.
 * This address opens Gmail's own "new message" page with the To, Subject and
 * Body filled in, the way the mailto: does on a phone.
 *
 * `from` is the shop's own address. When it is a Gmail address it picks which
 * signed-in Google account writes the email (`authuser`), so an estimate does
 * not go out from a personal account that happens to be first in the browser.
 * Gmail keeps plain line breaks, so the body goes as it is.
 */
export function gmailComposeHref(to: string, subject: string, body: string, from?: string | null): string {
  const account = isGmailAddress(from) ? `authuser=${encodeURIComponent(from!.trim())}&` : ''
  return (
    `https://mail.google.com/mail/?${account}view=cm&fs=1` +
    `&to=${encodeURIComponent(to)}` +
    `&su=${encodeURIComponent(subject)}` +
    `&body=${encodeURIComponent(body)}`
  )
}

/**
 * Gmail answers a new-message address longer than about 8,190 characters with
 * a bare "Bad Request" page (measured 2026-12-01: 8,191 accepted, 8,291
 * refused). This is the longest one the app hands it, with room to spare.
 */
export const GMAIL_HREF_MAX = 7500

/**
 * The Gmail address for an email, and whether it carries the whole thing. An
 * email too long for it (a report with a long list of findings, an estimate
 * with dozens of lines) still opens Gmail with the To and Subject filled in;
 * `whole` is false so the page can say the text has to be pasted.
 */
export function gmailHandoff(
  to: string,
  subject: string,
  body: string,
  from?: string | null,
): { href: string; whole: boolean } {
  const href = gmailComposeHref(to, subject, body, from)
  if (href.length <= GMAIL_HREF_MAX) return { href, whole: true }
  return { href: gmailComposeHref(to, subject, '', from), whole: false }
}
