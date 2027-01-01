'use client'

// Whether an estimate or an invoice went out, said by the one person who
// knows. One copy, so the papers cannot drift apart.
//
// Owner, 2026-12-31: "I don't want to accidentally say a link has been sent if
// it hasn't for sure been sent". The website never sends anything itself: a
// text or an email app does, and it does not report back. So nothing on these
// pages marks a draft sent on its own. Sharing the link or copying the email's
// text asks the question below, and the answer is his. The customer opening
// the link also settles it, in the database (0082).

/** What is showing, and where: under the page's buttons, or in the Email card. */
export type SendNote = { kind: 'ask' | 'marked'; from: 'page' | 'email' } | null

/** Shown on a draft only. For a link that went out some other way. */
export function MarkSentButton({ onMark }: { onMark: () => void }) {
  return (
    <button type="button" className="btn btn-sm" onClick={onMark}>
      Mark as sent
    </button>
  )
}

/** The link or the email's text just left the page. Did it reach anyone? */
export function AskSent({
  number,
  customer,
  until,
  onYes,
  onNotYet,
}: {
  /** The paper's number: "INV-012", "Q034". */
  number: string
  /** The customer's first name, or "the customer". */
  customer: string
  /** What a draft is waiting for, in the page's own words. */
  until: string
  onYes: () => void
  onNotYet: () => void
}) {
  return (
    <div
      className="panel-in space-y-2 rounded-lg p-3 text-sm"
      style={{ background: 'var(--status-wait-bg)', color: 'var(--status-wait-fg)' }}
      role="status"
    >
      <p className="font-semibold">{`Did ${number} go out to ${customer}?`}</p>
      <p>{until}</p>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-sm btn-primary" onClick={onYes}>
          Yes, mark as sent
        </button>
        <button type="button" className="btn btn-sm" onClick={onNotYet}>
          Not yet
        </button>
      </div>
    </div>
  )
}

/** What marking it did, in the page's own words, with the way back. */
export function MarkedSent({ words, onUndo }: { words: string; onUndo: () => void }) {
  return (
    <div className="panel-in flex flex-wrap items-center gap-2 text-sm" role="status">
      <span>{words}</span>
      <button type="button" className="btn btn-sm" onClick={onUndo}>
        Undo
      </button>
    </div>
  )
}
