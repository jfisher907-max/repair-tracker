'use client'

import { useEffect, useState } from 'react'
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

export function useCardOffer(): CardOffer {
  const [offer, setOffer] = useState<CardOffer>('off')
  useEffect(() => {
    let gone = false
    fetch('/api/pay/status')
      .then((r) => r.json())
      .then((b) => {
        if (gone) return
        if (b.enabled) setOffer('live')
        else if (b.ownerTest && hasStoredSession()) setOffer('test')
      })
      .catch(() => {})
    return () => {
      gone = true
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
