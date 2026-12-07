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
  // Paid, then refunded or disputed in Stripe: nothing to thank anyone for and
  // nothing to wait on. The document is shown as the shop's ledger has it.
  if (body.payment_status === 'refunded') return { state: 'idle', remember: false, tipCents: 0 }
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
/** When Stripe could not be asked what became of a checkout: how many more
 *  times the page asks by itself, and how long it waits between them. */
const ASK_AGAIN_TIMES = 3
const ASK_AGAIN_MS = 3000
/** What a customer reads when the checkout could not be opened and the server
 *  gave no reason of its own (it did not answer at all, or not in words). */
export const CHECKOUT_NOT_OPENED = 'The card checkout could not be opened. Please try again in a minute.'
type DocKind = 'invoice' | 'quote'
const memoryKey = (kind: string, token: string) => `wnt-card-return:${kind}:${token}`
const openedKey = (kind: string, token: string) => `wnt-card-opened:${kind}:${token}`

/** A checkout session id kept under `key`, or '' (also when storage is off). */
function kept(store: 'localStorage' | 'sessionStorage', key: string): string {
  try {
    const cs = window[store].getItem(key) ?? ''
    return SESSION_ID.test(cs) ? cs : ''
  } catch {
    // Storage switched off (private mode): the page works as it did without it.
    return ''
  }
}

function keep(store: 'localStorage' | 'sessionStorage', key: string, cs: string | null) {
  try {
    if (cs) window[store].setItem(key, cs)
    else window[store].removeItem(key)
  } catch {
    // As above.
  }
}

/** The checkout this browser still has to ask about for this document, or ''.
 *  Kept across visits: money has or may have moved. */
const remembered = (kind: string, token: string) => kept('localStorage', memoryKey(kind, token))
const setRemembered = (kind: string, token: string, cs: string | null) =>
  keep('localStorage', memoryKey(kind, token), cs)

/** The checkout this TAB opened and has not yet heard about, or ''. Kept only
 *  for the tab's life, so a visit another day starts clean. */
const opened = (kind: string, token: string) => kept('sessionStorage', openedKey(kind, token))
const setOpened = (kind: string, token: string, cs: string | null) =>
  keep('sessionStorage', openedKey(kind, token), cs)

/**
 * Leave for Stripe's page, noting first which checkout this tab opened.
 *
 * Stripe's own back arrow returns the customer to `?canceled=1`. The browser's
 * back button, and a swipe back on a phone, do not: they bring this page back
 * with nothing in the URL to say where the customer has been. The note is how
 * the page knows to ask Stripe what became of that checkout, so that either
 * way back reads "No charge was made" when none was (and reads as paid when
 * the customer did pay and then came back this way).
 */
export function leaveForCheckout(kind: DocKind, token: string, answer: { url: string; cs?: unknown }) {
  if (typeof answer.cs === 'string' && SESSION_ID.test(answer.cs)) setOpened(kind, token, answer.cs)
  window.location.href = answer.url
}

/**
 * Which checkout a freshly loaded page asks about, most pressing first: the
 * one Stripe just sent back in the URL; else one this browser was left waiting
 * on (`memory`: money has or may have moved); else the one this tab opened and
 * has not heard about (`tab`). Pure, so it is tested without a browser.
 *
 * A return flag with no session id, or with something that is not one, is a
 * hand-made URL and is not taken as anything: the notes still stand.
 */
export function checkoutToAskAbout(
  search: string,
  flag: 'paid' | 'deposit',
  memory: string,
  tab: string,
): { returning: boolean; backedOut: boolean; cs: string; waitedBefore: boolean } {
  const params = new URLSearchParams(search)
  const returning = params.has(flag)
  const backedOut = params.has('canceled')
  const named = returning ? (params.get('cs') ?? '') : ''
  const fromUrl = SESSION_ID.test(named) ? named : ''
  const fromMemory = fromUrl ? '' : memory
  const fromTab = fromUrl || fromMemory ? '' : tab
  return {
    returning,
    backedOut,
    cs: fromUrl || fromMemory || fromTab,
    // Remembered from an earlier visit: this browser has already sat through
    // the wait once.
    waitedBefore: !!fromMemory,
  }
}

/**
 * After the customer comes back from Stripe, by any road, reconcile with
 * Stripe directly through /api/pay/session-state instead of hoping the webhook
 * beat the redirect — then re-read the document a few times so the balance on
 * screen catches up with the ledger.
 *
 * The roads back, and which checkout is asked about on each:
 *   - Stripe's redirect after paying (`?paid=1&cs=…` / `?deposit=1&cs=…`): the
 *     session in the URL.
 *   - Stripe's back arrow (`?canceled=1`), the browser's back button, a swipe
 *     back, or a reload: the session this tab noted when it left
 *     (leaveForCheckout). Stripe's answer, not the URL, decides what is said.
 *   - A later visit: a session this browser was left waiting on (below).
 *
 * A checkout Stripe says was paid, that the ledger has not been seen to take,
 * is remembered in this browser and asked about again on the next visit. A
 * reload therefore re-checks (and re-tries the write) instead of drawing the
 * pay button over money that already moved.
 *
 * A page the browser brings back from its back/forward cache is not mounted
 * again: it returns exactly as it was left. `pageshow` is the only word it
 * gets, so the same reconciliation runs from there, and the document is read
 * again because the figures on screen are as old as the moment it was left.
 *
 * StrictMode-safe: the URL is read and scrubbed exactly once and the decision
 * is cached in a ref, so the dev-mode setup→cleanup→setup double-invoke
 * reproduces the same reconciliation instead of reading an already-scrubbed
 * (empty) URL on the second pass and getting stuck.
 */
