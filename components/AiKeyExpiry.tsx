'use client'

import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import {
  AI_KEY_WARN_DAYS,
  aiKeyDaysLeft,
  aiKeyState,
  formatAiKeyExpiry,
  fromDateTimeInput,
  toDateTimeInput,
} from '@/lib/ai-key'

/**
 * When the Anthropic key runs out (0080), recorded by hand: the key lives in
 * Vercel and its expiry in Anthropic's Console, and neither tells the app. Home
 * raises a door AI_KEY_WARN_DAYS before it (lib/ai-key, ActionLane).
 *
 * `initial` undefined = the settings row has no such column yet (before 0080):
 * the field shows, Save stays off, and the line says why, rather than letting
 * a Save fail with a database word.
 */
export default function AiKeyExpiry({ initial }: { initial: string | null | undefined }) {
  const missing = initial === undefined
  const [value, setValue] = useState(toDateTimeInput(initial))
  /** The expiry as last saved: the status line reads this, not the field. */
  const [saved, setSaved] = useState<string | null>(initial ?? null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const unchanged = value === toDateTimeInput(saved)

  async function save() {
    if (busy || missing) return
    const next = fromDateTimeInput(value)
    if (value.trim() && !next) {
      setMsg({ ok: false, text: 'That date can’t be read. Pick it again.' })
      return
    }
    setBusy(true)
    setMsg(null)
    const { data, error } = await supabase
      .from('settings')
      .update({ ai_key_expires_at: next })
      .eq('id', 1)
      .select('id')
    setBusy(false)
    if (error || !data || data.length === 0) {
      // A refusal carries a database code; a dead connection does not.
      setMsg({
        ok: false,
        text:
          error && !error.code
            ? 'The date did not save. Check your connection and try again.'
            : 'The date did not save: the database would not take it. Reload Settings and try again.',
      })
      return
    }
    setSaved(next)
    setMsg({ ok: true, text: 'Saved ✓' })
    setTimeout(() => setMsg(null), 2500)
  }

  const state = aiKeyState(saved)
  const status = missing
    ? {
        color: 'var(--text2)',
        text: 'The database needs update 0080 before this date can be saved.',
      }
    : !saved
      ? {
          color: 'var(--text2)',
          text: `No expiry recorded. Record it each time you make a key; Home warns you ${AI_KEY_WARN_DAYS} days before it runs out.`,
        }
      : state === 'expired'
        ? {
            color: 'var(--red)',
            text: `Expired ${formatAiKeyExpiry(saved)}. Receipts and supplier quotes aren’t read until you make a new key.`,
          }
        : state === 'soon'
          ? {
              color: 'var(--orange)',
              text: `Expires ${formatAiKeyExpiry(saved)}, in ${aiKeyDaysLeft(saved)} day${aiKeyDaysLeft(saved) === 1 ? '' : 's'}. Make a new key before then.`,
            }
          : {
              color: 'var(--text2)',
              text: `Expires ${formatAiKeyExpiry(saved)}, in ${aiKeyDaysLeft(saved)} days. Home warns you ${AI_KEY_WARN_DAYS} days before.`,
            }

  return (
    <div className="space-y-2">
      <label className="label" htmlFor="ai-key-expires">
        Key expires
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <input
          id="ai-key-expires"
          className="input max-w-[16rem]"
          type="datetime-local"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          disabled={missing}
        />
        <button className="btn btn-sm" onClick={save} disabled={busy || missing || unchanged}>
          {busy ? 'Saving…' : 'Save date'}
        </button>
        {msg && (
          <span className="text-sm" style={{ color: msg.ok ? 'var(--green)' : 'var(--red)' }}>
            {msg.text}
          </span>
        )}
      </div>
      <p className="text-sm" style={{ color: status.color }}>
        {status.text}
      </p>
      <details className="text-sm" style={{ color: 'var(--text2)' }}>
        <summary className="cursor-pointer">How to replace the key</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5">
          <li>
            In Anthropic’s Console, open API keys → Create key (if it asks where your code runs, pick
            Somewhere else).
          </li>
          <li>
            Expires: Never if offered, else the longest. Linked account: you. Scope: the workspace, not
            Organization.
          </li>
          <li>Copy the key: the Console shows it only once.</li>
          <li>
            In Vercel, project Settings → Environment Variables → ANTHROPIC_API_KEY → Edit, paste,
            Production ticked, Save.
          </li>
          <li>Deployments → the newest one’s ⋯ menu → Redeploy.</li>
          <li>Back here: Test extraction, then record the new expiry above (blank for Never).</li>
        </ol>
      </details>
    </div>
  )
}
