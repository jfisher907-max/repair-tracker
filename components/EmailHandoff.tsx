'use client'

// The Email button on an estimate and on an invoice, and the card that follows
// a tap on it. One copy, so the two papers cannot drift apart.
//
// The button is a mailto: link: it asks the device's own mail app to open with
// the email written out. That is right on a phone. On a computer the "mail
// app" is often one the shop's mail was never set up in, or nothing, and then
// the browser does nothing and tells the page nothing: the tap looked dead
// (Q021, 2026-11-30, on a Windows PC whose email links go to Outlook while the
// shop writes from Gmail). A page cannot find out whether a mail app opened,
// so the card never guesses. It shows after every tap and always offers the
// two ways that need no mail app: Gmail in the browser, and the text itself.
// A device that writes from Gmail can make that what the button does.

import { useState, type ReactNode } from 'react'
import { setEmailVia, useEmailVia } from '@/lib/email-via'
import { gmailComposeHref, isGmailAddress } from '@/lib/mailto'

export interface EmailDraft {
  to: string
  subject: string
  body: string
  /** The mailto: URL. */
  href: string
}

export function EmailButton({
  email,
  from,
  onTap,
}: {
  email: EmailDraft
  /** The shop's own address: which Google account writes it, in Gmail. */
  from?: string | null
  /** Runs on the tap, before the email opens. Return false to stop it. */
  onTap?: () => boolean | void
}) {
  const gmail = useEmailVia() === 'gmail'
  return (
    // A real link, not a script: the mail app (or the Gmail tab) opens from a
    // plain tap, which no browser blocks.
    <a
      className="btn btn-sm"
      href={gmail ? gmailComposeHref(email.to, email.subject, email.body, from) : email.href}
      target={gmail ? '_blank' : undefined}
      rel={gmail ? 'noopener noreferrer' : undefined}
      onClick={(e) => {
        if (onTap?.() === false) e.preventDefault()
      }}
    >
      Email
    </a>
  )
}

type Copied = 'body' | 'to' | 'subject'

export function EmailCard({
  email,
  from,
  what,
  customerName,
  onClose,
  children,
}: {
  email: EmailDraft
  from?: string | null
  /** The paper's own word, lower case: "estimate", "quote", "invoice". */
  what: string
  customerName: string
  onClose: () => void
  /** The page's own line about the tap (marked as sent, with its Undo). */
  children?: ReactNode
}) {
  const gmail = useEmailVia() === 'gmail'
  const [copied, setCopied] = useState<Copied | null>(null)
  // A browser may refuse the clipboard. Then the text is shown to copy by hand.
  const [showText, setShowText] = useState(false)

  async function copy(which: Copied, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(which)
      setShowText(false)
    } catch {
      setCopied(null)
      setShowText(true)
    }
  }

  const fromGmail = isGmailAddress(from) ? from!.trim() : null

  return (
    <div className="card space-y-2" role="status">
      {!email.to && (
        <p className="text-sm" style={{ color: 'var(--orange)' }}>
          No email on file for {customerName || 'this customer'}. Type it into the To line, and add it to their page
          for next time.
        </p>
      )}
      {children}
      <p className="text-sm">
        {gmail ? (
          // Said as what the button does, not as what just happened: the box
          // below may have been ticked a moment ago, after a tap that went to
          // the mail app.
          <>
            Gmail opens in a new tab with this {what} written out
            {fromGmail ? <>, from {fromGmail} if that account is signed in here</> : null}. If no tab opened, use Open
            in Gmail.
          </>
        ) : (
          <>
            Your mail app should be opening with this {what} written out. Nothing opened, or it is not the mail you
            send from? Use Gmail, or copy the email.
          </>
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {/* Always here, in either mode: it is also how the box below, once
            ticked, is put to use without tapping Email again. */}
        <a
          className="btn btn-sm"
          href={gmailComposeHref(email.to, email.subject, email.body, from)}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open in Gmail
        </a>
        <button type="button" className="btn btn-sm" onClick={() => void copy('body', email.body)}>
          Copy the email
        </button>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          OK
        </button>
      </div>
      {copied && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm" style={{ color: 'var(--green)' }}>
            {copied === 'body'
              ? 'Email text copied. Paste it into a new email.'
              : copied === 'to'
                ? 'Address copied.'
                : 'Subject copied.'}
          </span>
          {email.to && (
            <button type="button" className="btn btn-sm" onClick={() => void copy('to', email.to)}>
              Copy address
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={() => void copy('subject', email.subject)}>
            Copy subject
          </button>
        </div>
      )}
      {showText && (
        <label className="block space-y-1">
          <span className="text-sm" style={{ color: 'var(--orange)' }}>
            This browser would not copy it. Select the text below and copy it yourself.
          </span>
          <textarea
            className="textarea"
            readOnly
            rows={8}
            value={`To: ${email.to}\nSubject: ${email.subject}\n\n${email.body}`}
            onFocus={(e) => e.currentTarget.select()}
          />
        </label>
      )}
      <label className="flex min-h-[44px] items-center gap-2 text-sm" style={{ color: 'var(--text2)' }}>
        <input type="checkbox" checked={gmail} onChange={(e) => setEmailVia(e.target.checked ? 'gmail' : 'app')} />
        On this device, the Email button opens Gmail
      </label>
    </div>
  )
}
