import type Stripe from 'stripe'
import { tipFromMetadata } from './card-tip'
import { formatCents } from './money'
import { ownerEmailChannel, sendOwnerEmail } from './owner-alert'
import { externalRefOf, paymentInLedger, serviceClient } from './payments-server'

/**
 * The guards around a card payment that are not the payment itself. Server
 * only: this reads the service-role key and the owner's email settings.
 *
 * Three things, each for a way money could go wrong without anyone being told:
 *   - jobBlocksPayment: a checkout is not opened for a document whose job
 *     should not take money;
 *   - expireOtherCheckouts: opening a checkout closes the earlier ones for the
 *     same document, and so does recording a payment on one, so a customer
 *     cannot pay the same bill on two of them;
 *   - the owner's emails: a payment Stripe took that could not be written to
 *     the job, and a payment that was written but landed somewhere odd.
 *
 * Every one of them is best effort and none can fail a payment: the recorder
 * (lib/payments-server) stays the only thing that decides what is written.
 */

/** The document a checkout is for, as the session's own metadata names it. */
export type CardDoc = { kind: 'invoice' | 'quote'; token: string }

export function cardDocOf(metadata: Stripe.Metadata | null | undefined): CardDoc | null {
  // Lower case, as the session route writes it and as it asks for it.
  if (metadata?.quote_token) return { kind: 'quote', token: metadata.quote_token.toLowerCase() }
  if (metadata?.invoice_token) return { kind: 'invoice', token: metadata.invoice_token.toLowerCase() }
  return null
}

