// The customer-facing hangar report for Airlift Northwest.
//
// Jake (2026-12-18): the customer is easily overwhelmed by detail and really
// only cares about two things — time the Wings Hangar was used and time it was
// unavailable. So page 1 is those two numbers, large, plus a per-aircraft split
// and a timeline you can read at a glance. Page 2 lists the stays and the
// unavailable periods behind the numbers, nothing else (no session counts,
// reasons, ALNW hours or combined tables — those stay in Jake's detailed
// report in hangar-report.ts).
//
// "Used" means time an aircraft spent in Wings Hangar, the hangar Jake manages
// for them. Everything is counted only inside the report period: spans are
// clipped to it, and open ones run up to now. Time only — no money.

import type { HangarSession, HangarUnavail } from './hangar'
import { AIRCRAFT, clipSessionsToRange, clipUnavailToRange, getDateRange, type HangarDateFilter } from './hangar-stats'

const WINGS = 'Wings Hangar'
const HOUR = 3600000
const DAY = 86400000

export type Span = { start: number; end: number }

export type CustomerSummary = {
  periodStart: number
  periodEnd: number
  /** The period runs past now (e.g. "this month"), so it is counted up to now. */
  soFar: boolean
  periodMs: number
  usedMs: number
  unavailMs: number
  perAircraft: { aircraft: string; ms: number; spans: Span[] }[]
  unavailSpans: Span[]
  /** Original rows that overlap the period, for the details page. */
  stays: { aircraft: string; entry: string; exit: string | null; msInPeriod: number }[]
  unavailRows: { start: string; end: string | null; note: string; msInPeriod: number }[]
}

export function customerSummary(
  sessions: HangarSession[],
  unavail: HangarUnavail[],
  filter: HangarDateFilter,
  now: Date = new Date(),
): CustomerSummary {
  const { start, end } = getDateRange(filter)
  const nowMs = now.getTime()
  // "All time" has no start of its own: begin at the first record.
  const firstRecord = Math.min(
    ...sessions.filter((s) => s.hangar === WINGS).map((s) => new Date(s.entry).getTime()),
    ...unavail.map((u) => new Date(u.start_time).getTime()),
    nowMs,
  )
  const periodStart = start ? start.getTime() : firstRecord
  const periodEnd = Math.min(end ? end.getTime() : nowMs, nowMs)
  const soFar = !end || end.getTime() > nowMs

  const wings = clipSessionsToRange(
    sessions.filter((s) => s.hangar === WINGS),
    filter,
    now,
  )
  const clippedU = clipUnavailToRange(unavail, filter, now)
  const span = (a: string, b: string | null): Span => ({
    start: new Date(a).getTime(),
    end: b ? new Date(b).getTime() : nowMs,
  })

  const perAircraft = AIRCRAFT.map((ac) => {
    const spans = wings.filter((s) => s.aircraft === ac).map((s) => span(s.entry, s.exit))
    return { aircraft: ac as string, ms: spans.reduce((t, x) => t + (x.end - x.start), 0), spans }
  })
  const unavailSpans = clippedU.map((u) => span(u.start_time, u.end_time))

  const clipMs = (a: string, b: string | null) => {
    const x = span(a, b)
    return Math.max(0, Math.min(x.end, periodEnd) - Math.max(x.start, periodStart))
  }
  const wingIds = new Set(wings.map((s) => s.id))
  const unavailIds = new Set(clippedU.map((u) => u.id))

  return {
    periodStart,
    periodEnd,
    soFar,
    periodMs: Math.max(0, periodEnd - periodStart),
    usedMs: perAircraft.reduce((t, a) => t + a.ms, 0),
    unavailMs: unavailSpans.reduce((t, x) => t + (x.end - x.start), 0),
    perAircraft,
    unavailSpans,
    stays: sessions
      .filter((s) => wingIds.has(s.id))
      .sort((a, b) => new Date(a.entry).getTime() - new Date(b.entry).getTime())
      .map((s) => ({ aircraft: s.aircraft, entry: s.entry, exit: s.exit, msInPeriod: clipMs(s.entry, s.exit) })),
    unavailRows: unavail
      .filter((u) => unavailIds.has(u.id))
      .sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime())
      .map((u) => ({ start: u.start_time, end: u.end_time, note: u.note, msInPeriod: clipMs(u.start_time, u.end_time) })),
  }
}

