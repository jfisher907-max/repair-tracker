'use client'

import { useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useState } from 'react'
import QuoteForm, { type AddOnJobContext, type QuoteSuggestion } from '@/components/QuoteForm'
import { supabase } from '@/lib/supabase'
import { isLive, listForVehicle } from '@/lib/recommendations'
import { marksOf } from '@/lib/service-line'
import { vehicleLabel, type Customer, type Job, type Vehicle } from '@/lib/types'

/**
 * Plain visit: a blank quote. With ?job=<id> (the job page's "Quote extra
 * work" button): an add-on quote — customer, vehicle, and labor rate come
 * from that job, and approval will apply lines to it rather than create a
 * new job — while that job is still open. Once it is finished, the approved
 * work starts a new job instead (0074, lib/extra-work).
 */
export default function NewQuotePage() {
  // Static route: the searchParams prop is the empty prerender-time value, so
  // ?job= has to be read from the live URL (same fix as /jobs?tab=quotes).
  return (
    <Suspense fallback={null}>
      <NewQuoteInner />
    </Suspense>
  )
}

function NewQuoteInner() {
  const jobId = useSearchParams().get('job') ?? undefined
  const [addOnJob, setAddOnJob] = useState<AddOnJobContext | null>(null)
  const [suggestions, setSuggestions] = useState<QuoteSuggestion[]>([])
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!jobId) return
    supabase
      .from('jobs')
      .select('*, vehicle:vehicles(*, customer:customers(*))')
      .eq('id', jobId)
      .is('deleted_at', null)
      .single()
      .then(async ({ data, error }) => {
        const job = data as (Job & { vehicle: (Vehicle & { customer: Customer | null }) | null }) | null
        if (error || !job?.vehicle?.customer) {
          setFailed(true)
          return
        }
        setAddOnJob({
          id: job.id,
          job_number: job.job_number,
          labor_rate_cents: job.labor_rate_cents,
          customer_id: job.vehicle.customer.id,
          customer_name: job.vehicle.customer.name,
          vehicle_id: job.vehicle.id,
          vehicle_label: vehicleLabel(job.vehicle),
          // AOG / Nights & weekends carry over to the add-on's paper (0065).
          marks: marksOf(job),
          // A finished job takes no more work: the form says the quote will
          // start a new job instead (0074).
          stage: job.stage,
        })
        // Last visit's "not today" is this visit's one-tap upsell: open
        // recommendations for this vehicle prefill as quote lines.
        try {
          const recs = await listForVehicle(job.vehicle.id)
          setSuggestions(
            recs.filter(isLive).map((r) => ({
              description: r.description.replace(/\s*\(declined on Q\d+\)$/, ''),
              estimate_cents: r.estimate_cents,
            })),
          )
        } catch {
          // Suggestions are sugar — never block the form on them.
        }
      })
  }, [jobId])

  if (jobId && failed) {
    return (
      <p className="text-sm" style={{ color: 'var(--red)' }}>
        Couldn&apos;t load that job — open it from the Jobs list and try again.
      </p>
    )
  }
  if (jobId && !addOnJob) return <p style={{ color: 'var(--text3)' }}>Loading…</p>
  return <QuoteForm addOnJob={addOnJob ?? undefined} suggestions={suggestions} />
}
