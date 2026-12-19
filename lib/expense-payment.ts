/**
 * How an expense was paid (0079). The keys are the CHECK on
 * expenses.payment_method; keep the two lists in step. Null on a row means
 * "not recorded": rows saved before 0079, and Stripe fees booked by
 * book_stripe_fee.
 */
export const PAYMENT_METHODS = {
  card: 'Card',
  cash: 'Cash',
  check: 'Check',
  store_account: 'Store account (O’Reilly, NAPA…)',
  bank: 'Bank transfer / online',
  personal: 'Personal money',
  other: 'Other',
} as const

export type PaymentMethod = keyof typeof PAYMENT_METHODS

export const PAYMENT_METHOD_KEYS = Object.keys(PAYMENT_METHODS) as PaymentMethod[]

export function isPaymentMethod(v: unknown): v is PaymentMethod {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(PAYMENT_METHODS, v)
}

/** The label for a stored key; '' for null or anything not on the list. */
export function paymentLabel(v: string | null | undefined): string {
  return isPaymentMethod(v) ? PAYMENT_METHODS[v] : ''
}

/** The short form for a list row: 'Store account' rather than the picker's
 *  longer label. */
export function paymentShort(v: string | null | undefined): string {
  if (v === 'store_account') return 'Store account'
  if (v === 'bank') return 'Bank'
  return paymentLabel(v)
}

/** expenses.notes stops here (expenses_notes_length_check, 0079). */
export const EXPENSE_NOTES_MAX = 2000
