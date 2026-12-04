/**
 * Shown beside a card button only in a rehearsal (lib/card-offer 'test'): the
 * site is on Stripe's test keys and this is the owner's own signed-in browser.
 * It carries its own colours, so it reads the same on the invoice's dark band
 * and inside the estimate's deposit card.
 */
export default function CardTestNote({ paper }: { paper: 'invoice' | 'estimate' }) {
  return (
    <p
      role="note"
      className="no-print w-full max-w-sm rounded-lg px-3 py-2 text-xs"
      style={{ background: '#2a2110', border: '1px solid #8a6a1f', color: '#f7dca4', lineHeight: 1.5 }}
    >
      <b>Test mode. Only you see this button.</b> You are signed in on this device and the site is
      on Stripe’s test keys; customers are shown no card button. Pay with Stripe’s test card{' '}
      <b className="money">4242 4242 4242 4242</b>, any future date, any CVC. No real money moves,
      {paper === 'invoice'
        ? ' but the payment is recorded on the job like a real one, so use a test invoice.'
        : ' but the deposit is recorded like a real one, so use a test estimate.'}
    </p>
  )
}
