// Pure helpers for the Hangar section, ported from the retired standalone
// Hangar Tracker: date-range filtering, per-aircraft / unavailability stats,
// and datetime formatters. Ongoing rows (NULL exit/end) are counted with the
// current time as a provisional end so live time always shows in totals.

import type { HangarSession, HangarUnavail } from './hangar'

export const AIRCRAFT = ['N254AL', 'N253AL'] as const
export const HANGARS = ['Wings Hangar', 'ALNW'] as const
/** How many aircraft each hangar physically holds (Jake, 2026-11-07). The
 *  database enforces the Wings limit too - migration 0069 refuses a second
 *  aircraft there - so this is for showing occupancy and for disabling a move
 *  before it can fail, not the only thing standing between us and a bad row. */
export const HANGAR_CAPACITY: Record<string, number> = { 'Wings Hangar': 1, ALNW: 2 }

export type HangarPreset = 'all' | 'this_month' | 'last_month' | 'last_30' | 'last_90' | 'custom'

export type HangarDateFilter = {
  preset: HangarPreset
  start: string | null
  end: string | null
}

export function getDateRange(filter: HangarDateFilter): { start: Date | null; end: Date | null } {
  const now = new Date()
  const y = now.getFullYear()
  const m = now.getMonth()
  switch (filter.preset) {
    case 'this_month':
      return { start: new Date(y, m, 1), end: new Date(y, m + 1, 0, 23, 59, 59) }
    case 'last_month':
      return { start: new Date(y, m - 1, 1), end: new Date(y, m, 0, 23, 59, 59) }
    case 'last_30':
      return { start: new Date(now.getTime() - 30 * 86400000), end: now }
    case 'last_90':
      return { start: new Date(now.getTime() - 90 * 86400000), end: now }
    case 'custom':
      return {
        // Local midnight, like the end below. A bare 'YYYY-MM-DD' parses as UTC
        // midnight, which in Juneau is 4 PM the day before.
        start: filter.start ? new Date(filter.start + 'T00:00:00') : null,
        end: filter.end ? new Date(filter.end + 'T23:59:59') : null,
      }
    default:
      return { start: null, end: null }
  }
}

export function filterByDate<T>(arr: T[], key: keyof T, filter: HangarDateFilter): T[] {
  const { start, end } = getDateRange(filter)
  return arr.filter((i) => {
    const d = new Date(i[key] as unknown as string)
    if (start && d < start) return false
    if (end && d > end) return false
    return true
  })
}

export function getPresetLabel(preset: HangarPreset): string {
  const l: Record<HangarPreset, string> = {
    all: 'All Time',
    this_month: 'This Month',
    last_month: 'Last Month',
    last_30: 'Last 30 Days',
    last_90: 'Last 90 Days',
    custom: 'Custom Range',
  }
  return l[preset] || 'All Time'
}

export type HangarStat = { hours: string; days: string; count: number }
export type ReasonStat = { ms: number; count: number }
export type AcStats = {
  byHangar: Record<string, HangarStat>
  totalHours: string
  totalDays: string
  count: number
  uniqueDays: number
  reasons: Record<string, ReasonStat>
}

export function getAcStats(ac: string, sessions: HangarSession[]): AcStats {
  const now = new Date()
  const all = sessions
    .filter((s) => s.aircraft === ac)
    .map((s) => ({ ...s, exit: s.exit || now.toISOString() }))

  const byHangar: Record<string, HangarStat> = {}
  HANGARS.forEach((h) => {
    const hs = all.filter((s) => s.hangar === h)
    const ms = hs.reduce((sum, s) => sum + (new Date(s.exit).getTime() - new Date(s.entry).getTime()), 0)
    byHangar[h] = { hours: (ms / 3600000).toFixed(1), days: (ms / 86400000).toFixed(2), count: hs.length }
  })

  const totalMs = all.reduce((sum, s) => sum + (new Date(s.exit).getTime() - new Date(s.entry).getTime()), 0)

  const reasons: Record<string, ReasonStat> = {}
  all
    .filter((s) => s.exit_reason || s.reason)
    .forEach((s) => {
      const r = s.exit_reason || s.reason
      if (!reasons[r]) reasons[r] = { ms: 0, count: 0 }
      reasons[r].ms += new Date(s.exit).getTime() - new Date(s.entry).getTime()
      reasons[r].count++
    })

  return {
    byHangar,
    totalHours: (totalMs / 3600000).toFixed(1),
    totalDays: (totalMs / 86400000).toFixed(2),
    count: all.length,
    uniqueDays: new Set(all.map((s) => new Date(s.entry).toDateString())).size,
    reasons,
  }
}

export type UnavailStats = { count: number; totalHours: string; totalDays: string }