const said = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * Whether the document's JOB is one that should not take a card payment.
 *
 * The customer's read of the document (get_public_invoice, get_public_quote)
 * does not look at the job, so two cases get past it:
 *   - the job was deleted. Its invoice link still opens, and a payment would
 *     land on a job that totals and reports leave out;
 *   - an estimate for extra work on a job that has since been finished, not
 *     yet moved to its own job. Extra work after a job is finished is a new
 *     job (owner's rule, 2026-11-30), and until the owner taps "Start a new
 *     job" a deposit would land on the finished one and count toward its
 *     invoice.
 *
 * Returns false when it cannot look (no service key, or the read failed): the
 * checks the route has already made on the document itself still stand.
 */
export async function jobBlocksPayment(doc: CardDoc): Promise<boolean> {
  const supabase = serviceClient()
  if (!supabase) return false
  try {
    const { data: row, error } = await supabase
      .from(doc.kind === 'quote' ? 'quotes' : 'invoices')
      .select(doc.kind === 'quote' ? 'job_id, applied_at' : 'job_id')
      .eq('public_token', doc.token)
      .maybeSingle()
    if (error) throw new Error(error.message)
    const found = row as { job_id?: string | null; applied_at?: string | null } | null
    // An estimate with no job yet becomes its own new job when the deposit lands.
    if (!found?.job_id) return false
    const { data: job, error: jobError } = await supabase
      .from('jobs')
      .select('stage, deleted_at')
      .eq('id', found.job_id)
      .maybeSingle()
    if (jobError) throw new Error(jobError.message)
    const j = job as { stage?: string | null; deleted_at?: string | null } | null
    if (!j) return false
    if (j.deleted_at) return true
    return doc.kind === 'quote' && j.stage === 'done' && !found.applied_at
  } catch (e) {
    console.error(`[card] could not check the job behind a ${doc.kind}: ${said(e)}`)
    return false
  }
}

/**
 * Close every other open checkout for the same document.
 *
 * A checkout stays payable for an hour or more after it is opened. A customer
 * who backs out to change the tip, or two people holding the same link, would
 * otherwise leave an earlier one open that can still be paid after the bill has
 * been settled on a later one. The session just opened (`keepId`) is left
 * alone, which is also what a repeat tap gets back.
 *
 * Runs after the answer has gone to the customer. Returns how many it closed.
 */
export async function expireOtherCheckouts(stripe: Stripe, keepId: string, doc: CardDoc): Promise<number> {
  let closed = 0
  try {
    const open = await stripe.checkout.sessions.list({ status: 'open', limit: 100 })
    for (const other of open.data) {
      if (other.id === keepId) continue
      const theirs = cardDocOf(other.metadata)
      if (!theirs || theirs.kind !== doc.kind || theirs.token !== doc.token) continue
      try {
        await stripe.checkout.sessions.expire(other.id)
        closed += 1
      } catch (e) {
        // Paid or expired in the meantime: Stripe refuses, and that is fine.
        console.error(`[card] could not close an earlier checkout: ${said(e)}`)
      }
    }
  } catch (e) {
    console.error(`[card] could not list open checkouts: ${said(e)}`)
  }
  return closed
}

/** "$62.50 on INV-033 (includes a $10.00 tip)" or "$52.50 deposit on Q022". */
function whatWasPaid(session: Stripe.Checkout.Session): { short: string; long: string } {
  const amount = typeof session.amount_total === 'number' ? formatCents(session.amount_total) : 'An amount'
  if (session.metadata?.quote_token) {
    const number = session.metadata.quote_number || 'an estimate'
    return { short: `deposit on ${number}, ${amount}`, long: `${amount} deposit on ${number}` }
  }
  const number = session.metadata?.invoice_number || 'an invoice'
  const tip = tipFromMetadata(session.metadata) ?? 0
  return {
    short: `${number}, ${amount}`,
    long: `${amount} on ${number}${tip > 0 ? ` (includes a ${formatCents(tip)} tip)` : ''}`,
  }
}

async function emailOwner(subject: string, text: string): Promise<boolean> {
  const channel = ownerEmailChannel()
  if (!channel) {
    console.error(`[card] no owner email is set up, so this was not sent: ${subject}`)
    return false
  }
  return (await sendOwnerEmail('card email', channel, subject, text)).ok
}

/**
 * Stripe took the money and the ledger write was refused. Stripe keeps sending
 * its report for about three days and each one is tried again, so most causes
 * clear themselves; the owner is told every time one fails, because a payment
 * that never posts is otherwise silent.
 */
export async function alertNotRecorded(session: Stripe.Checkout.Session, reason: string): Promise<boolean> {
  const paid = whatWasPaid(session)
  return emailOwner(
    `Card payment NOT recorded: ${paid.short}`,
    [
      'Stripe took a card payment and the app could not write it to the job.',
      '',
      `Paid: ${paid.long}`,
      `Stripe reference: ${externalRefOf(session)}`,
      `Why it was not written: ${reason}`,
      '',
      'Stripe sends its report again for about three days, and the app tries again each time. You get this email each time a try fails.',
      '',
      'What to do: open the job and look for the payment. If it is there, a later try worked and nothing more is needed. If it is still missing tomorrow, it will not fix itself. Get the cause fixed before entering the payment by hand: a hand entry and a late retry together would post it twice.',
    ].join('\n'),
  )
}

/**
 * Stripe shows the charge refunded or disputed, so the recorder would not
 * write it (lib/payments-server). When the payment is already on the job that
 * is the ordinary end of a refund and nothing is said. When it is NOT, money
 * may have been kept that the job never showed: a payment that could not be
 * written at first, then refunded in part or disputed before a later try. The
 * recorder will never write it now, so the owner is told, once: Stripe gets a
 * 200 for this report and does not send it again.
 */
export async function alertTakenBack(session: Stripe.Checkout.Session): Promise<boolean> {
  const onJob = await paymentInLedger(externalRefOf(session))
  if (onJob === true) return false
  const paid = whatWasPaid(session)
  return emailOwner(
    `Card payment refunded or disputed before it was recorded: ${paid.short}`,
    [
      onJob === false
        ? 'Stripe shows this card payment as refunded or disputed, in whole or in part, and the app had not written it to the job.'
        : 'Stripe shows this card payment as refunded or disputed, in whole or in part, and the app could not check whether it is on the job.',
      'The app does not write a payment once Stripe shows it taken back, so it will not appear by itself.',
      '',
      `Paid: ${paid.long}`,
      `Stripe reference: ${externalRefOf(session)}`,
      '',
      'What to do: open the payment in Stripe and see what was kept. If any of it was kept and the job does not show it, add that amount to the job by hand as a card payment. If all of it went back, nothing more is needed.',
    ].join('\n'),
  )
}

/**
 * What about a recorded payment needs the owner's eye, in his words. Empty for
 * an ordinary payment, and empty when it cannot look.
 */
export async function cardPaymentConcerns(session: Stripe.Checkout.Session): Promise<string[]> {
  const doc = cardDocOf(session.metadata)
  const supabase = serviceClient()
  if (!doc || !supabase) return []
  const concerns: string[] = []
  try {
    const { data: paymentRow } = await supabase
      .from('payments')
      .select('note, job_id')
      .eq('external_ref', externalRefOf(session))
      .maybeSingle()
    const payment = paymentRow as { note?: string | null; job_id?: string | null } | null
    // The recorders write what was off into the note, in brackets: a voided
    // invoice, a deposit already covered, an estimate changed mid-checkout.
    if (payment?.note && payment.note.includes('(')) {
      concerns.push(`The note on the payment reads: "${payment.note}".`)
    }
    if (payment?.job_id) {
      const { data: jobRow } = await supabase
        .from('jobs')
        .select('job_number, deleted_at')
        .eq('id', payment.job_id)
        .maybeSingle()
      const job = jobRow as { job_number?: string | null; deleted_at?: string | null } | null
      if (job?.deleted_at) {
        concerns.push(
          `${job.job_number ?? 'The job'} is a deleted job, so this payment is left out of your totals and reports. Restore the job in Settings, or refund the payment in Stripe.`,
        )
      }
    }
    if (doc.kind === 'invoice') {
      // The same read the customer's page makes, so "over" here is the figure
      // the page itself would show.
      const { data } = await supabase.rpc('get_public_invoice', { token: doc.token })
      const invoice = data as { total_cents?: number; amount_paid_cents?: number } | null
      const over = invoice ? (invoice.amount_paid_cents ?? 0) - (invoice.total_cents ?? 0) : 0
      if (over > 0) {
        concerns.push(
          `The invoice is now paid ${formatCents(over)} over its total. If the customer paid twice, refund that amount in Stripe, then delete the extra payment on the job.`,
        )
      }
    }
  } catch (e) {
    console.error(`[card] could not look a recorded payment over: ${said(e)}`)
  }
  return concerns
}

/** Tell the owner about a recorded payment that needs a look. Silent for an ordinary one. */
export async function alertIfOdd(session: Stripe.Checkout.Session): Promise<boolean> {
  const concerns = await cardPaymentConcerns(session)
  if (concerns.length === 0) return false
  const paid = whatWasPaid(session)
  return emailOwner(
    `Card payment needs a look: ${paid.short}`,
    [
      'A card payment was recorded, and something about it needs your eye.',
      '',
      `Paid: ${paid.long}`,
      `Stripe reference: ${externalRefOf(session)}`,
      '',
      ...concerns.map((c) => `- ${c}`),
      '',
      'The payment is in the app as Stripe reported it. Nothing was changed or refunded for you.',
    ].join('\n'),
  )
}