export function useCheckoutReturn(opts: {
  token: string
  kind: DocKind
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
    // The reconciliation in flight. A newer one, or unmount, calls it off.
    let current: { cancelled: boolean; timer?: ReturnType<typeof setInterval> } | null = null

    function stop() {
      if (!current) return
      current.cancelled = true
      if (current.timer) clearInterval(current.timer)
      current = null
    }

    function reconcile(cs: string, waitedBefore: boolean) {
      stop()
      const mine: { cancelled: boolean; timer?: ReturnType<typeof setInterval> } = { cancelled: false }
      current = mine
      setState('checking')

      async function safeReload() {
        if (mine.cancelled) return
        await reloadRef.current()
      }

      async function ask(): Promise<SessionStateAnswer> {
        try {
          const res = await fetch(
            `/api/pay/session-state?cs=${encodeURIComponent(cs)}&token=${encodeURIComponent(token)}&kind=${kind}`,
          )
          const body: unknown = await res.json().catch(() => null)
          return { ok: res.ok, status: res.status, body }
        } catch {
          // Could not reach the server: stateFromAnswer(null) says so.
          return null
        }
      }

      /** Keep or drop this browser's notes, and show what the answer means. */
      function take(next: ReturnType<typeof stateFromAnswer>) {
        // Each note is dropped only by an answer about the checkout it names:
        // an answer about some other session (a hand-made link) clears nothing.
        if (next.remember) setRemembered(kind, token, cs)
        else if (remembered(kind, token) === cs) setRemembered(kind, token, null)
        // Answered, or handed to the longer memory just above: the tab's own
        // note about this checkout has done its work.
        if (opened(kind, token) === cs) setOpened(kind, token, null)
        if (next.tipCents > 0) onTipRef.current?.(next.tipCents)
        // Still not in the ledger on a later visit: no "will update in a moment"
        // a second time, straight to the words that say what is going on.
        setState(next.state === 'paid' && waitedBefore ? 'unposted' : next.state)
      }

      async function run() {
        let next = stateFromAnswer(await ask())
        if (mine.cancelled) return
        take(next)
        await safeReload()
        // Could not ask: try again a few times before leaving it there. Someone
        // who backed out without paying would otherwise read "please do not pay
        // again" until they thought to reload the page. The words on screen stay
        // as they are meanwhile, and change only when there is an answer.
        for (let again = 0; next.state === 'unconfirmed' && again < ASK_AGAIN_TIMES; again++) {
          await new Promise((resolve) => setTimeout(resolve, ASK_AGAIN_MS))
          if (mine.cancelled) return
          const later = stateFromAnswer(await ask())
          if (mine.cancelled) return
          if (later.state === 'unconfirmed') continue
          next = later
          take(next)
          await safeReload()
        }
        if (mine.cancelled) return
        // No money moved: the document on screen is already right.
        if (next.state === 'idle' || next.state === 'none') return
        // The ledger write (ours or the webhook's) is async relative to the
        // redirect; re-read a few times so the figures on screen catch up.
        let tries = 0
        mine.timer = setInterval(async () => {
          tries += 1
          await safeReload()
          if (tries >= 5 || mine.cancelled) {
            clearInterval(mine.timer)
            // Stripe took it and ten seconds on the ledger still has not: say so
            // in different words. (If it did post meanwhile, the page reads the
            // document as paid and never shows them.)
            if (!mine.cancelled && next.state === 'paid') setState('unposted')
          }
        }, 2000)
      }
      run()
    }

    if (captured.current === null) {
      const found = checkoutToAskAbout(window.location.search, flag, remembered(kind, token), opened(kind, token))
      captured.current = { backedOut: found.backedOut, cs: found.cs, waitedBefore: found.waitedBefore }
      if (found.returning || found.backedOut) {
        window.history.replaceState({}, '', window.location.pathname)
      }
    }
    const decision = captured.current
    if (decision.cs) {
      reconcile(decision.cs, decision.waitedBefore)
    } else if (decision.backedOut) {
      // Stripe's back arrow, in a browser that keeps no note (storage off):
      // nothing to ask about, and the page says no charge was made.
      setState('none')
    }

    // Brought back by the back button or a swipe: see the note above.
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return
      void reloadRef.current()
      // The checkout this tab left for; else one this browser is still waiting
      // to hear about (a page left on "could not check", then come back to).
      const tab = opened(kind, token)
      const cs = tab || remembered(kind, token)
      if (cs) reconcile(cs, !tab)
    }
    window.addEventListener('pageshow', onShow)

    return () => {
      stop()
      window.removeEventListener('pageshow', onShow)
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