// ── Formatting ───────────────────────────────────────────────────

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** Days to one decimal, the unit the customer reads first. */
export function fmtDays(ms: number): string {
  const d = ms / DAY
  return `${d.toFixed(1)} day${d.toFixed(1) === '1.0' ? '' : 's'}`
}

export function fmtHours(ms: number): string {
  return `${Math.round(ms / HOUR).toLocaleString('en-US')} hrs`
}

function pct(part: number, whole: number): string {
  if (whole <= 0) return '0%'
  return `${Math.round((part / whole) * 100)}%`
}

const fmtDate = (t: number) =>
  new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const fmtShort = (t: number) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

export function periodWords(s: CustomerSummary): string {
  return `${fmtDate(s.periodStart)} – ${fmtDate(s.periodEnd)}${s.soFar ? ' (to date)' : ''}`
}

// ── Timeline (inline SVG, prints cleanly) ────────────────────────

const C = { used: '#1f8a52', usedSoft: '#e3f4ea', unavail: '#c8423b', unavailSoft: '#fbe7e5', grid: '#d5dde6', ink: '#1a2535', mute: '#6b7d90' }

function timelineSVG(s: CustomerSummary): string {
  const W = 700
  const labelW = 120
  const trackW = W - labelW - 8
  const rowH = 30
  const barH = 18
  const rows = [
    ...s.perAircraft.map((a) => ({ label: `${a.aircraft} in Wings`, spans: a.spans, color: C.used, soft: C.usedSoft })),
    { label: 'Unavailable', spans: s.unavailSpans, color: C.unavail, soft: C.unavailSoft },
  ]
  const H = rows.length * rowH + 26
  const x = (t: number) =>
    labelW + (s.periodMs > 0 ? ((t - s.periodStart) / s.periodMs) * trackW : 0)

  // About six evenly spaced date ticks.
  const ticks: number[] = []
  const n = 5
  for (let i = 0; i <= n; i++) ticks.push(s.periodStart + (s.periodMs * i) / n)

  const rowSvg = rows
    .map((r, i) => {
      const y = i * rowH + 4
      const bars = r.spans
        .map((sp) => {
          const x0 = x(sp.start)
          const w = Math.max(2, x(sp.end) - x0)
          return `<rect x="${x0.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${barH}" rx="3" fill="${r.color}"/>`
        })
        .join('')
      return `<text x="0" y="${y + 13}" font-size="12" font-weight="600" fill="${C.ink}">${esc(r.label)}</text>
<rect x="${labelW}" y="${y}" width="${trackW}" height="${barH}" rx="3" fill="${r.soft}"/>${bars}`
    })
    .join('')

  const tickY = rows.length * rowH + 2
  const tickSvg = ticks
    .map((t, i) => {
      const tx = x(t)
      const anchor = i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'
      return `<line x1="${tx.toFixed(1)}" y1="0" x2="${tx.toFixed(1)}" y2="${tickY}" stroke="${C.grid}" stroke-dasharray="2 3"/>
<text x="${tx.toFixed(1)}" y="${tickY + 16}" font-size="11" fill="${C.mute}" text-anchor="${anchor}">${fmtShort(t)}</text>`
    })
    .join('')

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" xmlns="http://www.w3.org/2000/svg" font-family="Helvetica Neue, Arial, sans-serif" role="img" aria-label="Timeline of Wings Hangar use and unavailability">${tickSvg}${rowSvg}</svg>`
}

// ── Printable HTML (2 pages) ─────────────────────────────────────

