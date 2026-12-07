'use client'

import { useEffect, useRef, useState } from 'react'

export type WorkSaved = { ok: true; note?: string } | { ok: false; message: string }

/**
 * Work performed, written on the job itself while the work is being done.
 *
 * The owner, 2026-12-06: "I want the work performed section editable during
 * the job. That shouldn't be a set table before the job, it's where the
 * technician adds what they've completed before finishing the job."
 *
 * It used to be read-only here, shown only when something was already in it,
 * and changed through the whole Edit job form. A job made from an estimate
 * arrives with the estimate's description in this box, so what printed on the
 * invoice as "work performed" was the plan, written before a wrench was
 * turned. The card is now always on the job, opens in place, and says so
 * while the text is still the estimate's wording.
 *
 * The text is the job's. The page's onSave also brings a DRAFT invoice's copy
 * along; an invoice already sent or paid keeps the wording it went out with
 * (issued paper never changes), and the editor says that before the save.
 */
export default function WorkPerformedCard({
  text,
  notDone,
  planWording,
  quoteLower,
  issuedInvoice,
  onSave,
}: {
  text: string | null
  /** The job is still scheduled or in progress. */
  notDone: boolean
  /** The text is exactly what the estimate described: nothing written yet. */
  planWording: boolean
  /** "estimate" or "quote", as this job's paper calls it. */
  quoteLower: string
  /** The number of an invoice already sent or paid, when there is one. */
  issuedInvoice: string | null
  onSave: (next: string | null) => Promise<WorkSaved>
}) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const box = useRef<HTMLTextAreaElement>(null)

  const current = (text ?? '').trim()

  /** As tall as what is written, so nothing typed scrolls out of sight. */
  function fit() {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight + 2}px`
  }

  // Opening puts the cursor after the last word: the usual edit is adding
  // the next thing that got done.
  useEffect(() => {
    if (!editing) return
    const el = box.current
    if (!el) return
    fit()
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
  }, [editing])

  function open() {
    setDraft(text ?? '')
    setFailed(null)
    setSaved(null)
    setEditing(true)
  }

  async function save() {
    if (busy) return
    const next = draft.trim()
    if (next === current) {
      setEditing(false)
      return
    }
    setBusy(true)
    setFailed(null)
    const res = await onSave(next === '' ? null : next)
    setBusy(false)
    if (!res.ok) {
      // The editor stays open with what was typed: a failed save loses nothing.
      setFailed(res.message)
      return
    }
    setEditing(false)
    setSaved(res.note ? `Saved. ${res.note}` : 'Saved.')
  }

  return (
    <div id="sec-work" className="card space-y-2">
      <div className="flex items-center justify-between">
        <span className="label !mb-0">Work performed</span>
        {!editing && (
          <button className="btn btn-sm" onClick={open}>
            {current ? 'Edit' : 'Add'}
          </button>
        )}
      </div>

      {editing ? (
        <div className="panel-in space-y-2">
          <textarea
            ref={box}
            className="textarea"
            aria-label="Work performed"
            placeholder="What was done, parts replaced, findings…"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              fit()
            }}
          />
          {issuedInvoice && (
            <p className="text-xs" style={{ color: 'var(--text3)' }}>
              {`${issuedInvoice} has already gone out, so it keeps the wording it was sent with. This changes the job’s own record.`}
            </p>
          )}
          {failed && (
            <p className="text-sm" role="alert" style={{ color: 'var(--red)' }}>
              {failed}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button className="btn btn-sm !min-h-[44px]" disabled={busy} onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button className="btn btn-sm btn-primary !min-h-[44px]" disabled={busy} onClick={save}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      ) : (
        <>
          {current ? (
            <p className="whitespace-pre-wrap">{text}</p>
          ) : (
            <p className="text-sm" style={{ color: 'var(--text3)' }}>
              {notDone
                ? 'Nothing written yet. Add what was done before you finish the job.'
                : 'Nothing written.'}
            </p>
          )}
          {current && planWording && !issuedInvoice && (
            <p className="text-xs" style={{ color: 'var(--text3)' }}>
              {`This is still the ${quoteLower}’s wording. Change it to what was actually done.`}
            </p>
          )}
          {saved && (
            <p className="flash-in text-sm" role="status" style={{ color: 'var(--green)' }}>
              {saved}
            </p>
          )}
        </>
      )}
    </div>
  )
}
