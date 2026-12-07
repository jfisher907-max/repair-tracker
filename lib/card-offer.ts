'use client'

import { useEffect, useState } from 'react'
import { fetchJsonWithLimit } from './checkout-return'
import { getAccessToken, hasStoredSession } from './supabase'

/**
 * Whether a customer-facing page may show a card button, and to whom.
 *
 *   'live'  the site is on Stripe's live keys and cards are switched on:
 *           every visitor sees the button.
 *   'test'  the site is on Stripe's TEST keys and this browser holds the
 *           owner's sign-in: the owner alone sees a test button, to rehearse
 *           the whole path before real money. A customer, who has no sign-in,
 *           gets 'off'.
 *   'off'   no button.
 *
 * The stored-session check only decides what to DRAW. It opens nothing: the
 * session route checks the sign-in itself before it starts a test checkout.
 */
export type CardOffer = 'off' | 'live' | 'test'

/** A failed read of whether cards are on is tried again: how often, how far
 *  apart, and how long one read may take before it counts as failed. */
const STATUS_AGAIN_TIMES = 3
const STATUS_AGAIN_MS = 2000
const STATUS_LIMIT_MS = 10000

export function useCardOffer(): CardOffer {
  const [offer, setOffer] = useState<CardOffer>('off')
  useEffect(() => {
    let gone = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // One read that fails (a blip as the page opens on a phone) used to leave
    // the page with no pay button for the whole visit and nothing to say why.
    // It is read again a couple of times before that is taken as the answer.
    // A read that stalls counts as failed too, so the next try is not kept
    // waiting behind it.
    const read = (triesLeft: number) => {
      fetchJsonWithLimit('/api/pay/status', STATUS_LIMIT_MS)
        .then((r) => {
          const b = r.body as { enabled?: unknown; ownerTest?: unknown } | null
          if (!r.ok || !b || typeof b !== 'object') throw new Error('no answer')
          if (gone) return
          if (b.enabled === true) setOffer('live')
          else if (b.ownerTest === true && hasStoredSession()) setOffer('test')
        })
        .catch(() => {
          if (!gone && triesLeft > 0) timer = setTimeout(() => read(triesLeft - 1), STATUS_AGAIN_MS)
        })
    }
    read(STATUS_AGAIN_TIMES)
    return () => {
      gone = true
      clearTimeout(timer)
    }
  }, [])
  return offer
}

/**
 * Headers for POST /api/pay/session. A customer sends nothing but JSON; in a
 * rehearsal the owner's sign-in rides along, because the server opens a test
 * checkout for the owner and nobody else.
 */
export async function checkoutHeaders(offer: CardOffer): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (offer === 'test') {
    const token = await getAccessToken()
    if (token) headers.Authorization = `Bearer ${token}`
  }
  return headers
}
