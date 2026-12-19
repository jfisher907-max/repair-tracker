import type { Expense } from '@/lib/types'
import { labelFor, rowLine } from '@/lib/schedule-c'
import { paymentLabel } from '@/lib/expense-payment'

/**
 * Expenses as a CSV for tax time: one row per expense, oldest first, with the
 * Schedule C line for that expense's own tax year. Amounts are dollars with
 * two decimals (the CSV is for a spreadsheet or a preparer, not the database).
 */

const HEADER = [
  'Date', 'Vendor', 'Description', 'Schedule C line', 'Category', 'Amount',
  'Paid with', 'Notes', 'Receipt attached',
]

/** A cell, quoted when needed. A text cell that opens with = + - @ (or a tab
 *  or return) gets a leading apostrophe so a spreadsheet shows it as text and
 *  never runs it as a formula. Amounts are written by us and skip this. */
function cell(value: string, text = true): string {
  let s = value
  if (text && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

function dollars(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

export function expensesCsv(rows: readonly Expense[]): string {
  const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date) || a.created_at.localeCompare(b.created_at))
  const lines = [HEADER.join(',')]
  let total = 0
  for (const e of sorted) {
    total += e.amount_cents
    lines.push([
      cell(e.date),
      cell(e.vendor ?? ''),
      cell(e.description),
      cell(rowLine(e.category, Number(e.date.slice(0, 4))) ?? ''),
      cell(labelFor(e.category)),
      cell(dollars(e.amount_cents), false),
      cell(paymentLabel(e.payment_method)),
      cell(e.notes ?? ''),
      e.storage_path ? 'Yes' : 'No',
    ].join(','))
  }
  lines.push(['', '', 'Total', '', '', cell(dollars(total), false), '', '', ''].join(','))
  // Excel reads a UTF-8 CSV correctly only with the byte-order mark.
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}
