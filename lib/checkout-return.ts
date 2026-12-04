'use client'

import { useEffect, useRef, useState } from 'react'

export type CheckoutReturnState =
  /** Not returning from Checkout. */
  | 'idle'
  /** Came back with a session id; asking Stripe what happened. */
  | 'checking'
  /** Stripe says paid and the ledger has it. */
  | 'recorded'
  /** Stripe says paid; the ledger write is still pending (webhook will land). */
  | 'paid'
  /** Session complete but the payment method is still processing. */
  | 'processing'
  /** Customer backed out, or Stripe says the session was not paid. */
  | 'none'
  /** Stripe says paid, and the ledger still has not taken it after the wait. */
  | 'unposted'
  /** Came back from Checkout, and Stripe could not be asked what happened. */
  | 'unconfirmed'

/** What /api/pay/session-state answered, or null when it could not be reached. */
export type SessionStateAnswer = { ok: boolean; status: number; body: unknown } | null

/**
 * What the answer means for the page. Pure, so it is tested without a browser.
 *
 * `remember` says whether this checkout must be asked about again on the next
 * visit: yes whenever money has or may have moved and the ledger is not known
 * to have it. That is what keeps a reload from offering "Pay" over a payment
 * Stripe already took.
 *
 * Nothing here thanks anyone on the URL's say-so: "paid" comes only from
 * Stripe's own answer about a session that belongs to this document.
 */
export function stateFromAnswer(answer: SessionStateAnswer): {
  state: CheckoutReturnState
  remember: boolean
  tipCents: number
} {
  // Our own server did not answer, or answered with a fault: unknown, ask again.
  if (!answer || (!answer.ok && answer.status >= 500)) {
    return { state: 'unconfirmed', remember: true, tipCents: 0 }
  }
  const body = (answer.body ?? {}) as {
    enabled?: unknown
    status?: unknown
    payment_status?: unknown
    recorded?: unknown
    tip_cents?: unknown
  }
  // Not a checkout of this document (or cards are not set up): nothing moved.
  if (!answer.ok || !body.enabled) return { state: 'idle', remember: false, tipCents: 0 }
  if (body.payment_status === 'paid') {
    const tip = body.tip_cents
    const tipCents = typeof tip === 'number' && Number.isSafeInteger(tip) && tip > 0 ? tip : 0
    return body.recorded === true
      ? { state: 'recorded', remember: false, tipCents }
      : { state: 'paid', remember: true, tipCents }
  }
  if (body.status === 'complete') return { state: 'processing', remember: true, tipCents: 0 }
  return { state: 'none', remember: false, tipCents: 0 }
}

/**
 * The words a customer reads on the way back from Checkout while the document
 * does not yet read as paid. `what` is the thing being paid ("payment",
 * "deposit") and `paper` the document's own word ("invoice", "estimate").
 */
export function returnWords(state: CheckoutReturnState, what: 'payment' | 'deposit', paper: string): string {
  switch (state) {
    case 'checking':
      return `Checking on your ${what}…`
    case 'processing':
      return 'Your payment is processing — this page will update once it clears.'
    case 'unconfirmed':
      return `We could not check on your ${what} just now. If you finished paying, it will show here soon. Please do not pay again before it does.`
    case 'unposted':
      return (
        `✓ Your ${what} went through — thank you. It has not shown up on this ${paper} yet. Please do not pay again. ` +
        (what === 'deposit'
          ? 'If this page still asks for it tomorrow, let the shop know.'
          : 'If this page still shows a balance tomorrow, let the shop know.')
      )
    default:
      return what === 'deposit'
        ? '✓ Payment received — recording it now…'
        : '✓ Payment received — thank you. This page will update in a moment.'
  }
}

const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]+$/
const memoryKey = (kind: string, token: string) => `wnt-card-return:${kind}:${token}`

/** The checkout this browser still has to ask about for this document, or ''. */
function remembered(kind: string, token: string): string {
  try {
    const cs = window.localStorage.getItem(memoryKey(kind, token)) ?? ''
    return SESSION_ID.test(cs) ? cs : ''
  } catch {
    // Storage switched off (private mode): the page works as it did without it.
    return ''
  }
}

function setRemembered(kind: string, token: string, cs: string | null) {
  try {
    if (cs) window.localStorage.setItem(memoryKey(kind, token), cs)
    else window.localStorage.removeItem(memoryKey(kind, token))
  } catch {
    // As above.
  }
}

