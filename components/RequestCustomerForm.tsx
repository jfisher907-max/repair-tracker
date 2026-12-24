'use client'

import Link from 'next/link'
import { useId, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { formatDate, localDayOf } from '@/lib/date'
import { paperErrorWords, type ServiceLine } from '@/lib/service-line'
import { parseVehicleText } from '@/lib/request-customer'
import VehicleFields, {
  emptyVehicleDraft,
  vehicleDraftHasAnything,
  vehiclePayload,
  type VehicleDraft,
} from '@/components/VehicleFields'

export interface RequestForCustomer {
  name: string
  phone: string | null
  email: string | null
  contact_pref: 'call' | 'text' | 'email' | null
  vehicle: string
  message: string
  created_at: string
  service_line?: ServiceLine
}

function firstNotes(r: RequestForCustomer): string {
  const pref =
    r.contact_pref === 'call' ? ' Prefers a call.' : r.contact_pref === 'text' ? ' Prefers a text.' : r.contact_pref === 'email' ? ' Prefers email.' : ''
  return `Website request, ${formatDate(localDayOf(r.created_at))}: ${r.message.trim()}${pref}`
}

function firstVehicle(r: RequestForCustomer): VehicleDraft {
  const line = r.service_line === 'aviation' ? 'aviation' : 'automotive'
  return { ...emptyVehicleDraft, service_line: line, ...parseVehicleText(r.vehicle, line) }
}

/**
 * A request, already filled in as a new customer: check it, fix what the
 * customer typed loosely, save. Nothing is written until Save. The request
 * itself is not touched, so its status stays Jake's to move.
 */
export default function RequestCustomerForm({
  request,
  sameName,
  checkFailed,
  onSaved,
  onCancel,
}: {
  request: RequestForCustomer
  /** Customers with this name but other contact details. */
  sameName: { id: string; name: string }[]
  /** The customer list did not load, so a duplicate can't be ruled out. */
  checkFailed: boolean
  onSaved: (customer: { id: string; name: string }) => void
  onCancel: () => void
}) {
  const uid = useId()
  const [form, setForm] = useState(() => ({
    name: request.name.trim(),
    phone: request.phone?.trim() ?? '',
    email: request.email?.trim() ?? '',
    notes: firstNotes(request),
  }))
  const [veh, setVeh] = useState<VehicleDraft>(() => firstVehicle(request))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** Set once the customer row exists. If the vehicle then fails, saving again
   *  adds only the vehicle: never a second customer. */
  const [savedId, setSavedId] = useState<string | null>(null)
  const inFlight = useRef(false)

  async function save() {
    if (inFlight.current) return
    if (!form.name.trim()) {
      setError('The customer needs a name.')
      return
    }
    const year = veh.year.trim()
    if (year && !/^\d{4}$/.test(year)) {
      setError('The year needs four digits, like 2014.')
      return
    }
    inFlight.current = true
    setSaving(true)
    setError(null)
    try {
      let customerId = savedId
      if (!customerId) {
        const { data, error: custErr } = await supabase
          .from('customers')
          .insert({
            name: form.name.trim(),
            phone: form.phone.trim() || null,
            email: form.email.trim() || null,
            notes: form.notes.trim() || null,
          })
          .select('id')
          .single()
        if (custErr || !data) {
          setError('The customer didn’t save. Check your connection and try again.')
          return
        }
        customerId = data.id as string
        setSavedId(customerId)
      }
      if (vehicleDraftHasAnything(veh)) {
        const { error: vehErr } = await supabase
          .from('vehicles')
          .insert({ customer_id: customerId, ...vehiclePayload(veh) })
        if (vehErr) {
          setError(
            `${form.name.trim()} is saved, but the vehicle isn’t. ${paperErrorWords(vehErr) ?? 'Check it and try again.'}`,
          )
          return
        }
      }
      onSaved({ id: customerId, name: form.name.trim() })
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  const locked = savedId !== null

  return (
    <div className="panel-in grid gap-3 rounded-lg border p-3 sm:grid-cols-2" style={{ borderColor: 'var(--border2)' }}>
      <div className="label !mb-0 sm:col-span-2">New customer</div>
      {sameName.length > 0 && !locked && (
        <p className="text-sm sm:col-span-2" style={{ color: 'var(--orange)' }}>
          {`You already have a customer named ${sameName[0].name}, with a different phone and email. `}
          <Link href={`/customers/${sameName[0].id}`} className="underline" style={{ color: 'var(--blue)' }}>
            Open them
          </Link>
        </p>
      )}
      {checkFailed && !locked && (
        <p className="text-sm sm:col-span-2" style={{ color: 'var(--orange)' }}>
          Your customer list didn’t load, so I can’t tell whether this person is already in it.
        </p>
      )}
      <div className="sm:col-span-2">
        <label className="label" htmlFor={`${uid}-name`}>Name *</label>
        <input
          id={`${uid}-name`}
          className="input"
          value={form.name}
          disabled={locked}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
        />
      </div>
      <div>
        <label className="label" htmlFor={`${uid}-phone`}>Phone</label>
        <input
          id={`${uid}-phone`}
          className="input"
          type="tel"
          value={form.phone}
          disabled={locked}
          onChange={(e) => setForm({ ...form, phone: e.target.value })}
        />
      </div>
      <div>
        <label className="label" htmlFor={`${uid}-email`}>Email</label>
        <input
          id={`${uid}-email`}
          className="input"
          type="email"
          value={form.email}
          disabled={locked}
          onChange={(e) => setForm({ ...form, email: e.target.value })}
        />
      </div>
      <div className="sm:col-span-2">
        <label className="label" htmlFor={`${uid}-notes`}>Private notes</label>
        <textarea
          id={`${uid}-notes`}
          className="textarea"
          rows={3}
          value={form.notes}
          disabled={locked}
          onChange={(e) => setForm({ ...form, notes: e.target.value })}
        />
      </div>
      <div className="space-y-2 sm:col-span-2">
        <div>
          <div className="label !mb-0">Vehicle (optional)</div>
          <p className="text-xs" style={{ color: 'var(--text3)' }}>{`They wrote: “${request.vehicle}”`}</p>
        </div>
        <VehicleFields value={veh} onChange={setVeh} />
      </div>
      {error && (
        <p className="text-sm sm:col-span-2" role="alert" style={{ color: 'var(--red)' }}>{error}</p>
      )}
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
          {saving ? 'Saving…' : locked ? 'Save vehicle' : 'Save customer'}
        </button>
        <button type="button" className="btn" onClick={() => (savedId ? onSaved({ id: savedId, name: form.name.trim() }) : onCancel())} disabled={saving}>
          {locked ? 'Skip the vehicle' : 'Cancel'}
        </button>
      </div>
    </div>
  )
}
