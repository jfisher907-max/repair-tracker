'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { supabase } from '@/lib/supabase'
import { templateFor, type InspectionPackage } from '@/lib/inspection-templates'
import { inspectionErrorWords, startInspection, verdictLabel, type Inspection } from '@/lib/inspections'
import { buildInspectionEmail, inspectionShareText } from '@/lib/inspection-email'
import type { PublicInspection } from '@/lib/inspection-report'
import { EmailButton, EmailCard } from '@/components/EmailHandoff'

/**
 * The job page's inspections card (0067; the Vehicle Inspection, 0073). An
 * inspection is billed as the job's labor (the owner sets the hours on the
 * job, so the price stays his to adjust); the report itself lives on
 * /inspections/[id] and is shared by its own link, which the invoice also
 * carries once the report is final.
 *
 * Shown only once a job has a report (2026-11 phone sweep): an empty card on
 * every car job cost a third of a screen for something done now and then.
 * Starting one is <StartInspection /> under the job's "More" buttons.
 *
 * A final report goes out two ways, like an estimate: "Share report" hands
 * the link to the device's share sheet with a line of words beside it, and
 * "Email" writes the report out as an email (lib/inspection-email). Both are
 * built from what the customer's link itself returns, read here once per
 * report, so neither can say more than the link shows.
 */
export default function JobInspection({
  jobId,
  customer = null,
}: {
  jobId: string
  /** The job's customer: who the email is written to. */
  customer?: { name: string; email: string | null } | null
}) {
  const [rows, setRows] = useState<Inspection[] | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  /** Each shareable report as its link returns it, by the report's id. */
  const [shared, setShared] = useState<Record<string, PublicInspection>>({})
  /** The report whose Email was last tapped: its card is showing. */
  const [emailFor, setEmailFor] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    supabase
      .from('inspections')
      .select('*')
      .eq('job_id', jobId)
      .order('created_at', { ascending: false })
      .then(async ({ data, error }) => {
        // Before 0067 the table does not exist: show nothing rather than an error.
        const list = error ? [] : ((data as Inspection[]) ?? [])
        if (alive) setRows(list)
        // What each shareable report's link shows, for the words beside the
        // link and the email. A report this cannot read keeps its plain share.
        const found = await Promise.all(
          list
            .filter((r) => r.status === 'final' && !r.link_revoked_at)
            .map(async (r) => {
              const res = await supabase.rpc('get_public_inspection', { token: r.public_token })
              return [r.id, res.error ? null : (res.data as PublicInspection | null)] as const
            }),
        )
        if (alive) setShared(Object.fromEntries(found.filter(([, report]) => report)) as Record<string, PublicInspection>)
      })
    return () => {
      alive = false
    }
  }, [jobId])

  async function copyLink(id: string, token: string, pkg: InspectionPackage) {
    const url = `${window.location.origin}/r/${token}`
    const report = shared[id]
    try {
      if (navigator.share)
        await navigator.share({
          title: templateFor(pkg).docType,
          // The paper, the vehicle and its one-line result, beside the link.
          ...(report ? { text: inspectionShareText(report) } : {}),
          url,
        })
      else {
        await navigator.clipboard.writeText(url)
        setMsg('Link copied — text it to the customer ✓')
      }
    } catch {
      /* share sheet closed */
    }
  }

  if (rows === null) return null
  const live = rows.filter((r) => r.status !== 'void')
  if (live.length === 0 && !msg) return null

  return (
    <div className="card space-y-2">
      {/* One kind of report on the job: its own name. Both kinds: the plain word. */}
      <span className="label !mb-0">
        {live.every((r) => r.package === 'quick')
          ? 'Pre-buy inspection'
          : live.every((r) => r.package === 'fleet')
            ? 'Vehicle inspection'
            : 'Inspections'}
      </span>
      {live.map((r) => {
        const report = shared[r.id]
        const email = report
          ? buildInspectionEmail({
              report,
              customerName: customer?.name ?? '',
              customerEmail: customer?.email ?? null,
              link: `${window.location.origin}/r/${r.public_token}`,
            })
          : null
        return (
          <div key={r.id} className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="min-w-0">
                <Link href={`/inspections/${r.id}`} style={{ color: 'var(--blue)' }}>
                  {r.report_number}
                </Link>{' '}
                <span style={{ color: 'var(--text2)' }}>
                  {templateFor(r.package).name} ·{' '}
                  {r.status === 'final' ? (r.verdict ? verdictLabel(r.package, r.verdict) : 'final') : 'in progress'}
                </span>
              </div>
              <div className="flex flex-none items-center gap-2">
                {r.status === 'final' && !r.link_revoked_at && (
                  <button className="btn btn-sm" onClick={() => copyLink(r.id, r.public_token, r.package)}>
                    Share report
                  </button>
                )}
                {/* The report written out as an email: the mail app, or Gmail
                    on a device set to (EmailHandoff). */}
                {email && <EmailButton email={email} from={report.business?.email} onTap={() => setEmailFor(r.id)} />}
                <Link className="btn btn-sm" href={`/inspections/${r.id}`}>
                  {r.status === 'final' ? 'View' : 'Continue'}
                </Link>
              </div>
            </div>
            {/* After every Email tap: who it is to, which address it leaves
                from, and the ways that need no mail app. */}
            {email && emailFor === r.id && (
              <EmailCard
                email={email}
                from={report.business?.email}
                what="report"
                customerName={customer?.name ?? ''}
                onClose={() => setEmailFor(null)}
              />
            )}
          </div>
        )
      })}
      {msg && (
        <p className="text-sm" style={{ color: msg.includes('✓') ? 'var(--green)' : 'var(--red)' }} role="status">
          {msg}
        </p>
      )}
    </div>
  )
}

/**
 * "Start a Quick Check" / "Start a Vehicle Inspection" for the job's More
 * buttons. The fee is the job's labor (set under Labor); the report gets its
 * own link and shows on the invoice once final.
 */
export function StartInspection({
  jobId,
  customerName,
  pkg = 'quick',
}: {
  jobId: string
  customerName: string | null
  pkg?: InspectionPackage
}) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const tpl = templateFor(pkg)

  async function start() {
    setBusy(true)
    setMsg(null)
    try {
      const id = await startInspection(jobId, pkg, customerName)
      router.push(`/inspections/${id}`)
    } catch (e) {
      setMsg(inspectionErrorWords(e, 'start the inspection'))
      setBusy(false)
    }
  }

  return (
    <>
      <button
        className="btn btn-sm"
        disabled={busy}
        onClick={start}
        title={`About ${tpl.hours} hr of checks; the fee is this job's labor`}
      >
        {busy ? 'Starting…' : `Start a ${tpl.name}`}
      </button>
      {msg && (
        <p className="w-full text-sm" style={{ color: 'var(--red)' }} role="status">
          {msg}
        </p>
      )}
    </>
  )
}
