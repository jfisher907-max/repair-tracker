'use client'

// The Email button on an estimate, an invoice and an inspection report, and
// the card it opens. One copy, so the papers cannot drift apart.
//
// The button opens the card and nothing else (owner, 2026-12-07: "Whenever i
// select email on the invoice, it tries to automatically open the outlook
// app"). It used to be a mailto: link, which hands the email to whatever mail
// app the device has: right on his iPhone, wrong on the shop PC, where Windows
// gives email links to Outlook and the shop writes from Gmail. The card lays
// the email out in its three parts, the address, the subject and the text,
// each with its own Copy, to paste into a new email wherever he writes it.
// Opening it already written out, in Gmail or in the device's mail app, is
// still offered further down, for a device where that works.
//
// The card also says which address the email should leave from (owner,
// 2026-12-01: "it also doesn't show me which email address the report will be
// sent from"): the shop's own address, from Settings.
//
// `onSend` runs the first time the text leaves the card (Copy the email, or
// either Open), never when the card only opens: the text carries the
// customer's link, so that is the moment it can reach them, and the page marks
// a draft sent then. Copying the address or the subject alone marks nothing.

import { useRef, useState, type ReactNode } from 'react'
import { gmailHandoff } from '@/lib/mailto'

export interface EmailDraft {
  to: string
  subject: string
  body: string
  /** The mailto: URL. */
  href: string
}

export function EmailButton({
  size = 'sm',
  onTap,
}: {
  /** 'md' where it sits in a row of full-size buttons (the report's page). */
  size?: 'sm' | 'md'
  /** Opens the page's card. Nothing else happens on the tap. */
  onTap: () => void
}) {
  return (
    <button type="button" className={size === 'md' ? 'btn' : 'btn btn-sm'} onClick={onTap}>
      Email
    </button>
  )
}

type Part = 'to' | 'subject' | 'body'

const COPIED_WORDS: Record<Part, string> = {
  to: 'Address copied.',
  subject: 'Subject copied.',
  body: 'Email text copied.',
}

export function EmailCard({
  email,
  from,
  what,
  customerName,
  onSend,
  onClose,
  children,
}: {
  email: EmailDraft
  /** The shop's own address: the one to send from, and Gmail's account. */
  from?: string | null
  /** The paper's own word, lower case: "estimate", "quote", "invoice". */
  what: string
  customerName: string
  /** Once per card, when the text first leaves it (see the top of the file). */
  onSend?: () => void
  onClose: () => void
  /** The page's own line about the email (marked as sent, with its Undo). */
  children?: ReactNode
}) {
  const [copied, setCopied] = useState<Part | null>(null)
  // A browser may refuse the clipboard. Every part is on the card as text, so
  // it can still be selected and copied by hand.
  const [refused, setRefused] = useState(false)
  const sent = useRef(false)

  function sending() {
    if (sent.current) return
    sent.current = true
    onSend?.()
  }

  async function copy(part: Part, text: string) {
    if (part === 'body') sending()
    try {
      await navigator.clipboard.writeText(text)
      setCopied(part)
      setRefused(false)
    } catch {
      setCopied(null)
      setRefused(true)
    }
  }

  const shopAddress = from?.trim() || null
  // Gmail's own address for this email. One too long for it opens Gmail with
  // the To and Subject only, and the card says the text has to be pasted.
  const inGmail = gmailHandoff(email.to, email.subject, email.body, from)
  const label = { color: 'var(--text3)' }

  return (
    <section className="card space-y-3" aria-label={`Email this ${what}`}>
      {children}
      <p className="text-sm">
        Copy each part into a new email
        {shopAddress ? (
          <>
            {' '}
            from <b className="break-words">{shopAddress}</b>
          </>
        ) : null}
        .
      </p>

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm" style={label}>
            To
          </span>
          {email.to && (
            <button type="button" className="btn btn-sm" onClick={() => void copy('to', email.to)}>
              {copied === 'to' ? 'Copied' : 'Copy address'}
            </button>
          )}
        </div>
        {email.to ? (
          <p className="select-all break-words text-sm">{email.to}</p>
        ) : (
          <p className="text-sm" style={{ color: 'var(--orange)' }}>
            No email on file for {customerName || 'this customer'}. Type their address into the new email, and add
            it to their page for next time.
          </p>
        )}
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm" style={label}>
            Subject
          </span>
          <button type="button" className="btn btn-sm" onClick={() => void copy('subject', email.subject)}>
            {copied === 'subject' ? 'Copied' : 'Copy subject'}
          </button>
        </div>
        <p className="select-all break-words text-sm">{email.subject}</p>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm" style={label}>
            Email
          </span>
          <button type="button" className="btn btn-sm" onClick={() => void copy('body', email.body)}>
            {copied === 'body' ? 'Copied' : 'Copy the email'}
          </button>
        </div>
        <textarea
          className="textarea text-sm"
          readOnly
          rows={6}
          aria-label="The email's text"
          value={email.body}
          onFocus={(e) => e.currentTarget.select()}
        />
      </div>

      {/* Said aloud for a screen reader; the button's own word says it on screen. */}
      <p className="sr-only" role="status">
        {copied ? COPIED_WORDS[copied] : ''}
      </p>
      {refused && (
        <p className="text-sm" role="alert" style={{ color: 'var(--orange)' }}>
          This browser would not copy it. Select the text above and copy it yourself.
        </p>
      )}

      <div className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--gs-line)' }}>
        <p className="text-sm" style={{ color: 'var(--text2)' }}>
          Or open it already written out:
        </p>
        {!inGmail.whole && (
          <p className="text-sm" style={{ color: 'var(--orange)' }}>
            This {what} is too long for Gmail to open written out. Open in Gmail fills in the address and the
            subject; copy the email and paste the text in.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <a className="btn btn-sm" href={inGmail.href} target="_blank" rel="noopener noreferrer" onClick={sending}>
            Open in Gmail
          </a>
          {/* The device's own mail app: his iPhone's works; the shop PC's is
              Outlook. A link, so it opens from a plain tap. */}
          <a className="btn btn-sm" href={email.href} onClick={sending}>
            Open in mail app
          </a>
        </div>
      </div>

      <div className="flex justify-end">
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Done
        </button>
      </div>
    </section>
  )
}
