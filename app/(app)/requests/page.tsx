'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { supabase } from '@/lib/supabase'
import { formatDate, localDayOf } from '@/lib/date'
import { useDocumentTitle } from '@/lib/title'
import { contactMatches, nameMatches } from '@/lib/request-customer'
import RequestCustomerForm from '@/components/RequestCustomerForm'

interface ServiceRequest {
  id: string
  name: string
  phone: string | null
  email: string | null
  contact_pref: 'call' | 'text' | 'email' | null
  vehicle: string
  message: string
  status: 'new' | 'contacted' | 'closed'
  source: string
  // Which side of the public page it came from (migration 0046). Optional:
  // before 0046 is applied select('*') has no such key — read as automotive.
  service_line?: 'automotive' | 'aviation'
  // The customer said the aircraft is on the ground (0071). Optional for the
  // same reason: absent before 0071 is applied, which reads as not AOG.
  aog?: boolean
  created_at: string
}

/** Just enough of a customer to tell whether a request is from one. */
interface KnownCustomer {
  id: string
  name: string
  phone: string | null
  email: string | null
}

const STATUS_LABEL: Record<ServiceRequest['status'], string> = {
  new: 'New',
  contacted: 'Contacted',
  closed: 'Closed',
}

/**
 * The inbox behind the public "Request service" form — the shop's only
 * inbound channel, since no phone number is published. Flow is deliberately
 * thin: read it, reach out (tap-to-call/text/email), mark it moved along.
 * Turning a request into a customer is one button (2026-12-24): it opens the
 * new-customer form already filled in, and saves nothing until Save. A request
 * whose phone or email is already on file shows that customer instead.
 */