/**
 * After Stripe sends the customer back (`?paid=1&cs=…` or `?deposit=1&cs=…`),
 * reconcile with Stripe directly through /api/pay/session-state instead of
 * hoping the webhook beat the redirect — then re-read the document a few
 * times so the balance on screen catches up with the ledger.
 *
 * A checkout Stripe says was paid, that the ledger has not been seen to take,
 * is remembered in this browser and asked about again on the next visit. A
 * reload therefore re-checks (and re-tries the write) instead of drawing the
 * pay button over money that already moved.
 *
 * StrictMode-safe: the URL is read and scrubbed exactly once and the decision
 * is cached in a ref, so the dev-mode setup→cleanup→setup double-invoke
 * reproduces the same reconciliation instead of reading an already-scrubbed
 * (empty) URL on the second pass and getting stuck.
 */
export function useCheckoutReturn(opts: {
  token: string
  kind: 'invoice' | 'quote'
  flag: 'paid' | 'deposit'
  reload: () => Promise<void> | void
  /** Told the tip the customer added to a payment Stripe confirms, if any. */
  onTip?: (cents: number) => void
}): CheckoutReturnState {
  const { token, kind, flag, reload, onTip } = opts
  const [state, setState] = useState<CheckoutReturnState>('idle')
  // The URL decision, captured once. null = not yet read.
  const captured = useRef<{ backedOut: boolean; cs: string; waitedBefore: boolean } | null>(null)
  // Latest reload, so the effect can stay mount-only without going stale.
  const reloadRef = useRef(reload)
  const onTipRef = useRef(onTip)
  useEffect(() => {
    reloadRef.current = reload
    onTipRef.current = onTip
  })

  useEffect(() => {
    if (captured.current === null) {
      const params = new URLSearchParams(window.location.search)
      const returning = params.has(flag)
      const backedOut = params.has('canceled')
      // The session to ask about: the one Stripe just sent back, else one this
      // browser was left waiting on. A return flag with no session id is a
      // hand-made URL and is not taken as anything.
      const fromUrl = returning ? (params.get('cs') ?? '') : ''
      captured.current = {
        backedOut,
        cs: fromUrl || remembered(kind, token),
        // Remembered from an earlier visit: this browser has already sat
        // through the wait once.
        waitedBefore: !fromUrl,
      }
      if (returning || backedOut) {
        window.history.replaceState({}, '', window.location.pathname)
      }
    }
    const decision = captured.current
    if (!decision.cs) {
      // Backed out of Checkout (to change the tip, say): nothing to reconcile,
      // but the page says no charge was made. Otherwise stay idle.
      if (decision.backedOut) setState('none')
      return
    }

    let cancelled = false
    let timer: ReturnType<typeof setInterval> | undefined
    setState('checking')

    async function safeReload() {
      if (cancelled) return
      await reloadRef.current()
    }

    async function run() {
      let answer: SessionStateAnswer = null
      try {
        const res = await fetch(
          `/api/pay/session-state?cs=${encodeURIComponent(decision.cs)}&token=${encodeURIComponent(token)}&kind=${kind}`,
        )
        const body: unknown = await res.json().catch(() => null)
        answer = { ok: res.ok, status: res.status, body }
      } catch {
        // Could not reach the server: stateFromAnswer(null) says so.
      }
      if (cancelled) return
      const next = stateFromAnswer(answer)
      setRemembered(kind, token, next.remember ? decision.cs : null)
      if (next.tipCents > 0) onTipRef.current?.(next.tipCents)
      // Still not in the ledger on a later visit: no "will update in a moment"
      // a second time, straight to the words that say what is going on.
      setState(next.state === 'paid' && decision.waitedBefore ? 'unposted' : next.state)
      await safeReload()
      if (cancelled) return
      // No money moved: the document on screen is already right.
      if (next.state === 'idle' || next.state === 'none') return
      // The ledger write (ours or the webhook's) is async relative to the
      // redirect; re-read a few times so the figures on screen catch up.
      let tries = 0
      timer = setInterval(async () => {
        tries += 1
        await safeReload()
        if (tries >= 5 || cancelled) {
          clearInterval(timer)
          // Stripe took it and ten seconds on the ledger still has not: say so
          // in different words. (If it did post meanwhile, the page reads the
          // document as paid and never shows them.)
          if (!cancelled && next.state === 'paid') setState('unposted')
        }
      }, 2000)
    }
    run()

    return () => {
      cancelled = true
      if (timer) clearInterval(timer)
    }
    // Mount-only: the URL is captured once in the ref above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return state
}

/**
 * Run `restore` when the browser brings this page back from its back/forward
 * cache (a swipe back from Stripe's page on a phone). The page comes back
 * exactly as it was left, so a button left on "Opening secure checkout…"
 * would otherwise stay that way until a reload.
 */
export function usePageRestored(restore: () => void) {
  const restoreRef = useRef(restore)
  useEffect(() => {
    restoreRef.current = restore
  })
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) restoreRef.current()
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [])
}
