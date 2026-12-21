'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { getAccessToken, supabase } from '@/lib/supabase'
import { SkeletonList } from '@/components/Skeleton'
import ReceiptPreview, { type ReceiptKind } from '@/components/ReceiptPreview'
import {
  COMMON,
  DE_MINIMIS_CENTS,
  EXPENSE_MAX_CENTS,
  MORE_LINES,
  expenseErrorWords,
  hintFor,
  isExpenseLine,
  pickerText,
  rowLine,
  shortFor,
  totalsByLine,
} from '@/lib/schedule-c'
import {
  EXPENSE_NOTES_MAX,
  PAYMENT_METHODS,
  PAYMENT_METHOD_KEYS,
  isPaymentMethod,
  paymentShort,
} from '@/lib/expense-payment'
import { expensesCsv } from '@/lib/expense-csv'
import { prepareUpload } from '@/lib/upload'
import { centsToInput, formatCents, parseMoney } from '@/lib/money'
import { formatDate } from '@/lib/date'
import type { Expense } from '@/lib/types'
import { KEY_REFUSED, KEY_REFUSED_TEXT } from '@/lib/ai-key'
import { useHashAction } from '@/lib/use-hash-action'

function todayIso(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** A row's line: 'Taxes & licenses (23)', by the expense's own tax year. A
 *  label saved before the lines reads as itself. */
function lineText(e: Expense): string {
  const line = rowLine(e.category, Number(e.date.slice(0, 4)))
  return line ? `${shortFor(e.category)} (${line})` : e.category
}

/** Narrowing a year to part of it: a quarter (estimated tax payments go by
 *  quarter) or a month. Months are 1-12. */
const PERIODS: { value: string; label: string; from: number; to: number }[] = [
  { value: 'q1', label: 'Jan – Mar (Q1)', from: 1, to: 3 },
  { value: 'q2', label: 'Apr – Jun (Q2)', from: 4, to: 6 },
  { value: 'q3', label: 'Jul – Sep (Q3)', from: 7, to: 9 },
  { value: 'q4', label: 'Oct – Dec (Q4)', from: 10, to: 12 },
  ...['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].map((m, i) => ({
    value: `m${i + 1}`, label: m, from: i + 1, to: i + 1,
  })),
]