export function buildCustomerReportHTML(
  sessions: HangarSession[],
  unavail: HangarUnavail[],
  filter: HangarDateFilter,
  now: Date = new Date(),
): string {
  const s = customerSummary(sessions, unavail, filter, now)
  const period = periodWords(s)
  const maxAc = Math.max(1, ...s.perAircraft.map((a) => a.ms))

  const acRows = s.perAircraft
    .map(
      (a) => `<div class="ac-row">
      <div class="ac-name">${esc(a.aircraft)}</div>
      <div class="ac-track"><div class="ac-bar" style="width:${a.ms > 0 ? `max(3px, ${((a.ms / maxAc) * 100).toFixed(1)}%)` : '0'}"></div></div>
      <div class="ac-val">${a.ms > 0 ? `<strong>${fmtDays(a.ms)}</strong> <span>${fmtHours(a.ms)}</span>` : '<span>Not in Wings Hangar</span>'}</div>
    </div>`,
    )
    .join('')

  const stayRows = s.stays
    .map(
      (r) => `<tr><td><strong>${esc(r.aircraft)}</strong></td><td>${fmtWhen(r.entry)}</td><td>${
        r.exit ? fmtWhen(r.exit) : '<em>Still in hangar</em>'
      }</td><td class="num">${fmtDays(r.msInPeriod)}</td></tr>`,
    )
    .join('')
  const unavailRows = s.unavailRows
    .map(
      (r) => `<tr><td>${fmtWhen(r.start)}</td><td>${r.end ? fmtWhen(r.end) : '<em>Still unavailable</em>'}</td><td class="num">${fmtDays(
        r.msInPeriod,
      )}</td><td>${r.note ? esc(r.note) : ''}</td></tr>`,
    )
    .join('')

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Wings Hangar Report — ${esc(period)}</title>
<style>
  *{box-sizing:border-box;margin:0;padding:0;}
  body{font-family:'Helvetica Neue',Arial,sans-serif;color:${C.ink};background:#fff;padding:28px 34px;font-size:13px;}
  .head{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:3px solid ${C.ink};padding-bottom:12px;margin-bottom:22px;gap:12px;flex-wrap:wrap;}
  .title{font-size:24px;font-weight:800;letter-spacing:0.01em;}
  .for{font-size:13px;color:${C.mute};margin-top:3px;}
  .period{text-align:right;font-size:15px;font-weight:700;}
  .period span{display:block;font-size:11px;font-weight:400;color:${C.mute};margin-top:3px;}
  .big{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:26px;}
  .card{border-radius:10px;padding:20px 22px;border:2px solid;}
  .card.used{border-color:${C.used};background:${C.usedSoft};}
  .card.unavail{border-color:${C.unavail};background:${C.unavailSoft};}
  .card .lbl{font-size:12px;font-weight:800;letter-spacing:0.1em;text-transform:uppercase;}
  .card.used .lbl,.card.used .num-big{color:${C.used};}
  .card.unavail .lbl,.card.unavail .num-big{color:${C.unavail};}
  .num-big{font-size:46px;font-weight:800;line-height:1.05;margin:8px 0 4px;}
  .card .sub{font-size:13px;color:${C.ink};}
  .meter{height:10px;border-radius:5px;background:#fff;margin-top:12px;overflow:hidden;border:1px solid rgba(0,0,0,0.08);}
  .meter div{height:100%;}
  .card.used .meter div{background:${C.used};}
  .card.unavail .meter div{background:${C.unavail};}
  h2{font-size:12px;font-weight:800;letter-spacing:0.1em;text-transform:uppercase;color:${C.mute};margin:0 0 10px;}
  .section{margin-bottom:26px;page-break-inside:avoid;}
  .ac-row{display:grid;grid-template-columns:90px 1fr 190px;align-items:center;gap:12px;margin-bottom:9px;}
  .ac-name{font-weight:800;font-size:14px;}
  .ac-track{height:18px;background:${C.usedSoft};border-radius:4px;overflow:hidden;}
  .ac-bar{height:100%;background:${C.used};border-radius:4px;}
  .ac-val{text-align:right;font-size:14px;}
  .ac-val span{color:${C.mute};font-size:12px;margin-left:4px;}
  .note{font-size:11px;color:${C.mute};margin-top:6px;}
  table{width:100%;border-collapse:collapse;font-size:12px;margin-bottom:22px;}
  th{text-align:left;font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:${C.mute};padding:6px 8px;border-bottom:2px solid ${C.grid};}
  td{padding:7px 8px;border-bottom:1px solid #eef2f6;vertical-align:top;}
  td.num,th.num{text-align:right;white-space:nowrap;}
  .empty{color:${C.mute};font-style:italic;padding:10px 8px;}
  .foot{border-top:1px solid ${C.grid};padding-top:8px;margin-top:18px;font-size:10px;color:${C.mute};display:flex;justify-content:space-between;}
  .page2{page-break-before:always;padding-top:8px;}
  @media print{
    body{padding:0;}
    @page{margin:14mm;size:letter;}
    html{-webkit-print-color-adjust:exact;print-color-adjust:exact;}
    tr{page-break-inside:avoid;}
  }
</style>
</head>
<body>
<div class="head">
  <div>
    <div class="title">Wings Hangar Report</div>
    <div class="for">Prepared for Airlift Northwest by Wings N Things</div>
  </div>
  <div class="period">${esc(period)}<span>${fmtDays(s.periodMs)} in this period</span></div>
</div>

<div class="big">
  <div class="card used">
    <div class="lbl">Hangar used</div>
    <div class="num-big">${fmtDays(s.usedMs)}</div>
    <div class="sub">${fmtHours(s.usedMs)} · ${pct(s.usedMs, s.periodMs)} of the period</div>
    <div class="meter"><div style="width:${pct(s.usedMs, s.periodMs)}"></div></div>
  </div>
  <div class="card unavail">
    <div class="lbl">Hangar unavailable</div>
    <div class="num-big">${s.unavailMs > 0 ? fmtDays(s.unavailMs) : 'None'}</div>
    <div class="sub">${
      s.unavailMs > 0
        ? `${fmtHours(s.unavailMs)} · ${pct(s.unavailMs, s.periodMs)} of the period`
        : 'Available the whole period'
    }</div>
    <div class="meter"><div style="width:${pct(s.unavailMs, s.periodMs)}"></div></div>
  </div>
</div>

<div class="section">
  <h2>Time used, by aircraft</h2>
  ${acRows}
</div>

<div class="section">
  <h2>Timeline</h2>
  ${timelineSVG(s)}
  <div class="note">Green: an aircraft in Wings Hangar. Red: Wings Hangar unavailable.</div>
</div>

<div class="foot"><span>Wings N Things · Wings Hangar Report · Page 1 of 2</span><span>Generated ${fmtDate(now.getTime())}</span></div>

<div class="page2">
  <h2>Details: Wings Hangar stays</h2>
  <table>
    <tr><th>Aircraft</th><th>In</th><th>Out</th><th class="num">Time in period</th></tr>
    ${stayRows || '<tr><td colspan="4" class="empty">No aircraft in Wings Hangar this period.</td></tr>'}
  </table>
  <h2>Details: Unavailable periods</h2>
  <table>
    <tr><th>From</th><th>To</th><th class="num">Time in period</th><th>Note</th></tr>
    ${unavailRows || '<tr><td colspan="4" class="empty">None this period.</td></tr>'}
  </table>
  <div class="note">Times are counted only inside the report period. A stay that began before it, or is still going, counts only the part inside it.</div>
  <div class="foot"><span>Wings N Things · Wings Hangar Report · Page 2 of 2</span><span>Generated ${fmtDate(now.getTime())}</span></div>
</div>
</body>
</html>`
}

// ── Short email text ─────────────────────────────────────────────

export function buildCustomerEmailText(
  sessions: HangarSession[],
  unavail: HangarUnavail[],
  filter: HangarDateFilter,
  now: Date = new Date(),
): string {
  const s = customerSummary(sessions, unavail, filter, now)
  const L: string[] = []
  L.push('Wings Hangar Report for Airlift Northwest')
  L.push(periodWords(s))
  L.push('')
  L.push(`Hangar used: ${fmtDays(s.usedMs)} (${fmtHours(s.usedMs)}), ${pct(s.usedMs, s.periodMs)} of the period`)
  s.perAircraft.forEach((a) =>
    L.push(`  ${a.aircraft}: ${a.ms > 0 ? `${fmtDays(a.ms)} (${fmtHours(a.ms)})` : 'not in Wings Hangar'}`),
  )
  L.push('')
  if (s.unavailMs > 0) {
    L.push(
      `Hangar unavailable: ${fmtDays(s.unavailMs)} (${fmtHours(s.unavailMs)}), ${pct(s.unavailMs, s.periodMs)} of the period`,
    )
    s.unavailRows.forEach((r) =>
      L.push(`  ${fmtWhen(r.start)} to ${r.end ? fmtWhen(r.end) : 'still unavailable'} (${fmtDays(r.msInPeriod)})`),
    )
  } else {
    L.push('Hangar unavailable: none, available the whole period')
  }
  L.push('')
  L.push('Wings N Things')
  return L.join('\n')
}
