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
  const unknown = { state: 'unconfirmed', remember: true, tipCents: 0 } as const
  const nothingMoved = { state: 'idle', remember: false, tipCents: 0 } as const
  // Our own server did not answer: unknown, ask again.
  if (!answer) return unknown
  const body =
    answer.body && typeof answer.body === 'object'
      ? (answer.body as {
          enabled?: unknown
          error?: unknown
          status?: unknown
          payment_status?: unknown
          recorded?: unknown
          tip_cents?: unknown
        })
      : null
  if (!answer.ok) {
    // "Nothing moved" is said only by this site's own route, in its own words:
    // 404 (not a checkout of this document) or 400 (not a checkout id at all).
    // Anything else that is not a yes says nothing about the money: a fault, a
    // time-out, or a refusal from in front of the site (a rate limit, a
    // "checking your browser" page). Reading those as "nothing moved" would
    // put the pay button back over a payment Stripe may have taken.
    const ours = (answer.status === 404 || answer.status === 400) && typeof body?.error === 'string'
    return ours ? nothingMoved : unknown
  }
  // A yes that is not this route's answer at all: unknown as well.
  if (!body || typeof body.enabled !== 'boolean') return unknown
  // Cards are not set up on this server: nothing moved.
  if (!body.enabled) return nothingMoved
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
      // For both people who can be reading it: the one who paid, and the one
      // who backed out and is waiting for the pay button to come back.
      return (
        `We could not check on your ${what} just now, and this page keeps trying. ` +
        'If you finished paying, it will show here soon. Please do not pay again before it does. ' +
        'If you did not finish, nothing was charged, and you can pay once this message clears.'
      )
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
/**
 * When Stripe could not be asked what became of a checkout: how long the page
 * waits before each time it asks again by itself. Three quick tries for a
 * blip, then slower; the last wait is used from then on, so the page keeps
 * asking for as long as it is open and says it "keeps trying". The page also
 * asks at once when the phone gets its signal back or the customer returns to
 * the tab.
 */
const ASK_AGAIN_WAITS_MS: readonly number[] = [
  3000, 3000, 3000, 15000, 15000, 15000, 15000,
  60000, 60000, 60000, 60000, 60000, 60000, 60000, 60000, 60000, 60000,
  300000,
]
/** How long the page waits for an answer about a checkout, and for one to open
 *  (longer than the server's own two tries at Stripe: see the session route). */
const ASK_LIMIT_MS = 20000
export const OPEN_LIMIT_MS = 25000
/** How long a re-read of the document may hold up the next question to Stripe. */
const REREAD_LIMIT_MS = 15000
/** What a customer reads when the checkout could not be opened and the server
 *  gave no reason of its own (it did not answer at all, or not in words). */
export const CHECKOUT_NOT_OPENED = 'The card checkout could not be opened. Please try again in a minute.'

/** What one of this site's own routes answered: whether it said yes, its
 *  status, and its JSON (null when the answer was not JSON at all). */
export type RouteAnswer = { ok: boolean; status: number; body: unknown }

/**
 * `fetch` of one of this site's JSON routes that gives up after `ms`, so a page
 * is never left on "Opening secure checkout…" or "Checking on your payment…"
 * for as long as a stalled connection cares to last. The limit covers the
 * whole answer, the body included: headers can arrive and the rest never
 * follow. Giving up rejects, like any other failed request.
 */
export async function fetchJsonWithLimit(url: string, ms: number, init?: RequestInit): Promise<RouteAnswer> {
  const control = new AbortController()
  const timer = setTimeout(() => control.abort(), ms)
  try {
    const res = await fetch(url, { ...init, signal: control.signal })
    let body: unknown = null
    try {
      body = await res.json()
    } catch (e) {
      // Out of time while the body was still arriving: no answer at all.
      if (control.signal.aborted) throw e
      // An answer that is not JSON (a server fault page): no body.
    }
    return { ok: res.ok, status: res.status, body }
  } finally {
    clearTimeout(timer)
  }
}

/** Waits for `work`, but no longer than `ms`. The work is not stopped: it is
 *  only no longer waited for. Never rejects. */
function waitAtMost(work: Promise<void> | void, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    Promise.resolve(work).then(done, done)
  })
}

/**
 * A reason the server gave, as a sentence a customer reads: the routes answer
 * in fragments ("this invoice is already paid").
 */
