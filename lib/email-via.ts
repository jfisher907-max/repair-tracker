// Where the Email button on an estimate or an invoice opens: the device's own
// mail app (a mailto: link, the default) or Gmail in the browser.
//
// It is a choice per DEVICE, not per account: the phone's mail app is the
// right place on the phone, while the shop computer's "mail app" may be an
// Outlook nobody set up. So it lives in the browser's storage, read through
// useSyncExternalStore the way the dashboard's saved choices are (the server
// renders the default, the client picks up what was saved, no hydration
// fight). A browser that refuses storage still switches for the visit.

import { useSyncExternalStore } from 'react'

export type EmailVia = 'app' | 'gmail'

const KEY = 'wnt_email_via'
let memory: EmailVia | null = null
const listeners = new Set<() => void>()

function read(): EmailVia {
  if (memory !== null) return memory
  try {
    return localStorage.getItem(KEY) === 'gmail' ? 'gmail' : 'app'
  } catch {
    return 'app'
  }
}

export function setEmailVia(via: EmailVia) {
  memory = via
  try {
    localStorage.setItem(KEY, via)
  } catch {}
  for (const l of listeners) l()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useEmailVia(): EmailVia {
  return useSyncExternalStore(subscribe, read, () => 'app')
}