/** The CSV as a file on this device. */
function downloadCsv(content: string, filename: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Shop overhead — the other half of a real profit number (QuickBooks' bread and butter). */
export default function ExpensesPage() {
  const [expenses, setExpenses] = useState<Expense[] | null>(null)
  const [year, setYear] = useState<'all' | number>(new Date().getFullYear())
  /** Filters on top of the year (0079 page): part of the year, the tax line,
   *  how it was paid, and words in the vendor, description or notes. */
  const [period, setPeriod] = useState('all')
  const [lineFilter, setLineFilter] = useState('all')
  const [payFilter, setPayFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [scanning, setScanning] = useState(false)
  const [scanNote, setScanNote] = useState('')
  /** The receipt stays on screen while its details are typed in. */
  const [preview, setPreview] = useState<{ url: string | null; kind: ReceiptKind; name: string } | null>(null)
  /** A refused save, in plain words (never the database's text). */
  const [formMsg, setFormMsg] = useState('')
  /** A refused delete, shown above the list. */
  const [listMsg, setListMsg] = useState('')
  // category holds a Schedule C line key (EXP-2); 'other' is the database
  // default too (0057). An old row being edited can still carry a label from
  // before the lines, which the picker shows until a line is picked.
  const [form, setForm] = useState({
    date: todayIso(), category: 'other', vendor: '', description: '', amount: '', storage_path: '',
    payment_method: '', notes: '',
  })

  /** QuickBooks-style snap-a-receipt: photo uploads, AI pre-fills the form, owner reviews. */
  async function onScanFile(picked: File) {
    setScanning(true)
    setScanNote('Uploading…')
    try {
      const { file, kind } = await prepareUpload(picked)
      setPreview({ url: kind === 'file' ? null : URL.createObjectURL(file), kind, name: file.name })
      const ext = (file.name.split('.').pop() || 'jpg').toLowerCase()
      const path = `expenses/${crypto.randomUUID()}.${ext}`
      const { error: upErr } = await supabase.storage.from('receipts').upload(path, file, {
        contentType: file.type || 'application/octet-stream',
      })
      if (upErr) throw upErr
      setForm((f) => ({ ...f, storage_path: path }))

      setScanNote('Reading the receipt…')
      const token = await getAccessToken()
      const res = await fetch('/api/extract-expense', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ storagePath: path }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setScanNote(
          res.status === 501
            ? 'Photo attached — AI reading isn’t set up, type the details in.'
            : body.error === KEY_REFUSED
              ? `Photo attached. ${KEY_REFUSED_TEXT} For now, type the details in.`
              : 'Photo attached — couldn’t read it automatically, type the details in.',
        )
      } else {
        const d = await res.json()
        setForm((f) => ({
          ...f,
          vendor: d.vendor ?? f.vendor,
          date: d.date ?? f.date,
          amount: d.total != null ? d.total.toFixed(2) : f.amount,
          // Only a line on the list; anything else keeps the picker as it was.
          category: isExpenseLine(d.category) ? d.category : f.category,
          description: d.description ?? f.description,
        }))
        setScanNote('Read ✓ — double-check the fields, then save.')
      }
    } catch (e) {
      setScanNote(`Upload failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    setScanning(false)
  }

  // Object URLs from a freshly picked file need handing back; signed URLs don't.
  useEffect(() => {
    const url = preview?.url
    if (!url || !url.startsWith('blob:')) return
    return () => URL.revokeObjectURL(url)
  }, [preview])

  const load = useCallback(async () => {
    const { data } = await supabase.from('expenses').select('*').order('date', { ascending: false })
    setExpenses((data as Expense[]) ?? [])
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const years = useMemo(() => {
    const set = new Set<number>()
    for (const e of expenses ?? []) set.add(Number(e.date.slice(0, 4)))
    set.add(new Date().getFullYear())
    return [...set].sort((a, b) => b - a)
  }, [expenses])

  const scoped = useMemo(() => {
    if (!expenses) return []
    if (year === 'all') return expenses
    return expenses.filter((e) => Number(e.date.slice(0, 4)) === year)
  }, [expenses, year])

  /** The year narrowed by the filters: what the list shows and the CSV holds. */
  const shown = useMemo(() => {
    const p = year === 'all' ? undefined : PERIODS.find((x) => x.value === period)
    const words = search.trim().toLowerCase()
    return scoped.filter((e) => {
      if (p) {
        const m = Number(e.date.slice(5, 7))
        if (m < p.from || m > p.to) return false
      }
      if (lineFilter === 'legacy' ? isExpenseLine(e.category) : lineFilter !== 'all' && e.category !== lineFilter) return false
      if (payFilter === 'none' ? e.payment_method != null : payFilter !== 'all' && e.payment_method !== payFilter) return false
      if (words) {
        const hay = [e.vendor, e.description, e.notes].filter(Boolean).join(' ').toLowerCase()
        if (!hay.includes(words)) return false
      }
      return true
    })
  }, [scoped, year, period, lineFilter, payFilter, search])
  const filtered = shown.length !== scoped.length
  const shownTotal = shown.reduce((s, e) => s + e.amount_cents, 0)
  /** Lines in use in the year, for the filter: keys in list order, then a
   *  catch-all for rows still on a label from before the lines. */
  const linesInUse = useMemo(() => {
    const used = new Set(scoped.map((e) => e.category))
    return {
      keys: [...COMMON, ...MORE_LINES].filter((k) => used.has(k)),
      legacy: scoped.some((e) => !isExpenseLine(e.category)),
    }
  }, [scoped])

  function clearFilters() {
    setPeriod('all')
    setLineFilter('all')
    setPayFilter('all')
    setSearch('')
  }

  function exportCsv() {
    const parts = [
      'expenses',
      year === 'all' ? 'all-time' : String(year),
      year !== 'all' && period !== 'all' ? period : '',
      filtered ? 'filtered' : '',
    ].filter(Boolean)
    downloadCsv(expensesCsv(shown), `${parts.join('-')}.csv`)
  }

  const total = scoped.reduce((s, e) => s + e.amount_cents, 0)
  // Line numbers are per tax year; "All time" reads them as the newest year's
  // form (only interest differs: 16b through 2025, 16c on the 2026 draft).
  const lineYear = year === 'all' ? years[0] : year
  const byLine = useMemo(() => totalsByLine(scoped, lineYear), [scoped, lineYear])

  // Search's "New expense" lands here with the form already open (#new).
  const openNew = useCallback(() => {
    setEditingId(null)
    setPreview(null)
    setFormMsg('')
    setAdding(true)
  }, [])
  useHashAction('new', openNew)

  function startEdit(e: Expense) {
    setEditingId(e.id)
    setAdding(true)
    setScanNote('')
    setFormMsg('')
    setPreview(null)
    // Pull the stored receipt back up so edits can be checked against it.
    if (e.storage_path) {
      const path = e.storage_path
      supabase.storage.from('receipts').createSignedUrl(path, 3600).then(({ data }) => {
        if (data?.signedUrl) {
          setPreview({
            url: data.signedUrl,
            kind: /\.pdf$/i.test(path) ? 'pdf' : 'image',
            name: path.split('/').pop() ?? '',
          })
        }
      })
    }
    setForm({
      date: e.date,
      category: e.category,
      vendor: e.vendor ?? '',
      description: e.description,
      amount: centsToInput(e.amount_cents),
      storage_path: e.storage_path ?? '',
      // A value not on the list can't be in the database (0079's CHECK);
      // read it as not recorded rather than trust it.
      payment_method: isPaymentMethod(e.payment_method) ? e.payment_method : '',
      notes: e.notes ?? '',
    })
  }

  async function save() {
    const amount = parseMoney(form.amount)
    if (!form.description.trim() || amount == null) {
      setFormMsg('Description and amount are required.')
      return
    }
    // parseMoney has no ceiling ('25,000,000', '1e21' and 'Infinity' all
    // parse); the column is a whole number of cents that stops at
    // $21,474,836.47, and past it the database refuses in its own words.
    if (!Number.isSafeInteger(amount) || Math.abs(amount) > EXPENSE_MAX_CENTS) {
      setFormMsg('That amount is too large. Check it, then save.')
      return
    }
    // A cleared date box, or a scanned date the box can't show, is not
    // YYYY-MM-DD; the database would refuse it in its own words too.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) {
      setFormMsg(form.date ? 'Check the date, then save.' : 'Pick a date, then save.')
      return
    }
    // Only a key goes to the database: an old row still on a label from
    // before the lines has to be given one first (the CHECK refuses labels).
    if (!isExpenseLine(form.category)) {
      setFormMsg('Pick a line from the list, then save.')
      return
    }
    if (form.notes.trim().length > EXPENSE_NOTES_MAX) {
      setFormMsg(`Notes stop at ${EXPENSE_NOTES_MAX.toLocaleString()} characters. Shorten them, then save.`)
      return
    }
    if (form.payment_method && !isPaymentMethod(form.payment_method)) {
      setFormMsg('Pick how it was paid from the list, then save.')
      return
    }
    setFormMsg('')
    setBusy(true)
    const payload = {
      date: form.date,
      category: form.category,
      vendor: form.vendor.trim() || null,
      description: form.description.trim(),
      amount_cents: amount,
      storage_path: form.storage_path || null,
      payment_method: form.payment_method || null,
      notes: form.notes.trim() || null,
    }
    const result = editingId
      ? await supabase.from('expenses').update(payload).eq('id', editingId)
      : await supabase.from('expenses').insert(payload)
    setBusy(false)
    if (result.error) {
      setFormMsg(expenseErrorWords(result.error, 'save the expense'))
      return
    }
    // The next one is often the same day, line, vendor and card; keep those.
    setForm({
      date: form.date, category: form.category, vendor: form.vendor, description: '', amount: '', storage_path: '',
      payment_method: form.payment_method, notes: '',
    })
    setEditingId(null)
    setScanNote('')
    setPreview(null)
    await load()
  }

  async function remove(id: string) {
    if (!confirm('Delete this expense?')) return
    setListMsg('')
    const { error } = await supabase.from('expenses').delete().eq('id', id)
    if (error) setListMsg(expenseErrorWords(error, 'delete that expense'))
    else await load()
  }

  const amountCents = parseMoney(form.amount)
  const pickerYear = Number(form.date.slice(0, 4)) || lineYear
  const hint = hintFor(form.category)

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl">Expenses</h1>
        <div className="flex items-center gap-2">
          <select
            className="select !w-auto !min-h-[38px]"
            value={String(year)}
            onChange={(e) => {
              const v = e.target.value === 'all' ? 'all' : Number(e.target.value)
              setYear(v)
              if (v === 'all') setPeriod('all')
            }}
          >
            <option value="all">All time</option>
            {years.map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
          <button className="btn btn-primary" onClick={() => { setAdding(!adding); setEditingId(null); setPreview(null); setFormMsg('') }}>
            {adding ? 'Close' : '+ Add expense'}
          </button>
        </div>
      </div>

      {adding && (
        <div className="panel-in card grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="col-span-2 flex items-center gap-2 sm:col-span-3">
            <label className="btn btn-sm cursor-pointer">
              {scanning ? (
                'Working…'
              ) : form.storage_path ? (
                <>Receipt attached — replace</>
              ) : (
                <>Scan receipt</>
              )}
              <input
                type="file"
                accept="image/*,application/pdf,.pdf,.heic,.heif"
                className="hidden"
                disabled={scanning}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) onScanFile(f)
                }}
              />
            </label>
            {scanNote && (
              <span className="flash-in text-sm" style={{ color: 'var(--text2)' }}>{scanNote}</span>
            )}
          </div>
          {preview && (
            <div className="col-span-2 sm:col-span-3">
              <ReceiptPreview url={preview.url} kind={preview.kind} fileName={preview.name} />
            </div>
          )}
          <div>
            <label className="label">Date</label>
            <input className="input" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          </div>
          <div>
            <label className="label">Vendor</label>
            <input className="input" value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} />
          </div>
          <div className="col-span-2 sm:col-span-1">
            <label className="label">Amount ($) *</label>
            <input className="input" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          </div>
          <div className="col-span-2 sm:col-span-3">
            <label className="label">Description *</label>
            <input
              className="input"
              placeholder="1/2 in impact sockets"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
          {/* The federal Schedule C line (EXP-2). Numbers follow the
              expense's own tax year: interest reads 16b through 2025. */}
          <div className="col-span-2 sm:col-span-3">
            <label className="label" htmlFor="expense-line">Tax-form line</label>
            <select
              id="expense-line"
              className="select"
              value={form.category}
              onChange={(e) => { setForm({ ...form, category: e.target.value }); setFormMsg('') }}
            >
              {!isExpenseLine(form.category) && (
                <option value={form.category} disabled>
                  {form.category ? `${form.category} (from before the lines): pick one` : 'Pick a line'}
                </option>
              )}
              {COMMON.map((k) => (
                <option key={k} value={k}>{pickerText(k, pickerYear)}</option>
              ))}
              <optgroup label="More lines">
                {MORE_LINES.map((k) => (
                  <option key={k} value={k}>{pickerText(k, pickerYear)}</option>
                ))}
              </optgroup>
            </select>
            {hint && (
              <p className="mt-1 text-sm" style={{ color: 'var(--text2)' }}>{hint}</p>
            )}
            {form.category === 'equipment_small' && amountCents != null && amountCents > DE_MINIMIS_CENTS && (
              <p className="mt-1 flex flex-wrap items-center gap-2 text-sm" style={{ color: 'var(--status-wait-fg)' }}>
                <span>That’s over $2,500. A single item over $2,500 goes on the over-$2,500 line.</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setForm({ ...form, category: 'equipment_large' })}
                >
                  Use that line
                </button>
              </p>
            )}
          </div>
          <div className="col-span-2 sm:col-span-1">
            <label className="label" htmlFor="expense-paid">Paid with</label>
            <select
              id="expense-paid"
              className="select"
              value={form.payment_method}
              onChange={(e) => { setForm({ ...form, payment_method: e.target.value }); setFormMsg('') }}
            >
              <option value="">Not recorded</option>
              {PAYMENT_METHOD_KEYS.map((k) => (
                <option key={k} value={k}>{PAYMENT_METHODS[k]}</option>
              ))}
            </select>
          </div>
          <div className="col-span-2">
            <label className="label" htmlFor="expense-notes">Notes</label>
            <textarea
              id="expense-notes"
              className="input"
              rows={2}
              maxLength={EXPENSE_NOTES_MAX}
              placeholder="Business purpose, PO or account number, anything your preparer may ask"
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
            />
          </div>
          <div className="col-span-2 flex flex-wrap items-center gap-3 sm:col-span-3">
            <button className="btn btn-primary" disabled={busy} onClick={save}>
              {busy ? 'Saving…' : editingId ? 'Save expense' : '+ Add expense'}
            </button>
            {formMsg && (
              <span role="alert" className="text-sm" style={{ color: 'var(--red)' }}>{formMsg}</span>
            )}
          </div>
        </div>
      )}

      {scoped.length > 0 && (
        <div className="card grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div>
            <label className="label" htmlFor="filter-period">Part of year</label>
            <select
              id="filter-period"
              className="select"
              value={period}
              disabled={year === 'all'}
              onChange={(e) => setPeriod(e.target.value)}
            >
              <option value="all">{year === 'all' ? 'Pick a year first' : 'Whole year'}</option>
              <optgroup label="Quarters">
                {PERIODS.filter((p) => p.value.startsWith('q')).map((p) => (
                  <option key={p.value} value={p.value}>{p.label}</option>
                ))}
              </optgroup>
              <optgroup label="Months">
                {PERIODS.filter((p) => p.value.startsWith('m')).map((p) => (
                  <option key={p.value} value={p.value}>{p.label}</option>
                ))}
              </optgroup>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="filter-line">Tax line</label>
            <select id="filter-line" className="select" value={lineFilter} onChange={(e) => setLineFilter(e.target.value)}>
              <option value="all">All lines</option>
              {linesInUse.keys.map((k) => (
                <option key={k} value={k}>{shortFor(k)}</option>
              ))}
              {linesInUse.legacy && <option value="legacy">Not on a line yet</option>}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="filter-paid">Paid with</label>
            <select id="filter-paid" className="select" value={payFilter} onChange={(e) => setPayFilter(e.target.value)}>
              <option value="all">Any</option>
              {PAYMENT_METHOD_KEYS.map((k) => (
                <option key={k} value={k}>{paymentShort(k)}</option>
              ))}
              <option value="none">Not recorded</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="filter-search">Search</label>
            <input
              id="filter-search"
              className="input"
              type="search"
              placeholder="Vendor, item, note"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 sm:col-span-4">
            <span className="text-sm" style={{ color: 'var(--text2)' }}>
              {filtered
                ? `Showing ${shown.length} of ${scoped.length} · ${formatCents(shownTotal)}`
                : `${scoped.length} ${scoped.length === 1 ? 'expense' : 'expenses'}`}
            </span>
            <div className="flex items-center gap-2">
              {filtered && (
                <button className="btn btn-sm" onClick={clearFilters}>Clear filters</button>
              )}
              <button className="btn btn-sm" disabled={shown.length === 0} onClick={exportCsv}>
                Export CSV
              </button>
            </div>
          </div>
        </div>
      )}

      {scoped.length > 0 && (
        <div className="card">
          <div className="flex items-center justify-between">
            <span className="label !mb-0">
              {year === 'all' ? 'All-time' : year} total
            </span>
            <span className="money text-lg font-bold" style={{ color: 'var(--orange)' }}>
              {formatCents(total)}
            </span>
          </div>
          {/* One chip per form line, in line order. Line numbers keep their
              own case ('27b', not '27B') inside the uppercase chip. */}
          {(byLine.partII.length > 0 || byLine.partV.length > 0) && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {byLine.partII.map(({ key, line, cents }) => (
                <span key={key} className="chip" style={{ background: 'var(--bg3)', color: 'var(--text2)' }}>
                  <span style={{ textTransform: 'none' }}>{line}</span> {shortFor(key)} {formatCents(cents)}
                </span>
              ))}
              {byLine.partV.map(({ key, cents }) => (
                <span key={key} className="chip" style={{ background: 'var(--bg3)', color: 'var(--text2)' }}>
                  <span style={{ textTransform: 'none' }}>{byLine.partVLine}</span> {shortFor(key)} {formatCents(cents)}
                </span>
              ))}
            </div>
          )}
          {/* Never a line-13 total: line 13 is depreciation from Form 4562,
              which the preparer works out from these purchase prices. */}
          {byLine.equipmentLarge != null && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm" style={{ color: 'var(--text2)' }}>
                For your preparer: equipment over $2,500 (Form 4562)
              </span>
              <span className="chip" style={{ background: 'var(--bg3)', color: 'var(--text2)' }}>
                {formatCents(byLine.equipmentLarge)}
              </span>
            </div>
          )}
          {byLine.legacy.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="text-sm" style={{ color: 'var(--text2)' }}>Not on a line yet:</span>
              {byLine.legacy.map(({ label, cents }) => (
                <span key={label} className="chip" style={{ background: 'var(--bg3)', color: 'var(--text2)' }}>
                  {label} {formatCents(cents)}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {listMsg && (
        <p role="alert" className="text-sm" style={{ color: 'var(--red)' }}>{listMsg}</p>
      )}

      {!expenses ? (
        <SkeletonList rows={4} height={56} />
      ) : scoped.length === 0 ? (
        <div className="card text-center" style={{ color: 'var(--text2)' }}>
          No expenses {year === 'all' ? 'yet' : `in ${year}`}. Tools, insurance, shop supplies —
          logging them here is what makes the profit reports real.
        </div>
      ) : (
        <div className="space-y-2">
          {shown.length === 0 && (
            <div className="card text-center" style={{ color: 'var(--text2)' }}>
              Nothing matches those filters.
            </div>
          )}
          {shown.map((e) => (
            <div key={e.id} className="card flex items-center justify-between gap-2 !py-3">
              <div className="min-w-0">
                <div className="truncate font-semibold">{e.description}</div>
                <div className="truncate text-sm" style={{ color: 'var(--text3)' }}>
                  {[formatDate(e.date), lineText(e), e.vendor, paymentShort(e.payment_method)].filter(Boolean).join(' · ')}
                </div>
                {e.notes && (
                  <div className="truncate text-sm" style={{ color: 'var(--text2)' }}>{e.notes}</div>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="money font-semibold">{formatCents(e.amount_cents)}</span>
                {e.storage_path && (
                  <button
                    className="btn btn-sm"
                    aria-label="View receipt"
                    onClick={async () => {
                      // Open the window synchronously — iOS discards the tap's
                      // popup permission across an await, which left this
                      // button silently dead on the phone.
                      const win = window.open('about:blank', '_blank')
                      const { data } = await supabase.storage
                        .from('receipts')
                        .createSignedUrl(e.storage_path!, 3600)
                      if (data?.signedUrl && win) win.location.href = data.signedUrl
                      else win?.close()
                    }}
                  >
                    receipt
                  </button>
                )}
                <button className="btn btn-sm" onClick={() => startEdit(e)}>✎</button>
                <button className="btn btn-sm btn-danger" onClick={() => remove(e.id)}>✕</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