export function asSentence(words: string): string {
  const text = words.trim()
  if (!text) return text
  const capital = text.charAt(0).toUpperCase() + text.slice(1)
  return /[.!?…]$/.test(capital) ? capital : `${capital}.`
}

/** Resolves after `ms`, or sooner when the device comes back online or the
 *  customer returns to this tab: both are the moment to ask again. */
function waitOrWake(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      window.removeEventListener('online', done)
      document.removeEventListener('visibilitychange', seen)
      resolve()
    }
    const seen = () => {
      if (document.visibilityState === 'visible') done()
    }
    const timer = setTimeout(done, ms)
    window.addEventListener('online', done)
    document.addEventListener('visibilitychange', seen)
  })
}

type DocKind = 'invoice' | 'quote'
// Lower case: Stripe sends the customer back to the link in lower case (the
// session route), so a link typed in capitals must find the same notes.
const memoryKey = (kind: string, token: string) => `wnt-card-return:${kind}:${token.toLowerCase()}`
const openedKey = (kind: string, token: string) => `wnt-card-opened:${kind}:${token.toLowerCase()}`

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

      /** Read the document again. Waited for, but not for ever: a re-read that
       *  stalls must not keep the next question to Stripe from being asked. */
      async function safeReload() {
        if (mine.cancelled) return
        await waitAtMost(reloadRef.current(), REREAD_LIMIT_MS)
      }

      async function ask(): Promise<SessionStateAnswer> {
        try {
          return await fetchJsonWithLimit(
            `/api/pay/session-state?cs=${encodeURIComponent(cs)}&token=${encodeURIComponent(token)}&kind=${kind}`,
            ASK_LIMIT_MS,
          )
        } catch {
          // Could not reach the server: stateFromAnswer(null) says so.
          return null
        }
      }

      /**
       * Keep or drop this browser's notes, and show what the answer means.
       *
       * Returns another checkout of this document that must be asked about
       * before the page may say anything, when there is one: no money moved on
       * THIS checkout, but this browser still has a note about a different one
       * (paid in another tab and not yet seen on the job, or opened in this tab
       * and not heard about). That one decides what the page may offer, so the
       * words on screen are left as they are ("Checking…") instead of reading
       * "No charge was made", with a live pay button, for the moment between
       * the two questions. Each answer drops its own note, so the chain ends.
       */
      function take(next: ReturnType<typeof stateFromAnswer>): { cs: string; waitedBefore: boolean } | null {
        // Each note is dropped only by an answer about the checkout it names:
        // an answer about some other session (a hand-made link) clears nothing.
        if (next.remember) setRemembered(kind, token, cs)
        else if (remembered(kind, token) === cs) setRemembered(kind, token, null)
        // Answered, or handed to the longer memory just above: the tab's own
        // note about this checkout has done its work.
        if (opened(kind, token) === cs) setOpened(kind, token, null)
        if (next.tipCents > 0) onTipRef.current?.(next.tipCents)
        if (next.state === 'idle' || next.state === 'none') {
          const waiting = remembered(kind, token)
          const other = [waiting, opened(kind, token)].find((id) => id && id !== cs)
          if (other) return { cs: other, waitedBefore: other === waiting }
        }
        // Still not in the ledger on a later visit: no "will update in a moment"
        // a second time, straight to the words that say what is going on.
        setState(next.state === 'paid' && waitedBefore ? 'unposted' : next.state)
        return null
      }

      async function run() {
        let next = stateFromAnswer(await ask())
        for (let asked = 0; ; asked++) {
          if (mine.cancelled) return
          const other = take(next)
          if (other) {
            reconcile(other.cs, other.waitedBefore)
            return
          }
          // The document is read again after EVERY question, answered or not.
          // When Stripe cannot be asked, the shop's own ledger often still can:
          // a payment the webhook has written then shows as paid on the page
          // while "could not check" would otherwise stand over it.
          await safeReload()
          if (mine.cancelled) return
          if (next.state !== 'unconfirmed') break
          // Could not ask: keep trying. Someone who backed out without paying
          // would otherwise read "please do not pay again", with no pay button,
          // until they thought to reload the page. The words on screen stay as
          // they are meanwhile, and change only when there is an answer.
          await waitOrWake(ASK_AGAIN_WAITS_MS[Math.min(asked, ASK_AGAIN_WAITS_MS.length - 1)])
          if (mine.cancelled) return
          next = stateFromAnswer(await ask())
        }
        // No money moved on this checkout, and the document on screen is right.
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