export function getUnavailStats(periods: HangarUnavail[]): UnavailStats {
  const now = new Date()
  const all = periods.map((u) => ({ ...u, end_time: u.end_time || now.toISOString() }))
  const totalMs = all.reduce(
    (sum, u) => sum + (new Date(u.end_time).getTime() - new Date(u.start_time).getTime()),
    0,
  )
  return {
    count: periods.length,
    totalHours: (totalMs / 3600000).toFixed(1),
    totalDays: (totalMs / 86400000).toFixed(2),
  }
}

export function completedHangarMs(sessions: HangarSession[], hangar: string): number {
  return sessions
    .filter((s) => s.hangar === hangar && s.exit)
    .reduce((sum, s) => sum + (new Date(s.exit as string).getTime() - new Date(s.entry).getTime()), 0)
}

export function fmtDT(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function fmtDur(ms: number): string {
  if (ms <= 0) return '0h 0m'
  const m = Math.floor(ms / 60000)
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

export function fmtDurFull(ms: number): string {
  if (ms <= 0) return '0h 0m 0s'
  const s = Math.floor(ms / 1000)
  const sec = s % 60
  const min = Math.floor(s / 60) % 60
  const hrs = Math.floor(s / 3600)
  return `${hrs}h ${min}m ${sec}s`
}

export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

// ── Typed times ──────────────────────────────────────────────────
// A datetime-local box holds whole minutes; the board records the second it
// was tapped. Reading a typed minute back as :00 silently moved a time by up to
// 59 seconds on every save — enough to overlap the stay the board closed with
// the same tap, which the database refuses (0069). That made every stay that
// began with a board move uneditable, even for a note (2026-11-15: three
// refused saves of N254AL's Wings stay, each reported as "check connection").
//
// So a typed minute means a recorded moment inside that minute when there is
// one: first the field's own saved value, so an untouched field saves exactly
// as it was, then the moment the neighbouring stay ends or begins, so typing
// the minute a move happened lands on the move. A minute with no recorded
// moment in it reads as :00, as before. The string is returned as stored, not
// re-parsed, so no precision is lost on the way back.
export function fromLocalInput(local: string, moments: (string | null | undefined)[]): string {
  const start = new Date(local).getTime()
  for (const m of moments) {
    if (!m) continue
    const t = new Date(m).getTime()
    if (t >= start && t < start + 60_000) return m
  }
  return new Date(start).toISOString()
}

/** The proposed stay, in stored (ISO) times. `id` is set when editing. */
export interface StayDraft {
  id?: string
  aircraft: string
  hangar: string
  entry: string
  exit: string | null
}

/** The other stays a draft is bound by — the same two rules the database
 *  enforces (0069): an aircraft is in one place at a time, and Wings Hangar
 *  holds one aircraft. ALNW holds two, which the two-jet fleet cannot exceed. */
function boundBy(sessions: HangarSession[], d: StayDraft): HangarSession[] {
  return sessions.filter(
    (s) => s.id !== d.id && (s.aircraft === d.aircraft || (d.hangar === 'Wings Hangar' && s.hangar === 'Wings Hangar')),
  )
}

/** Typed arrival/departure minutes read back against the stays around them
 *  (see fromLocalInput). `saved` is the stay being edited, if any. */
export function resolveStayTimes(
  sessions: HangarSession[],
  d: { id?: string; aircraft: string; hangar: string },
  entryLocal: string,
  exitLocal: string,
  saved?: { entry: string; exit: string | null },
): { entry: string; exit: string | null } {
  const others = boundBy(sessions, { ...d, entry: '', exit: null })
  return {
    entry: fromLocalInput(entryLocal, [saved?.entry, ...others.map((s) => s.exit)]),
    exit: exitLocal ? fromLocalInput(exitLocal, [saved?.exit, ...others.map((s) => s.entry)]) : null,
  }
}

/** The stay a draft would overlap, or null. Overlap is half-open like the
 *  database's tstzrange: a stay ending at the instant the next begins is a
 *  move, not an overlap. An open stay (no exit) runs on forever. */
export function findClash(
  sessions: HangarSession[],
  d: StayDraft,
): { other: HangarSession; rule: 'aircraft' | 'wings' } | null {
  const end = (x: string | null) => (x ? new Date(x).getTime() : Infinity)
  const aS = new Date(d.entry).getTime()
  const aE = end(d.exit)
  const hits = boundBy(sessions, d).filter((s) => aS < end(s.exit) && new Date(s.entry).getTime() < aE)
  const same = hits.find((s) => s.aircraft === d.aircraft)
  if (same) return { other: same, rule: 'aircraft' }
  return hits[0] ? { other: hits[0], rule: 'wings' } : null
}

/** What a clash means, in the words the history list uses for that stay. */
export function clashWords(c: { other: HangarSession; rule: 'aircraft' | 'wings' }, d: StayDraft): string {
  const o = c.other
  const who = c.rule === 'aircraft' ? d.aircraft : o.aircraft
  const was = o.exit
    ? `${who} was in ${o.hangar} from ${fmtDT(o.entry)} to ${fmtDT(o.exit)}`
    : `${who} has been in ${o.hangar} since ${fmtDT(o.entry)}`
  const why =
    c.rule === 'aircraft' ? 'and one aircraft can’t be in two places at once' : 'and Wings Hangar only holds one aircraft'
  return `${was}, ${why}. Change these times, or edit that stay first.`
}

// ── Range clipping ───────────────────────────────────────────────
// For hour AGGREGATES, filtering rows by their start date skews windows:
// a months-old open "assignment" session (see the operator's model — jets
// stay 'in ALNW' indefinitely) would contribute nothing to "Last 30 Days"
// even though it spans the whole window. These helpers return rows whose
// span overlaps the range, CLIPPED to it, with open spans closed at `now` —
// so a window sums exactly the hours that fell inside it. Use for stats;
// keep plain filterByDate for record lists (History), where you want the
// actual rows with their real timestamps.

export function clipSessionsToRange(
  sessions: HangarSession[],
  filter: HangarDateFilter,
  now: Date,
): HangarSession[] {
  const { start, end } = getDateRange(filter)
  const lo = start ? start.getTime() : -Infinity
  const hi = Math.min(end ? end.getTime() : Infinity, now.getTime())
  const out: HangarSession[] = []
  for (const s of sessions) {
    const a = Math.max(new Date(s.entry).getTime(), lo)
    const b = Math.min(s.exit ? new Date(s.exit).getTime() : now.getTime(), hi)
    if (b > a) out.push({ ...s, entry: new Date(a).toISOString(), exit: new Date(b).toISOString() })
  }
  return out
}

export function clipUnavailToRange(
  periods: HangarUnavail[],
  filter: HangarDateFilter,
  now: Date,
): HangarUnavail[] {
  const { start, end } = getDateRange(filter)
  const lo = start ? start.getTime() : -Infinity
  const hi = Math.min(end ? end.getTime() : Infinity, now.getTime())
  const out: HangarUnavail[] = []
  for (const u of periods) {
    const a = Math.max(new Date(u.start_time).getTime(), lo)
    const b = Math.min(u.end_time ? new Date(u.end_time).getTime() : now.getTime(), hi)
    if (b > a) out.push({ ...u, start_time: new Date(a).toISOString(), end_time: new Date(b).toISOString() })
  }
  return out
}

// ── Monthly proration (ALNW billing) ─────────────────────────────
// Per-calendar-month unavailable time with periods CLIPPED to month
// boundaries (a period straddling two months is split between them),
// open periods clipped at `now`. Local time throughout, matching the
// rest of the section. The dollar math (share of a monthly rate) is
// display-only — nothing monetary is stored.

export type MonthProration = {
  key: string // 'YYYY-MM'
  label: string // 'Aug 2026'
  monthHours: number
  unavailHours: number
  pct: number // 0..100
  current: boolean // the month `now` falls in (still accruing)
}

export function monthlyUnavailBreakdown(periods: HangarUnavail[], now: Date): MonthProration[] {
  if (!periods.length) return []
  const earliest = periods.reduce(
    (min, u) => Math.min(min, new Date(u.start_time).getTime()),
    Infinity,
  )
  const first = new Date(earliest)
  const rows: MonthProration[] = []
  let y = first.getFullYear()
  let m = first.getMonth()
  for (;;) {
    const monthStart = new Date(y, m, 1)
    if (monthStart > now) break
    const monthEnd = new Date(y, m + 1, 1)
    const monthHours = (monthEnd.getTime() - monthStart.getTime()) / 3600000
    let ms = 0
    for (const u of periods) {
      const s = Math.max(new Date(u.start_time).getTime(), monthStart.getTime())
      const e = Math.min(u.end_time ? new Date(u.end_time).getTime() : now.getTime(), monthEnd.getTime())
      if (e > s) ms += e - s
    }
    const unavailHours = ms / 3600000
    if (unavailHours > 0) {
      rows.push({
        key: `${y}-${String(m + 1).padStart(2, '0')}`,
        label: monthStart.toLocaleString('en-US', { month: 'short', year: 'numeric' }),
        monthHours,
        unavailHours,
        pct: (unavailHours / monthHours) * 100,
        current: now >= monthStart && now < monthEnd,
      })
    }
    m += 1
    if (m > 11) {
      m = 0
      y += 1
    }
  }
  return rows
}
