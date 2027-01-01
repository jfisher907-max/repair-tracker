'use client'

import Link from 'next/link'
import { use, useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import QuoteForm from '@/components/QuoteForm'
import DocView, { type DocData } from '@/components/DocView'
import { useDocumentTitle } from '@/lib/title'
import { supabase } from '@/lib/supabase'
import { computeQuoteTotals, statusChipClass, depositForRule, depositRuleLabel, DEPOSIT_KINDS } from '@/lib/billing'
import { syncJobPayment } from '@/lib/payments'
import { formatCents } from '@/lib/money'
import { todayLocalIso } from '@/lib/date'
import { buildQuoteEmail } from '@/lib/quote-email'
import { EmailButton, EmailCard } from '@/components/EmailHandoff'
import { AskSent, MarkSentButton, MarkedSent, type SendNote } from '@/components/MarkSent'
import { PAPER, lineOf, marksOf, paperErrorWords, serviceMarkText } from '@/lib/service-line'
import { EXTRA_WORK, isJobClosedError, startsNewJob, type AddOnTarget } from '@/lib/extra-work'
import {
  vehicleLabel,
  type Customer,
  type DepositKind,
  type Quote,
  type QuoteLine,
  type Settings,
  type Vehicle,
} from '@/lib/types'

/**
 * How a decision that arrived outside the link reached the shop. 'email' is
 * for a customer who answered the emailed estimate by replying (2026-11-15)
 * rather than through the link. quote_approvals.method is free text, so this
 * list is the only place it is defined. Job OKs past the estimate are a
 * separate list (BillingCheck), held to phone / in person / text by the
 * job_authorizations_method_check constraint.
 */
type OkVia = 'phone' | 'in_person' | 'text' | 'email'

function OkViaOptions() {
  return (
    <>
      <option value="phone">By phone call</option>
      <option value="in_person">In person</option>
      <option value="text">By text message</option>
      <option value="email">By email</option>
    </>
  )
}

export default function QuoteDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const router = useRouter()
  const [quote, setQuote] = useState<Quote | null>(null)
  const [customer, setCustomer] = useState<Customer | null>(null)
  const [vehicle, setVehicle] = useState<Vehicle | null>(null)
  const [lines, setLines] = useState<QuoteLine[]>([])
  const [settings, setSettings] = useState<Settings | null>(null)
  const [editing, setEditing] = useState(false)
  const [shareMsg, setShareMsg] = useState('')
  /** The Email button was tapped: show its card (and Undo). */
  const [emailOpened, setEmailOpened] = useState(false)
  /** Asking whether a draft went out, or just marked sent by the owner
   *  (components/MarkSent), and which part of the page it belongs under. */
  const [sendNote, setSendNote] = useState<SendNote>(null)
  /** What marking it sent replaced, for Undo. */
  const beforeSent = useRef<Pick<Quote, 'sent_at' | 'sent_via'>>({ sent_at: null, sent_via: null })
  const [converting, setConverting] = useState(false)
  /** Recording a customer decision that arrived off-line (phone, in person, text). */
  const [recording, setRecording] = useState<'approved' | 'declined' | null>(null)
  const [recordName, setRecordName] = useState('')
  const [recordMethod, setRecordMethod] = useState<OkVia>('phone')
  const [recordBusy, setRecordBusy] = useState(false)
  const [lastMethod, setLastMethod] = useState<string | null>(null)
  /** Money already put down against this quote (any method), from the ledger. */
  const [depositPaid, setDepositPaid] = useState(0)
  /** Owner editing the deposit term after send/approval. */
  const [depEditing, setDepEditing] = useState(false)
  const [depKind, setDepKind] = useState<DepositKind>('none')
  const [depFixed, setDepFixed] = useState('')
  const [depName, setDepName] = useState('')
  const [depMethod, setDepMethod] = useState<OkVia>('phone')
  const [depBusy, setDepBusy] = useState(false)
  const [depMsg, setDepMsg] = useState('')
  /** Attaching a vehicle to an approved-but-vehicleless quote so it can convert. */
  const [attaching, setAttaching] = useState(false)
  const [custVehicles, setCustVehicles] = useState<Vehicle[]>([])
  const [attachId, setAttachId] = useState('')
  const [attachBusy, setAttachBusy] = useState(false)
  /** Converting: the job is booked (0043), so the panel asks for the drop-off day. */
  const [booking, setBooking] = useState(false)
  const [bookedDate, setBookedDate] = useState('')
  /** The job an add-on quote was written against, while the quote has not
   *  landed yet. A finished one sends the work to a new job (0074). */
  const [addOnJob, setAddOnJob] = useState<AddOnTarget | null>(null)
  /** Why a tap on Apply / Start a new job did not do what its label said. */
  const [landMsg, setLandMsg] = useState('')

  /** The add-on's job as it stands right now, or null if it is gone. */
  const readAddOnJob = useCallback(async (jobId: string): Promise<AddOnTarget | null> => {
    const { data, error } = await supabase
      .from('jobs')
      .select('id, job_number, stage')
      .eq('id', jobId)
      .is('deleted_at', null)
      .maybeSingle()
    if (error) throw error
    return (data as AddOnTarget | null) ?? null
  }, [])

  const load = useCallback(async () => {
    const [{ data: q }, { data: l }, { data: s }, { data: a }] = await Promise.all([
      supabase
        .from('quotes')
        .select('*, customer:customers(*), vehicle:vehicles(*)')
        .eq('id', id)
        .single(),
      supabase.from('quote_lines').select('*').eq('quote_id', id).order('created_at'),
      supabase.from('settings').select('*').single(),
      supabase
        .from('quote_approvals')
        .select('method')
        .eq('quote_id', id)
        .in('response', ['approved', 'declined'])
        .order('created_at', { ascending: false })
        .limit(1),
    ])
    setLastMethod((a as { method: string }[] | null)?.[0]?.method ?? null)
    const { data: dep } = await supabase
      .from('payments')
      .select('amount_cents')
      .eq('quote_id', id)
    setDepositPaid(((dep as { amount_cents: number }[] | null) ?? []).reduce((s, p) => s + p.amount_cents, 0))
    if (q) {
      const { customer: c, vehicle: v, ...row } = q as Quote & {
        customer: Customer | null
        vehicle: Vehicle | null
      }
      setQuote(row as Quote)
      setCustomer(c)
      setVehicle(v)
      // Only an add-on that has not landed has a decision left to make. A
      // failed read leaves it unknown: the button then says "Apply to job" and
      // the tap itself reads the job again before doing anything.
      if (row.job_id && !row.applied_at) {
        try {
          setAddOnJob(await readAddOnJob(row.job_id))
        } catch {
          setAddOnJob(null)
        }
      } else {
        setAddOnJob(null)
      }
    }
    setLines((l as QuoteLine[]) ?? [])
    setSettings(s as Settings)
  }, [id, readAddOnJob])

  useEffect(() => {
    load()
  }, [load])

  useEffect(() => {
    if (!quote) return
    setDepKind(quote.deposit_kind ?? 'none')
    setDepFixed(
      quote.deposit_kind === 'fixed' && quote.deposit_value != null
        ? String((quote.deposit_value / 100).toFixed(2))
        : '',
    )
    setDepName(customer?.name ?? '')
  }, [quote, customer])

  /** Which paper the customer gets (AVN-3): the quote's own line, which the
   *  database keeps equal to its vehicle's. */
  const line = lineOf(quote)
  const paper = PAPER[line]
  useDocumentTitle(
    // The print title is the saved PDF's filename, which goes to the
    // customer: their paper says Estimate (Quote, for an aircraft), so the
    // file does too.
    quote ? `${quote.quote_number} ${paper.quote} — ${customer?.name ?? ''}`.replace(/—\s*$/, '').trim() : null,
  )

  if (!quote) return <p style={{ color: 'var(--text3)' }}>Loading…</p>

  if (editing) {
    return (
      <div>
        <button className="btn btn-sm no-print mb-3" onClick={() => { setEditing(false); load() }}>
          ← Back to quote
        </button>
        <QuoteForm
          quote={quote}
          existingLines={lines}
          onSaved={() => {
            setEditing(false)
            load()
          }}
        />
      </div>
    )
  }

  const totals = computeQuoteTotals(quote, lines)
  const publicUrl = `${window.location.origin}/q/${quote.public_token}`
  /**
   * What the share sheet puts in the message, matching the invoice screen
   * (4d741f5). Jake, 2026-11-13: "it makes sense for the send link function to
   * show the price in the text for both estimates and invoices."
   *
   * totals.total_cents is the figure the document itself prints - the same one
   * fed to doc.totalCents below - so a customer-declined line is already out
   * of it and the message cannot disagree with the estimate it links to.
   *
   * The word stays paper.quote: "estimate" on a car, "quote" only on aircraft
   * paper. AS 45.45 is written about estimates and this app never calls a car
   * job a quote.
   *
   * ASCII hyphen, as on the invoice: an em dash would drop an SMS out of
   * GSM-7 into UCS-2 and halve the characters a segment holds.
   */
  const shareText = quote.title.trim()
    ? `${paper.quote} for ${quote.title.trim()} - ${formatCents(totals.total_cents)}`
    : `${paper.quote} ${quote.quote_number} - ${formatCents(totals.total_cents)}`

  const doc: DocData = {
    docType: 'Quote',
    number: quote.quote_number,
    status: quote.status,
    date: quote.created_at.slice(0, 10),
    secondaryDate: quote.valid_until,
    customerName: customer?.name ?? '—',
    vehicleLabel: vehicle ? vehicleLabel(vehicle) : '',
    title: quote.title,
    bodyText: quote.description,
    // The document shows what stands to be (or was) agreed — customer-declined
    // lines drop out of it, matching the approved-subset totals.
    lines: lines
      .filter((l) => !l.declined)
      .map((l) => ({
        description: l.description,
        qty: Number(l.qty),
        unit_charge_cents: l.unit_charge_cents,
        line_total_cents: l.line_total_cents,
      })),
    laborHours: Number(quote.labor_hours),
    laborRateCents: quote.labor_rate_cents,
    laborCents: totals.labor_cents,
    linesCents: totals.lines_cents,
    taxRateBp: quote.tax_rate_bp,
    taxCents: totals.tax_cents,
    totalCents: totals.total_cents,
    depositCents:
      quote.status === 'approved'
        ? (quote.deposit_cents ?? null)
        : depositForRule(quote.deposit_kind, quote.deposit_value, totals),
    memo: null,
    paymentInstructions: null,
    paidDate: null,
    business: {
      name: settings?.business_name ?? '',
      phone: settings?.business_phone ?? '',
      address: settings?.business_address ?? '',
      email: settings?.business_email ?? '',
    },
    serviceLine: line,
    // The aircraft's serial number prints after the dates; its tail is in the label.
    aircraft: line === 'aviation' && vehicle ? { serial_number: vehicle.serial_number ?? null } : null,
    // AOG / Nights & weekends (0065): the same words the customer's link prints.
    marks: marksOf(quote),
  }

  /**
   * The same estimate as an email, for customers who only use email: the To,
   * Subject and Body for Jake to copy into a new email (or open written out),
   * the way Send link fills a text. Built from `doc`, the figures the estimate itself prints, so
   * the email cannot disagree with it or show anything the link does not.
   */
  const email = buildQuoteEmail({
    status: quote.status,
    quoteNumber: quote.quote_number,
    title: quote.title,
    description: quote.description,
    validUntil: quote.valid_until,
    customerName: customer?.name ?? '',
    customerEmail: customer?.email ?? null,
    vehicleLabel: vehicle ? doc.vehicleLabel : '',
    serviceLine: line,
    marks: marksOf(quote),
    lines: doc.lines,
    linesCents: doc.linesCents,
    laborHours: doc.laborHours,
    laborRateCents: doc.laborRateCents,
    laborCents: doc.laborCents,
    taxRateBp: doc.taxRateBp,
    taxCents: doc.taxCents,
    totalCents: doc.totalCents,
    depositCents: doc.depositCents ?? null,
    businessName: doc.business.name,
    businessPhone: doc.business.phone,
    link: publicUrl,
  })

  /**
   * A decision that arrived outside the link — phone call, at the counter, a
   * text thread. State rules for verbal add-on authorization want who, when,
   * and how, plus the itemized cost; this writes all of it into the same
   * append-only log the online flow uses.
   */
  async function recordDecision() {
    if (!recording) return
    const name = recordName.trim()
    if (!name) return alert('Whose OK is this? Put a name on it.')
    setRecordBusy(true)
    try {
      // Resolve the deposit against what is actually being approved (declined
      // lines already carry their flag), same rule the online path freezes.
      const deposit =
        recording === 'approved'
          ? depositForRule(quote!.deposit_kind, quote!.deposit_value, totals)
          : null
      const snapshot = {
        quote_number: quote!.quote_number,
        title: quote!.title,
        labor_hours: quote!.labor_hours,
        labor_rate_cents: quote!.labor_rate_cents,
        tax_rate_bp: quote!.tax_rate_bp,
        lines: lines.map((l) => ({
          description: l.description,
          qty: Number(l.qty),
          unit_charge_cents: l.unit_charge_cents,
          line_total_cents: l.line_total_cents,
          declined: l.declined,
        })),
        total_cents: totals.total_cents,
        deposit_kind: quote!.deposit_kind,
        deposit_value: quote!.deposit_value,
        deposit_cents: deposit,
        response: recording,
        by_name: name,
        method: recordMethod,
        frozen_at: new Date().toISOString(),
      }
      const { error: aErr } = await supabase.from('quote_approvals').insert({
        quote_id: id,
        response: recording,
        by_name: name,
        consent: null,
        method: recordMethod,
        snapshot,
      })
      if (aErr) throw aErr
      const { error: qErr } = await supabase
        .from('quotes')
        .update({
          status: recording,
          decided_at: new Date().toISOString(),
          approved_by_name: name,
          approved_snapshot: snapshot,
          deposit_cents: deposit,
        })
        .eq('id', id)
      if (qErr) throw qErr
      setRecording(null)
      setRecordName('')
      await load()
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e))
    } finally {
      setRecordBusy(false)
    }
  }

  /** Written only while the quote still has the status this page shows: the
   *  customer can open and approve it meanwhile, and that must stand. */
  async function saveSent(patch: Partial<Quote>, from: Quote['status']) {
    const { error } = await supabase.from('quotes').update(patch).eq('id', id).eq('status', from)
    if (error) alert(paperErrorWords(error) ?? error.message)
    else await load()
  }

  /** An aircraft quote goes out only with its aircraft on it (0055 refuses
   *  the send otherwise): said before the link is shared, not after. */
  const needsAircraft = line === 'aviation' && !quote.vehicle_id

  /** The owner says the customer has it. Only this, or the customer opening
   *  the link (0082), makes a draft sent, and only a sent one can be approved
   *  from the link (respond_public_quote). */
  async function markSent() {
    if (needsAircraft) {
      alert(paperErrorWords('quote_needs_aircraft'))
      return
    }
    beforeSent.current = { sent_at: quote!.sent_at, sent_via: quote!.sent_via ?? null }
    setSendNote((was) => ({ kind: 'marked', from: was?.from ?? 'page' }))
    await saveSent(
      {
        status: 'sent',
        sent_via: 'owner',
        ...(quote!.sent_at ? {} : { sent_at: new Date().toISOString() }),
      },
      'draft',
    )
  }

  async function undoSent() {
    setSendNote(null)
    await saveSent({ status: 'draft', ...beforeSent.current }, 'sent')
  }

  async function shareLink() {
    if (needsAircraft) {
      alert(paperErrorWords('quote_needs_aircraft'))
      return
    }
    const draft = quote!.status === 'draft'
    try {
      if (navigator.share) {
        await navigator.share({
          // The customer's words: an estimate, never a "quote" (AS 45.45) —
          // except on aircraft paper, which is a quote (AVN-3).
          title: `${doc.business.name || paper.quote} ${quote!.quote_number}`,
          text: shareText,
          url: publicUrl,
        })
        if (!draft) setShareMsg('Shared ✓')
      } else {
        await navigator.clipboard.writeText(publicUrl)
        setShareMsg('Link copied — text it to the customer ✓')
      }
    } catch {
      setShareMsg('')
    }
    // Neither answer proves it reached the customer (see the invoice page),
    // so a draft asks, and stays one until told.
    if (draft) setSendNote({ kind: 'ask', from: 'page' })
    setTimeout(() => setShareMsg(''), 3000)
  }

  const firstName = customer?.name?.split(/\s+/)[0] || 'the customer'
  /** The question, or what marking it did; null once the draft is settled. */
  const sendNotice =
    sendNote?.kind === 'ask' && quote.status === 'draft' ? (
      <AskSent
        number={quote.quote_number}
        customer={firstName}
        until={
          // Sent once, then edited: its old link still opens, so an open
          // proves nothing about this version and never marks it (0082).
          quote.sent_at
            ? `You edited it after it last went out, so ${firstName} can’t approve it until you mark it as sent.`
            : `It stays a draft until you say so, or until ${firstName} opens the link.`
        }
        onYes={() => void markSent()}
        onNotYet={() => setSendNote(null)}
      />
    ) : sendNote?.kind === 'marked' && quote.sent_via === 'owner' && quote.status === 'sent' ? (
      <MarkedSent
        words={`Marked sent by you, so ${firstName} can approve it from the link.`}
        onUndo={() => void undoSent()}
      />
    ) : null

  /**
   * Add-on path: the job already exists. While it is OPEN, the approved lines
   * and labor go onto it. Once it is FINISHED, the same work starts a new job
   * instead (0074, the owner's rule): this opens the booking panel and
   * runConvert does the rest. Decided on a fresh read, never on what the page
   * showed when it loaded.
   */
  async function applyToJob() {
    setLandMsg('')
    // Fresh reads for the confirm: the customer may have responded on their
    // phone since this page loaded, changing status and declined flags. (The
    // RPC reads its own fresh copy inside the transaction regardless.)
    const [{ data: freshQuote }, { data: freshLines }, { data: job, error: jobErr }] =
      await Promise.all([
        supabase.from('quotes').select('*').eq('id', id).single(),
        supabase.from('quote_lines').select('*').eq('quote_id', id).order('created_at'),
        supabase
          .from('jobs')
          .select('id, job_number, stage, labor_hours, labor_rate_cents, work_performed')
          .eq('id', quote!.job_id!)
          .is('deleted_at', null)
          .single(),
      ])
    if (jobErr || !job) {
      alert(`Couldn't load the job this quote belongs to: ${jobErr?.message ?? 'not found'}`)
      return
    }
    const current = (freshQuote as Quote) ?? quote!
    const currentLines = (freshLines as QuoteLine[]) ?? lines
    if (current.applied_at) {
      alert('This quote was already applied.')
      await load()
      return
    }
    const target: AddOnTarget = { id: job.id, job_number: job.job_number, stage: job.stage }
    setAddOnJob(target)
    if (startsNewJob(current, target)) {
      setBookedDate(todayLocalIso())
      setBooking(true)
      return
    }
    const approved = currentLines.filter((l) => !l.declined)
    const declined = currentLines.filter((l) => l.declined)
    const hours = Number(current.labor_hours) || 0
    const rateMismatch =
      hours > 0 && job.labor_rate_cents !== current.labor_rate_cents
        ? `\n\nHeads up: the job bills at ${formatCents(job.labor_rate_cents)}/hr but this quote used ${formatCents(current.labor_rate_cents)}/hr — added hours bill at the JOB's rate.`
        : ''
    const unapproved =
      current.status !== 'approved'
        ? `\n\nThis quote is ${current.status.toUpperCase()} — the customer hasn't approved it through their link. Apply only if you have their OK some other way.`
        : ''
    if (
      !confirm(
        `Add ${approved.length} approved line${approved.length === 1 ? '' : 's'}${
          hours ? ` and ${hours} hr labor` : ''
        } to ${job.job_number}?${declined.length ? ` ${declined.length} declined line${declined.length === 1 ? '' : 's'} go to Follow-ups.` : ''}${rateMismatch}${unapproved}`,
      )
    )
      return
    setConverting(true)
    try {
      // One transaction in the database: every write lands or none does, so a
      // failed or repeated tap can never duplicate lines or labor.
      const { error } = await supabase.rpc('apply_quote_to_job', { p_quote_id: id })
      if (error) throw error
      // Added work moves the amount owed — re-derive the cached payment
      // status from the ledger (no-op for jobs without ledger entries).
      try {
        await syncJobPayment(job.id)
      } catch {}
      router.push(`/jobs/${job.id}`)
    } catch (e) {
      setConverting(false)
      // The job was marked done between the read above and the save, and the
      // database refused (0074). Nothing was added; offer the new job.
      if (isJobClosedError(e)) {
        setAddOnJob({ ...target, stage: 'done' })
        setLandMsg(EXTRA_WORK.closedMeanwhile(job.job_number))
        setBookedDate(todayLocalIso())
        setBooking(true)
        return
      }
      const message = (e as { message?: string } | null)?.message ?? String(e)
      alert(`Apply didn't finish: ${message} — nothing was added; try again.`)
    }
  }

  async function convertToJob() {
    if (!quote!.vehicle_id) {
      // A job needs a vehicle, but editing an approved quote to add one would
      // wipe the approval. The vehicle isn't part of the frozen pricing, so
      // attach it in place instead — no reset. (Opens the picker below.)
      setAttaching(true)
      setBookedDate(todayLocalIso())
      const { data } = await supabase
        .from('vehicles')
        .select('*')
        .eq('customer_id', quote!.customer_id)
        .is('deleted_at', null)
        .order('year', { ascending: false })
      // Only the quote's own kind: its paper follows the vehicle, and a quote
      // the customer already has can't change paper (0055 would refuse it).
      setCustVehicles(((data as Vehicle[]) ?? []).filter((v) => lineOf(v) === line))
      return
    }
    if (quote!.job_id) {
      if (quote!.applied_at) router.push(`/jobs/${quote!.job_id}`)
      else await applyToJob()
      return
    }
    // The job a quote turns into is SCHEDULED (0043): approved, booked, not
    // started. The panel below asks which day the car comes in; that day
    // becomes the job's date. Defaults to today; blank keeps the shop's date.
    setBookedDate(todayLocalIso())
    setBooking(true)
  }

  /**
   * Convert the quote to a job, booked for `bookedDate` (YYYY-MM-DD, or
   * blank for today). The RPC is one transaction — the job, its lines, the
   * declined-line follow-ups and the link-back land together, so a failed or
   * repeated tap can never leave a twin job behind. The RPC inserts the job
   * as SCHEDULED itself (0043 — the same body the deposit webhook calls, so
   * the two paths cannot disagree); only the booked day is written after,
   * and only when the owner picked one.
   */
  async function runConvert() {
    setConverting(true)
    setLandMsg('')
    /** An add-on whose job is finished (0074): the job that comes back must
     *  be a NEW one, never this one. */
    const from = quote!.job_id && !quote!.applied_at ? addOnJob : null
    try {
      const { data: jobId, error } = await supabase.rpc('convert_quote_to_job', { p_quote_id: id })
      if (error) throw error
      if (from && jobId === from.id) {
        // The database handed back the finished job and created nothing. Say
        // which of the three reasons it was, from fresh reads, and stay here:
        // opening the old job would look like the work had landed on it.
        const [{ data: fresh }, now] = await Promise.all([
          supabase.from('quotes').select('status, applied_at').eq('id', id).single(),
          readAddOnJob(from.id).catch(() => null),
        ])
        const status = (fresh as { status: string } | null)?.status
        setLandMsg(
          status === 'declined'
            ? EXTRA_WORK.declinedMeanwhile
            : now && now.stage !== 'done'
              ? EXTRA_WORK.reopenedMeanwhile(from.job_number)
              : EXTRA_WORK.needsUpdate(from.job_number),
        )
        setBooking(false)
        setConverting(false)
        await load()
        return
      }
      if (bookedDate) {
        const { error: dateErr } = await supabase.from('jobs').update({ date: bookedDate }).eq('id', jobId)
        if (dateErr) {
          alert(
            `The job was created but its booked date could not be set: ${dateErr.message}. Set the date on the job page.`,
          )
        }
      }
      router.push(`/jobs/${jobId}`)
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e))
      setConverting(false)
    }
  }

  /** Attach a vehicle to a vehicleless quote, then convert. Touches only
   *  vehicle_id — the approval and its snapshot are untouched. */
  async function attachVehicleAndConvert() {
    if (!attachId || attachBusy) return
    setAttachBusy(true)
    try {
      const { error } = await supabase.from('quotes').update({ vehicle_id: attachId }).eq('id', id)
      if (error) throw error
      await runConvert()
    } catch (e) {
      alert(paperErrorWords(e) ?? (e instanceof Error ? e.message : String(e)))
    } finally {
      setAttachBusy(false)
    }
  }

  /** The drop-off day input, shared by the convert and attach panels. */
  const bookedDateField = (
    <div>
      <label className="label" htmlFor="booked-date">Booked for (drop-off day)</label>
      <input
        id="booked-date"
        className="input"
        type="date"
        value={bookedDate}
        onChange={(e) => setBookedDate(e.target.value)}
      />
      <p className="mt-1 text-xs" style={{ color: 'var(--text3)' }}>
        The job starts as scheduled — not in the books until you mark it done. Leave today if
        the car is already here.
      </p>
    </div>
  )

  // Convert has no status gate in the database — the Stripe deposit webhook
  // converts headless — so the warning lives here. The approved-total check
  // counts only APPROVED quotes, so a job made from an unapproved one reads
  // as over until the customer's OK is on file.
  /** The finished job this add-on was written against, when the work will
   *  start a new job instead of landing on it (0074). Null otherwise. */
  const newJobFrom = startsNewJob(quote, addOnJob) ? addOnJob : null

  const notApprovedNote =
    quote.status !== 'approved'
      ? `This quote is ${quote.status.toUpperCase()} — the customer hasn't approved it. Record their OK on the quote first (Record approval), or the job will show as over what was approved.`
      : null

  /** Set or change the deposit term without disturbing the approval record. */
  async function saveDeposit() {
    if (depBusy) return
    setDepBusy(true)
    setDepMsg('')
    try {
      const value =
        depKind === 'percent' ? 5000 : depKind === 'fixed' ? Math.round((Number(depFixed) || 0) * 100) : null
      const { error } = await supabase.rpc('set_quote_deposit', {
        p_quote_id: id,
        p_kind: depKind,
        p_value: value,
        p_by_name: depName.trim() || null,
        p_method: quote!.status === 'approved' ? depMethod : null,
      })
      if (error) throw error
      setDepEditing(false)
      setDepMsg('Deposit updated ✓')
      await load()
      setTimeout(() => setDepMsg(''), 3000)
    } catch (e) {
      setDepMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setDepBusy(false)
    }
  }

  async function softDelete() {
    if (!confirm(`Delete quote ${quote!.quote_number}?`)) return
    const { error } = await supabase
      .from('quotes')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', id)
    if (error) alert(error.message)
    else router.push('/jobs?tab=quotes')
  }

  return (
    <div className="space-y-4">
      <div className="no-print space-y-3">
        <div className="flex items-center justify-between">
          {/* Phone: the floating back button top-left (AppShell). */}
          <Link href="/jobs?tab=quotes" className="btn btn-sm desk-only">← Quotes</Link>
          <span className="flex items-center gap-2">
            {quote.sent_at && (
              <span
                className="text-xs"
                style={{ color: quote.viewed_at ? 'var(--green)' : 'var(--text3)' }}
                title="Whether the customer has opened the quote link"
              >
                {quote.status !== 'draft' && quote.sent_via === 'owner' && 'marked sent by you · '}
                {quote.viewed_at ? (
                  `viewed ${new Date(quote.viewed_at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
                ) : (
                  'not viewed yet'
                )}
              </span>
            )}
            {!quote.job_id && (
              // Ordering parts before the job exists: the quote number is the
              // O'Reilly PO until it converts (the job number after that).
              <button
                type="button"
                className="chip"
                style={{ background: 'var(--bg3)', cursor: 'pointer' }}
                title="Copy — use it as the PO on your O'Reilly order"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(quote!.quote_number)
                    setShareMsg(`Copied ${quote!.quote_number} — use it as the PO on the O’Reilly order.`)
                    setTimeout(() => setShareMsg(''), 2500)
                  } catch {}
                }}
              >
                PO {quote.quote_number}
              </button>
            )}
            {/* Which paper the customer gets — Quote, no motor-vehicle wording. */}
            {line === 'aviation' && (
              <span className="chip" style={{ background: 'var(--bg3)', color: 'var(--accent2)' }}>
                Aircraft paperwork
              </span>
            )}
            {/* AOG / Nights & weekends (0065): carried onto the job it becomes. */}
            {line === 'aviation' && serviceMarkText(quote) && (
              <span className="chip" style={{ background: 'var(--bg3)', color: 'var(--accent2)' }}>
                {serviceMarkText(quote)}
              </span>
            )}
            <span className={statusChipClass(quote.status)}>{quote.status}</span>
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-sm btn-primary" onClick={shareLink}>Send link</button>
          {/* Opens the card below with the email in parts to copy (EmailHandoff). */}
          <EmailButton
            onTap={() => {
              if (needsAircraft) {
                alert(paperErrorWords('quote_needs_aircraft'))
                return
              }
              setEmailOpened(true)
            }}
          />
          {quote.status === 'draft' && <MarkSentButton onMark={() => void markSent()} />}
          <button className="btn btn-sm" onClick={() => window.print()}>Print</button>
          <button
            className="btn btn-sm"
            onClick={() => {
              // Once a quote's lines have landed on a job, the quote is a
              // record, not a working document — editing it would let the
              // paper diverge from the work. New work gets a new quote.
              if (quote!.applied_at && quote!.job_id) {
                alert(
                  'This quote was already applied to its job. Edit the lines on the job itself, or use “Quote extra work” on the job for anything new.',
                )
                return
              }
              // An already-sent/decided quote is evidence of what the customer
              // saw — editing resets it to draft and requires a re-send.
              if (
                quote!.status !== 'draft' &&
                !confirm(
                  `This quote is ${quote!.status}. Editing resets it to DRAFT — the customer's copy changes and any approval no longer applies. You'll need to send it again. Continue?`,
                )
              ) {
                return
              }
              setEditing(true)
            }}
          >
✎ Edit
          </button>
          {quote.status === 'sent' && (
            <>
              <button
                className="btn btn-sm"
                style={{ borderColor: 'var(--green)', color: 'var(--green)' }}
                onClick={() => {
                  setRecording('approved')
                  setRecordName(customer?.name ?? '')
                }}
              >
✓ Record approval
              </button>
              <button
                className="btn btn-sm"
                style={{ borderColor: 'var(--red)', color: 'var(--red)' }}
                onClick={() => {
                  setRecording('declined')
                  setRecordName(customer?.name ?? '')
                }}
              >
✕ Record decline
              </button>
            </>
          )}
          <button className="btn btn-sm" disabled={converting} onClick={convertToJob}>
            {quote.job_id && quote.applied_at ? (
              '→ Open job'
            ) : converting ? (
              'Working…'
            ) : newJobFrom ? (
              'Start a new job'
            ) : quote.job_id ? (
              'Apply to job'
            ) : (
              'Convert to job'
            )}
          </button>
          <button className="btn btn-sm btn-danger" onClick={softDelete}>Delete</button>
        </div>
        {/* Why the button says "Start a new job" on a quote written as extra
            work (0074), and what a tap that did something else just did. */}
        {newJobFrom && !booking && !landMsg && (
          <p className="text-sm" style={{ color: 'var(--text2)' }}>{EXTRA_WORK.hintClosed(newJobFrom.job_number)}</p>
        )}
        {landMsg && (
          <p className="text-sm" role="status" style={{ color: 'var(--status-wait-fg)' }}>{landMsg}</p>
        )}
        {shareMsg && <p className="text-sm" style={{ color: 'var(--green)' }}>{shareMsg}</p>}
        {sendNote?.from === 'page' && sendNotice}
        {/* The Email button's card: the address, subject and text to copy,
            or open it written out in Gmail or the mail app (EmailHandoff). */}
        {emailOpened && (
          <EmailCard
            email={email}
            from={doc.business.email}
            what={paper.quoteLower}
            customerName={customer?.name ?? ''}
            onSend={() => {
              // The text, with the link in it, just left the card. Whether the
              // email then went is his to say; the customer opening the link
              // says it too, which is what lets them approve it.
              if (quote.status === 'draft') setSendNote({ kind: 'ask', from: 'email' })
            }}
            onClose={() => {
              setEmailOpened(false)
              setSendNote((was) => was && { ...was, from: 'page' })
            }}
            footer={sendNote?.from === 'email' ? sendNotice : null}
          >
          </EmailCard>
        )}
        {recording && (
          <div className="card space-y-2">
            <span className="label !mb-0">
              {recording === 'approved' ? 'Record the customer’s OK' : 'Record the decline'}
            </span>
            <p className="text-xs" style={{ color: 'var(--text3)' }}>
              For an OK that came by phone, in person, by text or by email: who said yes, and how.
              The date, time, and itemized cost are written down with it — that’s the record that
              settles arguments later.
            </p>
            <input
              className="input"
              placeholder="Who gave the OK — e.g. Diana Paul"
              value={recordName}
              onChange={(e) => setRecordName(e.target.value)}
            />
            <select
              className="select"
              value={recordMethod}
              onChange={(e) => setRecordMethod(e.target.value as OkVia)}
            >
              <OkViaOptions />
            </select>
            {recordMethod === 'email' && (
              <p className="text-xs" style={{ color: 'var(--text3)' }}>
                Keep their email — it’s their answer in writing.
              </p>
            )}
            <div className="flex gap-2">
              <button className="btn btn-primary btn-sm" disabled={recordBusy} onClick={recordDecision}>
                {recordBusy ? 'Saving…' : recording === 'approved' ? 'Save the OK' : 'Save the decline'}
              </button>
              <button className="btn btn-sm" onClick={() => setRecording(null)}>Cancel</button>
            </div>
          </div>
        )}
        {booking && (
          <div className="card space-y-2">
            <span className="label !mb-0">
              {newJobFrom ? `Start a new job from ${quote.quote_number}` : `Create a job from ${quote.quote_number}`}
            </span>
            {newJobFrom && (
              <>
                <p className="text-sm">{EXTRA_WORK.panelClosed(newJobFrom.job_number)}</p>
                <p className="text-xs" style={{ color: 'var(--text3)' }}>
                  {EXTRA_WORK.panelReopen(newJobFrom.job_number)}
                </p>
              </>
            )}
            <p className="text-xs" style={{ color: 'var(--text3)' }}>
              The approved lines land on the job at the prices the customer approved, and each
              receipt fills in what you paid.
            </p>
            {notApprovedNote && (
              <p className="text-sm" style={{ color: 'var(--status-wait-fg)' }}>{notApprovedNote}</p>
            )}
            {bookedDateField}
            <div className="flex gap-2">
              <button className="btn btn-primary btn-sm" disabled={converting} onClick={runConvert}>
                {converting ? 'Creating job…' : 'Create job'}
              </button>
              <button className="btn btn-sm" disabled={converting} onClick={() => setBooking(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {attaching && (
          <div className="card space-y-2">
            <span className="label !mb-0">Which {line === 'aviation' ? 'aircraft' : 'vehicle'} is this job for?</span>
            <p className="text-xs" style={{ color: 'var(--text3)' }}>
              This quote has no vehicle yet, and a job needs one. Picking it here keeps the
              customer&apos;s approval intact — it doesn&apos;t reset the quote.
            </p>
            {custVehicles.length > 0 ? (
              <>
                <select
                  className="select"
                  value={attachId}
                  onChange={(e) => setAttachId(e.target.value)}
                >
                  <option value="">{line === 'aviation' ? 'Choose the aircraft…' : 'Choose a vehicle…'}</option>
                  {custVehicles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {vehicleLabel(v)}
                    </option>
                  ))}
                </select>
                {notApprovedNote && (
                  <p className="text-sm" style={{ color: 'var(--status-wait-fg)' }}>{notApprovedNote}</p>
                )}
                {bookedDateField}
                <div className="flex gap-2">
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={!attachId || attachBusy}
                    onClick={attachVehicleAndConvert}
                  >
                    {attachBusy ? 'Creating job…' : 'Attach & create job'}
                  </button>
                  <button className="btn btn-sm" onClick={() => setAttaching(false)}>Cancel</button>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm" style={{ color: 'var(--text2)' }}>
                  {line === 'aviation' ? (
                    <>
                      {customer?.name ?? 'This customer'} has no aircraft on file. Add it from their
                      customer page (Aircraft), then come back and convert.
                    </>
                  ) : (
                    <>
                      {customer?.name ?? 'This customer'} has no vehicles on file. Add one from their
                      customer page, then come back and convert.
                    </>
                  )}
                </p>
                <div className="flex gap-2">
                  {customer && (
                    <Link className="btn btn-sm" href={`/customers/${customer.id}`}>
                      Open customer
                    </Link>
                  )}
                  <button className="btn btn-sm" onClick={() => setAttaching(false)}>Cancel</button>
                </div>
              </>
            )}
          </div>
        )}
        {/* Deposit term — set up front on the quote form, or added/changed
            here after send/approval without disturbing the approval record.
            Locks once any deposit money has been recorded. */}
        {(quote.deposit_kind !== 'none' ||
          quote.status === 'sent' ||
          quote.status === 'approved' ||
          depEditing) && (
          <div className="card space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="label !mb-0">Deposit</span>
              {!depEditing && depositPaid === 0 && quote.status !== 'declined' && (
                <button className="btn btn-sm" onClick={() => setDepEditing(true)}>
                  {quote.deposit_kind === 'none' ? '+ Add deposit' : 'Change'}
                </button>
              )}
            </div>
            {!depEditing && (
              <p className="text-sm">
                {quote.deposit_kind === 'none' ? (
                  <span style={{ color: 'var(--text3)' }}>No deposit on this quote.</span>
                ) : (
                  <>
                    <b className="money">
                      {formatCents(
                        quote.status === 'approved'
                          ? (quote.deposit_cents ?? 0)
                          : (depositForRule(quote.deposit_kind, quote.deposit_value, totals) ?? 0),
                      )}
                    </b>{' '}
                    requested ({depositRuleLabel(quote.deposit_kind, quote.deposit_value)})
                    {depositPaid > 0 && (
                      <span style={{ color: 'var(--green)' }}>
                        {' '}· {formatCents(depositPaid)} received
                      </span>
                    )}
                  </>
                )}
              </p>
            )}
            {depEditing && (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-1">
                  {DEPOSIT_KINDS.map((k) => (
                    <button
                      key={k.value}
                      type="button"
                      className="chip"
                      style={{
                        background: depKind === k.value ? 'var(--accent)' : 'var(--bg3)',
                        color: depKind === k.value ? '#111' : undefined,
                        cursor: 'pointer',
                      }}
                      onClick={() => setDepKind(k.value)}
                    >
                      {k.label}
                    </button>
                  ))}
                </div>
                {depKind === 'fixed' && (
                  <input
                    className="input"
                    inputMode="decimal"
                    placeholder="Amount, e.g. 200"
                    value={depFixed}
                    onChange={(e) => setDepFixed(e.target.value)}
                  />
                )}
                {quote.status === 'approved' && (
                  <>
                    <p className="text-xs" style={{ color: 'var(--text3)' }}>
                      This quote is approved — a change is logged as agreed by the customer.
                    </p>
                    <input
                      className="input"
                      placeholder="Who agreed to the change"
                      value={depName}
                      onChange={(e) => setDepName(e.target.value)}
                    />
                    <select
                      className="select"
                      value={depMethod}
                      onChange={(e) => setDepMethod(e.target.value as OkVia)}
                    >
                      <OkViaOptions />
                    </select>
                  </>
                )}
                <div className="flex gap-2">
                  <button className="btn btn-primary btn-sm" disabled={depBusy} onClick={saveDeposit}>
                    {depBusy ? 'Saving…' : 'Save deposit'}
                  </button>
                  <button className="btn btn-sm" onClick={() => { setDepEditing(false); setDepMsg('') }}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {depMsg && (
              <p className="text-sm" style={{ color: depMsg.includes('✓') ? 'var(--green)' : 'var(--red)' }}>
                {depMsg}
              </p>
            )}
          </div>
        )}
        {quote.notes && (
          <div className="card !py-2 text-sm" style={{ color: 'var(--text2)' }}>
            Private notes: {quote.notes}
          </div>
        )}
      </div>

      {quote.approved_by_name && (
        <div className="no-print card space-y-1">
          <div className="label !mb-0">Authorization record</div>
          <p className="text-sm">
            <b>{quote.approved_by_name}</b>{' '}
            {quote.status === 'declined' ? 'declined' : 'approved'} this quote
            {lastMethod === 'phone' && <> by phone</>}
            {lastMethod === 'in_person' && <> in person</>}
            {lastMethod === 'text' && <> by text message</>}
            {lastMethod === 'email' && <> by email</>}
            {quote.decided_at && <> on {new Date(quote.decided_at).toLocaleString()}</>}
            {quote.approval_consent && <> and ticked the authorization box</>}.
          </p>
          <p className="text-xs" style={{ color: 'var(--text3)' }}>
            {quote.approval_ip && <>From {quote.approval_ip}. </>}
            The exact document they saw is frozen with this record, so later edits to the
            quote can&apos;t change what was agreed.
          </p>
        </div>
      )}
      {lines.some((l) => l.declined) && (
        <div className="no-print card space-y-1">
          <div className="label !mb-0">Declined by the customer</div>
          {lines
            .filter((l) => l.declined)
            .map((l) => (
              <div key={l.id} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate" style={{ color: 'var(--text2)' }}>
                  {l.description}
                </span>
                <span className="money flex-none" style={{ color: 'var(--text3)' }}>
                  {formatCents(l.line_total_cents)}
                </span>
              </div>
            ))}
          <p className="text-xs" style={{ color: 'var(--text3)' }}>
            Out of the total above. When you convert to a job, these land in Follow-ups with
            their quoted price, so they can be chased later.
          </p>
        </div>
      )}
      <DocView doc={doc} />
    </div>
  )
}