export default function RequestsPage() {
  useDocumentTitle('Service requests')
  const [requests, setRequests] = useState<ServiceRequest[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showClosed, setShowClosed] = useState(false)
  /** Null = the customer list didn't load, so "already a customer" is unknown. */
  const [customers, setCustomers] = useState<KnownCustomer[] | null>([])
  /** The request whose new-customer form is open. */
  const [addingFor, setAddingFor] = useState<string | null>(null)
  /** The request just turned into a customer, and who. Kept by id, because the
   *  phone and email may have been corrected in the form and match no longer. */
  const [saved, setSaved] = useState<{ requestId: string; id: string; name: string } | null>(null)

  const load = useCallback(async () => {
    const [{ data, error }, known] = await Promise.all([
      supabase.from('service_requests').select('*').order('created_at', { ascending: false }),
      supabase.from('customers').select('id, name, phone, email').is('deleted_at', null).order('name'),
    ])
    setCustomers(known.error ? null : ((known.data as KnownCustomer[]) ?? []))
    if (error) setError(error.message)
    else setRequests((data as ServiceRequest[]) ?? [])
  }, [])

  useEffect(() => {
    load()
  }, [load])

  async function setStatus(r: ServiceRequest, status: ServiceRequest['status']) {
    const { error } = await supabase
      .from('service_requests')
      .update({ status, updated_at: new Date().toISOString() })
      .eq('id', r.id)
    if (error) alert(error.message)
    else await load()
  }

  if (error) return <p style={{ color: 'var(--red)' }}>{error}</p>
  if (requests === null) return <p style={{ color: 'var(--text3)' }}>Loading…</p>

  const open = requests.filter((r) => r.status !== 'closed')
  const closed = requests.filter((r) => r.status === 'closed')

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl">Service requests</h1>
        <div className="flex flex-none items-center gap-2">
          {/* The way IN to this inbox, kept next to it: the screen that hands
              someone the form, by QR code in person or by text. */}
          <Link href="/share" className="btn btn-sm">
            Share form
          </Link>
          {closed.length > 0 && (
            <button className="btn btn-sm" onClick={() => setShowClosed(!showClosed)}>
              {showClosed ? 'Hide closed' : `Closed (${closed.length})`}
            </button>
          )}
        </div>
      </div>

      {requests.length === 0 && (
        <div className="card text-sm" style={{ color: 'var(--text3)' }}>
          Nothing yet. Requests from the website&apos;s &ldquo;Request service&rdquo; form land
          here. Share form hands someone the link, or a QR code to scan off your phone.
        </div>
      )}

      {(showClosed ? [...open, ...closed] : open).map((r) => {
        const matched = contactMatches(r, customers ?? [])
        const justSaved = saved?.requestId === r.id ? saved : null
        const known = justSaved ? [justSaved] : matched
        const adding = addingFor === r.id
        return (
        <div key={r.id} className="card space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <span className="font-semibold">{r.name}</span>
              <span className="ml-2 text-sm" style={{ color: 'var(--text2)' }}>{r.vehicle}</span>
            </div>
            <div className="flex flex-none items-center gap-2">
              {/* AOG first and loudest (0071): on a row that also says
                  Aviation, this is the word that decides what he does next. */}
              {r.aog && (
                <span className="chip" style={{ background: 'var(--red)', color: '#fff' }}>AOG</span>
              )}
              {r.service_line === 'aviation' && (
                <span className="chip" style={{ background: 'var(--bg3)' }}>Aviation</span>
              )}
              {r.source !== 'web' && (
                <span className="chip" style={{ background: 'var(--bg3)' }}>{r.source.toUpperCase()}</span>
              )}
              <span
                className="chip"
                style={{
                  background: r.status === 'new' ? 'var(--accent)' : 'var(--bg3)',
                  color: r.status === 'new' ? '#111' : undefined,
                }}
              >
                {STATUS_LABEL[r.status]}
              </span>
            </div>
          </div>

          <p className="whitespace-pre-wrap text-sm" style={{ color: 'var(--text2)' }}>{r.message}</p>

          <div className="flex flex-wrap items-center gap-2 text-sm">
            {r.phone && (
              <>
                <a className="btn btn-sm" href={`tel:${r.phone}`}>{r.phone}</a>
                <a className="btn btn-sm" href={`sms:${r.phone}`}>Text</a>
              </>
            )}
            {r.email && (
              <a className="btn btn-sm" href={`mailto:${r.email}`}>{r.email}</a>
            )}
            {r.contact_pref && (
              <span className="text-xs" style={{ color: 'var(--text3)' }}>
                prefers {r.contact_pref === 'call' ? 'a call' : r.contact_pref === 'text' ? 'text' : 'email'}
              </span>
            )}
          </div>

          {known.length > 0 && !adding && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span role={justSaved ? 'status' : undefined} style={{ color: justSaved ? 'var(--green)' : 'var(--text2)' }}>
                {justSaved ? 'Customer saved ✓' : 'Already a customer:'}
              </span>
              {known.map((c) => (
                <Link key={c.id} href={`/customers/${c.id}`} className="btn btn-sm">
                  {`Open ${c.name}`}
                </Link>
              ))}
            </div>
          )}

          {adding && (
            <RequestCustomerForm
              request={r}
              sameName={nameMatches(r, customers ?? [])}
              checkFailed={customers === null}
              onCancel={() => setAddingFor(null)}
              onSaved={(c) => {
                setSaved({ requestId: r.id, ...c })
                setAddingFor(null)
                load()
              }}
            />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2" style={{ borderColor: 'var(--border)' }}>
            <span className="text-xs" style={{ color: 'var(--text3)' }}>
              {formatDate(localDayOf(r.created_at))}
            </span>
            <div className="flex flex-wrap gap-2 sm:justify-end">
              {known.length === 0 && !adding && (
                <button
                  className="btn btn-sm btn-primary"
                  onClick={() => {
                    setAddingFor(r.id)
                    setSaved(null)
                  }}
                >
                  Create customer
                </button>
              )}
              {r.status === 'new' && (
                <button className="btn btn-sm" onClick={() => setStatus(r, 'contacted')}>
                  Mark contacted
                </button>
              )}
              {r.status !== 'closed' ? (
                <>
                  <Link className="btn btn-sm" href="/jobs/new">
                    Start job
                  </Link>
                  <button className="btn btn-sm" onClick={() => setStatus(r, 'closed')}>
                    Close
                  </button>
                </>
              ) : (
                <button className="btn btn-sm" onClick={() => setStatus(r, 'new')}>
                  Reopen
                </button>
              )}
            </div>
          </div>
        </div>
        )
      })}
    </div>
  )
}
