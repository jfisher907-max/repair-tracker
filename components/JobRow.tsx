'use client'

import Link from 'next/link'
import type { JobWithContext } from '@/lib/data'
import { isBookedJob } from '@/lib/finances'
import { isNoChargeJob } from '@/lib/no-charge'
import { formatCents } from '@/lib/money'
import { formatDateShort } from '@/lib/date'
import { lineOf, serviceMarkText } from '@/lib/service-line'
import { vehicleLabel } from '@/lib/types'

/* The signature pattern: a status-colored 3px left edge on a neutral card.
   Status vocabulary: paid=ok (mint) · partial=wait (gold) · unpaid=stop (ember)
   · scheduled=info (sky) · in progress=wait (gold). */
const stripeColors: Record<string, string> = {
  unpaid: 'var(--status-stop-solid)',
  partial: 'var(--status-wait-solid)',
  paid: 'var(--status-ok-solid)',
  scheduled: 'var(--status-info-solid)',
  in_progress: 'var(--status-wait-solid)',
}

/**
 * One job in a list. A job that is not done yet (0043) is not owed money: its
 * edge and chip say where it is in the shop — "scheduled" (sky) or "in
 * progress" (gold) — instead of "unpaid", and its money is the booked total in
 * the neutral colour. A done job keeps the payment status edge and chip.
 *
 * `showMoney={false}` is Home's row (owner, 2026-12-24: customers walk past
 * the monitor): no amount, and a done job says "done", not who still owes.
 */
export default function JobRow({ item, showMoney = true }: { item: JobWithContext; showMoney?: boolean }) {
  const { job, vehicle, customer, totals } = item
  const booked = isBookedJob(job)
  const edgeKey = booked ? job.stage : showMoney ? job.payment_status : 'done'
  /** AOG / Nights & weekends on aircraft work (0065); null on everything else. */
  const mark = lineOf(vehicle) === 'aviation' ? serviceMarkText(job) : null
  return (
    <Link
      href={`/jobs/${job.id}`}
      className="card flex items-center gap-3 !py-3"
      style={{ borderLeft: `var(--edge-width) solid ${stripeColors[edgeKey] ?? 'var(--border)'}` }}
    >
      <div className="min-w-0 flex-1">
        {/* flex-wrap: a marker chip drops to its own line on a phone instead
            of pushing the row sideways. A row without one lays out as before. */}
        <div className="flex flex-wrap items-baseline gap-2">
          {/* Ids are gold, mono, always visible. */}
          <span className="wnt-id text-xs">{job.job_number}</span>
          <span className="text-xs" style={{ color: 'var(--text3)' }}>
            {/* On a scheduled job the date is the booked drop-off day, and says so. */}
            {job.stage === 'scheduled' ? 'booked ' : ''}
            {formatDateShort(job.date)}
          </span>
          {mark && (
            <span className="chip" style={{ background: 'var(--bg3)', color: 'var(--accent2)' }}>
              {mark}
            </span>
          )}
        </div>
        <div className="truncate font-semibold">{job.title}</div>
        <div className="truncate text-sm" style={{ color: 'var(--text2)' }}>
          {customer?.name ?? 'Unknown customer'} · {vehicleLabel(vehicle)}
        </div>
      </div>
      <div className="text-right">
        {/* The job's charge BEFORE sales tax (job_totals.total_charged_cents):
            an invoice adds its tax line on top, so say so rather than let a
            scheduled job read 5% under the bill it will get. */}
        {showMoney && (
          <div className="money font-semibold">
            {formatCents(totals?.total_charged_cents)}
            <span className="ml-1 text-[0.65rem] font-normal" style={{ color: 'var(--text3)' }}>
              before tax
            </span>
          </div>
        )}
        {booked ? (
          job.stage === 'scheduled' ? (
            <span className="chip chip-booked">scheduled</span>
          ) : (
            <span className="chip chip-open">in progress</span>
          )
        ) : !showMoney ? (
          <span className="chip chip-draft">done</span>
        ) : isNoChargeJob(job) ? (
          // Settled at $0 (0081): "paid" would say money came in.
          <span className="chip chip-paid">no charge</span>
        ) : (
          <span className={`chip chip-${job.payment_status}`}>{job.payment_status}</span>
        )}
      </div>
    </Link>
  )
}
