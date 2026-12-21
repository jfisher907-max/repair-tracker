/**
 * The app's Anthropic API key and when it runs out (0080).
 *
 * The owner, 2026-12-21: the key expired on 2026-12-14 and nothing in the app
 * said so; receipt scans just failed a week later. Anthropic's Console sets an
 * expiry when a key is made, and it cannot be extended: a new key is the only
 * fix. So he records the expiry in Settings (settings.ai_key_expires_at) and
 * Home raises a door before the day comes.
 *
 * Client-safe: no SDK import, nothing secret. The key itself never leaves the
 * server; only the date he typed is stored.
 */

/** Days of warning on Home before the key runs out. */
export const AI_KEY_WARN_DAYS = 14

export type AiKeyState = 'ok' | 'soon' | 'expired'

/** Where the expiry stands. No date recorded (or one that cannot be read) is
 *  'ok': a key made with "Never" has no end, and a door that cried wolf over a
 *  blank field would teach him to ignore it. */
export function aiKeyState(expiresAt: string | null | undefined, now: Date = new Date()): AiKeyState {
  if (!expiresAt) return 'ok'
  const t = Date.parse(expiresAt)
  if (!Number.isFinite(t)) return 'ok'
  const left = t - now.getTime()
  if (left <= 0) return 'expired'
  if (left <= AI_KEY_WARN_DAYS * 86_400_000) return 'soon'
  return 'ok'
}

/** Whole days left, rounded up: 0.2 of a day left is "1 day", never "0 days". */
export function aiKeyDaysLeft(expiresAt: string, now: Date = new Date()): number {
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - now.getTime()) / 86_400_000))
}

/** "Mon, May 3, 2027, 8:00 PM AKDT": the shop's clock, whatever device reads it. */
export function formatAiKeyExpiry(expiresAt: string): string {
  const d = new Date(expiresAt)
  if (Number.isNaN(d.getTime())) return expiresAt
  return d.toLocaleString('en-US', {
    timeZone: 'America/Juneau',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  })
}

/** "May 3": the door's short form, on the shop's clock. */
export function shortAiKeyDate(expiresAt: string): string {
  const d = new Date(expiresAt)
  if (Number.isNaN(d.getTime())) return expiresAt
  return d.toLocaleDateString('en-US', { timeZone: 'America/Juneau', month: 'short', day: 'numeric' })
}

/** A stored timestamp as the value a datetime-local input takes, on this
 *  device's clock (the shop PC and his phone are both on Alaska time). */
export function toDateTimeInput(expiresAt: string | null | undefined): string {
  if (!expiresAt) return ''
  const d = new Date(expiresAt)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

/** The input's value back as a timestamp; blank clears it (a "Never" key). */
export function fromDateTimeInput(value: string): string | null {
  if (!value.trim()) return null
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/**
 * Anthropic answers an expired, deleted or mistyped key with 401
 * (authentication_error). The SDK's errors carry that as `status`; checked by
 * shape so this file stays free of the SDK.
 */
export function isKeyRefused(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { status?: unknown }).status === 401
}

/** The error code the reading routes return for a refused key. */
export const KEY_REFUSED = 'key_refused'

/** What the owner reads when the key is refused, wherever it surfaces. */
export const KEY_REFUSED_TEXT =
  "Anthropic refused the app's API key. It has most likely expired: make a new one in Anthropic's Console, put it in Vercel as ANTHROPIC_API_KEY, redeploy, and record its expiry in Settings."
