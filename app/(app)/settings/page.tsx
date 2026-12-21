'use client'

import { useEffect, useRef, useState } from 'react'
import { getAccessToken, supabase } from '@/lib/supabase'
import AiKeyExpiry from '@/components/AiKeyExpiry'
import BusinessDocuments from '@/components/BusinessDocuments'
import { BRAND_SLUG } from '@/lib/brand'
import { DEFAULT_TIERS, type MarkupTier } from '@/lib/markup'
// Types only: lib/owner-alert reads the Resend key and stays on the server.
import type { AlertTestResult, OwnerAlertStatus } from '@/lib/owner-alert'
import { QUOTE_PRICING_CHOICES, type QuotePricing } from '@/lib/quote-pricing'
import { centsToInput, parseMoney } from '@/lib/money'
import { vehicleLabel, type Customer, type Job, type Quote, type Vehicle } from '@/lib/types'

interface DeletedItems {
  customers: Customer[]
  vehicles: Vehicle[]
  jobs: Job[]
  quotes: Quote[]
}

export default function SettingsPage() {
  const [businessName, setBusinessName] = useState('')
  const [bizPhone, setBizPhone] = useState('')
  const [bizAddress, setBizAddress] = useState('')
  const [bizEmail, setBizEmail] = useState('')
  const [laborRate, setLaborRate] = useState('')
  /** Aircraft work's starting rate (0064); blank = the same as the car rate. */
  const [aviationRate, setAviationRate] = useState('')
  const [taxRate, setTaxRate] = useState('')
  const [termsDays, setTermsDays] = useState('0')
  const [payInstructions, setPayInstructions] = useState('')
  const [reviewUrl, setReviewUrl] = useState('')
  const [newPw, setNewPw] = useState('')
  const [newPw2, setNewPw2] = useState('')
  const [pwBusy, setPwBusy] = useState(false)
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [showPw, setShowPw] = useState(false)
  const [stores, setStores] = useState('')
  const [savedMsg, setSavedMsg] = useState('')
  const [markupOn, setMarkupOn] = useState(false)
  const [markupTiers, setMarkupTiers] = useState<MarkupTier[]>(DEFAULT_TIERS)
  /** How new quote lines are priced from the O'Reilly figures (migration 0034). */
  const [quotePricing, setQuotePricing] = useState<QuotePricing>('walkin')
  const [quotePct, setQuotePct] = useState('0')
  const [cardPay, setCardPay] = useState<boolean | null>(null)
  /** Stripe's test keys take no real money; the prefix says which (null = unknown). */
  const [cardMode, setCardMode] = useState<'live' | 'test' | null>(null)
  const [cardPaused, setCardPaused] = useState(false)
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null)
  const [aiTest, setAiTest] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  /** The key's recorded expiry (0080). 'loading' until the settings row is in;
   *  undefined when the row has no such column yet. */
  const [aiKeyExpires, setAiKeyExpires] = useState<string | null | undefined | 'loading'>('loading')
  // null while checking; 'error' when the check itself could not be made.
  const [alerts, setAlerts] = useState<OwnerAlertStatus | 'error' | null>(null)
  const [alertTest, setAlertTest] = useState<AlertTestResult | null>(null)
  const [alertBusy, setAlertBusy] = useState(false)
  const alertSending = useRef(false)
  const [exporting, setExporting] = useState(false)
  /** What the backup is doing, then how it went. */
  const [exportMsg, setExportMsg] = useState<{ tone: 'busy' | 'ok' | 'warn' | 'error'; text: string } | null>(null)
  const [deleted, setDeleted] = useState<DeletedItems>({
    customers: [],
    vehicles: [],
    jobs: [],
    quotes: [],
  })

  async function loadDeleted() {
    const [c, v, j, q] = await Promise.all([
      supabase.from('customers').select('*').not('deleted_at', 'is', null),
      supabase.from('vehicles').select('*').not('deleted_at', 'is', null),
      supabase.from('jobs').select('*').not('deleted_at', 'is', null),
      // Quotes soft-delete too — and they carry approval records, which makes
      // them the LAST thing the trash should quietly lose.
      supabase.from('quotes').select('*').not('deleted_at', 'is', null),
    ])
    setDeleted({
      customers: (c.data as Customer[]) ?? [],
      vehicles: (v.data as Vehicle[]) ?? [],
      jobs: (j.data as Job[]) ?? [],
      quotes: (q.data as Quote[]) ?? [],
    })
  }

  useEffect(() => {
    supabase
      .from('settings')
      .select('*')
      .single()
      .then(({ data }) => {
        if (!data) return
        setBusinessName(data.business_name)
        setBizPhone(data.business_phone ?? '')
        setBizAddress(data.business_address ?? '')
        setBizEmail(data.business_email ?? '')
        setLaborRate(centsToInput(data.default_labor_rate_cents))
        setAviationRate(data.aviation_labor_rate_cents != null ? centsToInput(data.aviation_labor_rate_cents) : '')
        setTaxRate(String((data.default_tax_rate_bp ?? 0) / 100))
        setTermsDays(String(data.default_invoice_terms_days ?? 0))
        setPayInstructions(data.invoice_payment_instructions ?? '')
        setReviewUrl(data.google_review_url ?? '')
        setStores((data.store_suggestions as string[]).join('\n'))
        setMarkupOn(!!data.parts_markup_enabled)
        if (Array.isArray(data.parts_markup_tiers) && data.parts_markup_tiers.length) {
          setMarkupTiers(data.parts_markup_tiers as MarkupTier[])
        }
        setQuotePricing((data.quote_pricing as QuotePricing) ?? 'walkin')
        setQuotePct(String(data.quote_markup_pct ?? 0))
        // `*` returns the column only once 0080 is in: absent stays undefined.
        setAiKeyExpires('ai_key_expires_at' in data ? (data.ai_key_expires_at ?? null) : undefined)
      })
    getAccessToken().then(async (token) => {
      try {
        const res = await fetch('/api/ai-status', { headers: { Authorization: `Bearer ${token}` } })
        setAiConfigured((await res.json()).configured)
      } catch {
        setAiConfigured(false)
      }
    })
    getAccessToken().then(async (token) => {
      try {
        const res = await fetch('/api/alert-test', { headers: { Authorization: `Bearer ${token}` } })
        const body = res.ok ? await res.json() : null
        setAlerts(body && typeof body.email === 'object' && body.email ? (body as OwnerAlertStatus) : 'error')
      } catch {
        setAlerts('error')
      }
    })
    fetch('/api/pay/status')
      .then((r) => r.json())
      .then((x) => {
        setCardPay(!!x.enabled)
        setCardMode(x.mode === 'live' || x.mode === 'test' ? x.mode : null)
        setCardPaused(!!x.paused)
      })
      .catch(() => setCardPay(false))
    loadDeleted()
  }, [])

  async function save() {
    const { error } = await supabase
      .from('settings')
      .update({
        // Blank is allowed — the report header adapts until a name is picked.
        business_name: businessName.trim(),
        business_phone: bizPhone.trim(),
        business_address: bizAddress.trim(),
        business_email: bizEmail.trim(),
        default_labor_rate_cents: parseMoney(laborRate) ?? 0,
        // Blank means no separate rate: aircraft work starts at the car rate.
        aviation_labor_rate_cents: aviationRate.trim() === '' ? null : (parseMoney(aviationRate) ?? null),
        default_tax_rate_bp: Math.round((Number(taxRate) || 0) * 100),
        default_invoice_terms_days: Number(termsDays) || 0,
        invoice_payment_instructions: payInstructions.trim(),
        google_review_url: reviewUrl.trim() || null,
        parts_markup_enabled: markupOn,
        parts_markup_tiers: markupTiers,
        quote_pricing: quotePricing,
        // The database allows 0-300%; keep a typo from failing the whole save.
        quote_markup_pct: Math.min(300, Math.max(0, Math.round(Number(quotePct) || 0))),
        store_suggestions: stores
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
      })
      .eq('id', 1)
    setSavedMsg(error ? error.message : 'Saved ✓')
    setTimeout(() => setSavedMsg(''), 2500)
  }

  async function testExtraction() {
    setTesting(true)
    setAiTest(null)
    const token = await getAccessToken()
    try {
      const res = await fetch('/api/ai-status', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      const body = await res.json()
      setAiTest(body.ok ? `Working ✓ (${body.model})` : `Failed: ${body.error}`)
    } catch (e) {
      setAiTest(`Failed: ${e instanceof Error ? e.message : String(e)}`)
    }
    setTesting(false)
  }

  /**
   * Sends one test alert down the same path a real AOG request takes, and shows
   * what the mail provider did with it. A refusal by the site (signed out) and
   * a dead connection are told apart: "check your connection" over a refusal
   * sends you looking in the wrong place.
   */
  async function sendTestAlert() {
    // The disabled button only takes effect at the next paint, and every send
    // is a real email: a fast double tap must not become two.
    if (alertSending.current) return
    alertSending.current = true
    setAlertBusy(true)
    setAlertTest(null)
    try {
      const token = await getAccessToken()
      const res = await fetch('/api/alert-test', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
      const body = await res.json().catch(() => null)
      if (res.status === 401) {
        setAlertTest({ ok: false, headline: 'Not sent. Your sign-in has expired. Sign in again, then try once more.' })
      } else if (res.status === 403) {
        setAlertTest({ ok: false, headline: 'Not sent. Only the owner’s account can send a test alert.' })
      } else if (!res.ok || typeof body?.headline !== 'string') {
        setAlertTest({
          ok: false,
          headline: `Not sent. The site answered with an error (${res.status}) instead of running the test. Try again in a minute.`,
        })
      } else {
        setAlertTest({ ok: body.ok === true, headline: body.headline, detail: typeof body.detail === 'string' ? body.detail : undefined })
      }
    } catch {
      setAlertTest({
        ok: false,
        headline: 'Not sent. The site could not be reached from this device. Check your connection and try again.',
      })
    }
    alertSending.current = false
    setAlertBusy(false)
  }

  async function exportAll() {
    setExporting(true)
    setExportMsg(null)
    try {
      // Loaded on the click: the zip library only comes down for a backup.
      // It fails in a dead zone (the service worker has no copy of a piece it
      // has never fetched) as well as after a deploy, so the words cover both.
      const { buildBackupZip } = await import('@/lib/backup-zip').catch(() => {
        throw new Error('Couldn’t start the backup: check the signal, then reload the page and try again.')
      })
      const { blob, missing } = await buildBackupZip((text) => setExportMsg({ tone: 'busy', text }))
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${BRAND_SLUG}-export-${new Date().toISOString().slice(0, 10)}.zip`
      a.click()
      // Revoked a minute later, not at once: a phone can still be starting a
      // large download when click() returns.
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      setExportMsg(
        missing > 0
          ? {
              tone: 'warn',
              text: `Backup ready, but ${missing} file${missing === 1 ? '' : 's'} couldn’t be downloaded — README.txt in the zip lists ${missing === 1 ? 'it' : 'them'}.`,
            }
          : { tone: 'ok', text: 'Backup ready ✓ — look for it in your downloads.' },
      )
    } catch (e) {
      setExportMsg({ tone: 'error', text: e instanceof Error ? e.message : String(e) })
    }
    setExporting(false)
  }

  async function restore(table: 'customers' | 'vehicles' | 'jobs' | 'quotes', id: string) {
    const { error } = await supabase.from(table).update({ deleted_at: null }).eq('id', id)
    if (error) alert(error.message)
    else loadDeleted()
  }

  const deletedCount =
    deleted.customers.length + deleted.vehicles.length + deleted.jobs.length + deleted.quotes.length

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-2xl">Settings</h1>

      <div className="card space-y-3">
        <div>
          <label className="label">Business name (shows on customer reports)</label>
          <input
            className="input"
            placeholder="Blank is fine — add it when you've picked one"
            value={businessName}
            onChange={(e) => setBusinessName(e.target.value)}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label">Business phone (prints on reports)</label>
            <input className="input" type="tel" inputMode="tel" value={bizPhone} onChange={(e) => setBizPhone(e.target.value)} />
          </div>
          <div>
            <label className="label">Business email (prints on reports)</label>
            <input className="input" type="email" value={bizEmail} onChange={(e) => setBizEmail(e.target.value)} />
          </div>
          <div className="sm:col-span-2">
            <label className="label">Business address (prints on reports)</label>
            <input className="input" value={bizAddress} onChange={(e) => setBizAddress(e.target.value)} />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label">Default labor rate ($/hr)</label>
            <input className="input" inputMode="decimal" value={laborRate} onChange={(e) => setLaborRate(e.target.value)} />
          </div>
          <div>
            <label className="label">Aircraft labor rate ($/hr)</label>
            <input
              className="input"
              inputMode="decimal"
              placeholder="Same as the default"
              value={aviationRate}
              onChange={(e) => setAviationRate(e.target.value)}
            />
            <p className="mt-1 text-xs" style={{ color: 'var(--text3)' }}>
              New aircraft jobs and quotes start at this rate. Jobs already made keep theirs.
            </p>
          </div>
          <div>
            <label className="label">Sales tax % (0 = no tax line)</label>
            <input className="input" inputMode="decimal" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} />
            <p className="mt-1 text-xs" style={{ color: 'var(--text3)' }}>
              Every new quote and invoice starts at this rate. 0% means documents go out untaxed.
            </p>
          </div>
          <div>
            <label className="label">Invoice payment terms</label>
            <select className="select" value={termsDays} onChange={(e) => setTermsDays(e.target.value)}>
              <option value="0">Due on receipt</option>
              <option value="7">Net 7</option>
              <option value="15">Net 15</option>
              <option value="30">Net 30</option>
            </select>
          </div>
        </div>
        <div>
          <label className="label">Payment instructions (prints on invoices)</label>
          <textarea
            className="textarea !min-h-[60px]"
            placeholder="Cash, check, or Venmo @… — due on receipt"
            value={payInstructions}
            onChange={(e) => setPayInstructions(e.target.value)}
          />
        </div>
        <div>
          <label className="label">Google review link (shown after an invoice is paid)</label>
          <input
            className="input"
            type="url"
            placeholder="https://g.page/r/…/review — from your Google Business Profile"
            value={reviewUrl}
            onChange={(e) => setReviewUrl(e.target.value)}
          />
        </div>
        <div>
          <label className="label">Store suggestions (one per line)</label>
          <textarea className="textarea" value={stores} onChange={(e) => setStores(e.target.value)} />
        </div>
        <div className="flex items-center gap-3">
          <button className="btn btn-primary" onClick={save}>Save settings</button>
          {savedMsg && <span style={{ color: 'var(--green)' }}>{savedMsg}</span>}
        </div>
      </div>

      <div className="card space-y-2" id="ai-key">
        <div className="label">Receipt AI</div>
        <p className="text-sm" style={{ color: 'var(--text2)' }}>
          {aiConfigured == null
            ? 'Checking…'
            : aiConfigured
              ? 'An Anthropic API key is configured on the server — receipt photos are read automatically.'
              : 'No API key configured — receipts work fine, you just type the lines in yourself. To enable AI reading, set ANTHROPIC_API_KEY in the Vercel project settings (see README).'}
        </p>
        {aiConfigured && (
          <div className="flex items-center gap-3">
            <button className="btn btn-sm" onClick={testExtraction} disabled={testing}>
              {testing ? 'Testing…' : 'Test extraction'}
            </button>
            {aiTest && (
              <span className="text-sm" style={{ color: aiTest.startsWith('Working') ? 'var(--green)' : 'var(--red)' }}>
                {aiTest}
              </span>
            )}
          </div>
        )}
        {/* Mounted once the row is in, so the field starts from the saved date. */}
        {aiConfigured && aiKeyExpires !== 'loading' && <AiKeyExpiry initial={aiKeyExpires} />}
      </div>

      {/* The real alert only fires when a stranger submits the public form, and
          a mail setup that has quietly stopped working looks the same as one
          that works. This asks the question on demand. */}
      <div className="card space-y-2">
        <div className="label">Request alerts</div>
        <p className="text-sm" style={{ color: 'var(--text2)' }}>
          When someone sends a service request, the site emails you. An aircraft-on-ground
          request arrives with a subject starting <b>*** AOG ***</b>.
        </p>
        {alerts == null ? (
          <p className="text-sm" style={{ color: 'var(--text2)' }}>Checking…</p>
        ) : alerts === 'error' ? (
          <p className="text-sm" style={{ color: 'var(--orange)' }}>
            Couldn’t check how alerts are set up. Reload this page to try again.
          </p>
        ) : !alerts.email.configured ? (
          <p className="text-sm" style={{ color: 'var(--text2)', overflowWrap: 'anywhere' }}>
            <b style={{ color: 'var(--orange)' }}>
              Email alerts are not set up, so nothing is sent when a request comes in.
            </b>{' '}
            Missing in the Vercel project settings: {alerts.email.missing.join(' and ')}. After adding
            a setting there, the site has to be redeployed before it takes effect.
          </p>
        ) : (
          <>
            <p className="text-sm" style={{ color: 'var(--text2)', overflowWrap: 'anywhere' }}>
              Alerts go to <b>{alerts.email.to}</b>, sent from {alerts.email.from}.
            </p>
            {alerts.email.testSender && (
              <p className="text-xs" style={{ color: 'var(--text3)' }}>
                That sender is Resend’s test address. It can only reach the address the Resend
                account was opened with.
              </p>
            )}
            {alerts.push && (
              <p className="text-xs" style={{ color: 'var(--text3)' }}>
                Pushover is set up too: the first AOG request in 10 minutes also pushes to your
                phone, and repeats until you acknowledge it. The test below is email only.
              </p>
            )}
            <button className="btn btn-sm" onClick={sendTestAlert} disabled={alertBusy}>
              {alertBusy ? 'Sending…' : 'Send test alert'}
            </button>
          </>
        )}
        {alertTest && (
          <div role={alertTest.ok ? 'status' : 'alert'} className="space-y-1" style={{ overflowWrap: 'anywhere' }}>
            <p className="text-sm" style={{ color: alertTest.ok ? 'var(--green)' : 'var(--red)' }}>
              {alertTest.headline}
            </p>
            {alertTest.detail && (
              <p className="text-xs" style={{ color: 'var(--text3)' }}>{alertTest.detail}</p>
            )}
          </div>
        )}
      </div>

      {/* You're already signed in, so the password changes right here — no
          email round-trip, no recovery links pointing at dead URLs. */}
      <div className="card space-y-2">
        <div className="label">Change password</div>
        <div className="grid gap-2 sm:grid-cols-2">
          <input
            className="input"
            type={showPw ? 'text' : 'password'}
            placeholder="New password (8+ characters)"
            autoComplete="new-password"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
          />
          <input
            className="input"
            type={showPw ? 'text' : 'password'}
            placeholder="Same again"
            autoComplete="new-password"
            value={newPw2}
            onChange={(e) => setNewPw2(e.target.value)}
          />
        </div>
        <label className="flex w-fit items-center gap-2 text-sm" style={{ color: 'var(--text2)' }}>
          <input type="checkbox" checked={showPw} onChange={(e) => setShowPw(e.target.checked)} />
          Show password — for copying it into your password manager
        </label>
        <div className="flex items-center gap-3">
          <button
            className="btn btn-sm btn-primary"
            disabled={pwBusy || newPw.length < 8 || newPw !== newPw2}
            onClick={async () => {
              setPwBusy(true)
              setPwMsg(null)
              const { error } = await supabase.auth.updateUser({ password: newPw })
              setPwBusy(false)
              if (error) setPwMsg({ ok: false, text: error.message })
              else {
                setPwMsg({ ok: true, text: 'Password changed ✓ — use it at your next sign-in.' })
                setNewPw('')
                setNewPw2('')
              }
            }}
          >
            {pwBusy ? 'Changing…' : 'Change password'}
          </button>
          {newPw && newPw2 && newPw !== newPw2 && (
            <span className="text-xs" style={{ color: 'var(--red)' }}>The two don&apos;t match yet.</span>
          )}
          {pwMsg && (
            <span className="text-sm" style={{ color: pwMsg.ok ? 'var(--green)' : 'var(--red)' }}>
              {pwMsg.text}
            </span>
          )}
        </div>
        <p className="text-xs" style={{ color: 'var(--text3)' }}>
          Devices already signed in stay signed in; the new password applies from the next
          sign-in.
        </p>
      </div>

      <div className="card space-y-3">
        <div className="label">Parts markup</div>
        <p className="text-sm" style={{ color: 'var(--text2)' }}>
          A part line with no price typed in is charged <b>at cost</b>. Turn this on and the
          matrix prices those lines for you as they come off a receipt — cheap parts carry a
          higher multiple than expensive ones. You can still override any line by hand, and
          returns and credits are never marked up.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={markupOn}
            onChange={(e) => setMarkupOn(e.target.checked)}
          />
          Price unpriced part lines automatically
        </label>
        <div className="space-y-1">
          {markupTiers.map((t, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
              <span style={{ color: 'var(--text3)', minWidth: 92 }}>
                {t.up_to_cents == null ? 'Above that' : `Up to ${(t.up_to_cents / 100).toFixed(2)}`}
              </span>
              <span style={{ color: 'var(--text3)' }}>×</span>
              <input
                className="input !min-h-[38px] !w-24"
                inputMode="decimal"
                aria-label={`Multiplier for tier ${i + 1}`}
                value={t.multiplier}
                onChange={(e) => {
                  const next = [...markupTiers]
                  next[i] = { ...next[i], multiplier: Number(e.target.value) || 0 }
                  setMarkupTiers(next)
                }}
              />
              <span style={{ color: 'var(--text3)' }}>
                a ${((t.up_to_cents ?? 40000) / 100 / 2).toFixed(2)} part →{' '}
                <b className="money" style={{ color: 'var(--text2)' }}>
                  ${((((t.up_to_cents ?? 40000) / 2) * (t.multiplier || 0)) / 100).toFixed(2)}
                </b>
              </span>
            </div>
          ))}
        </div>
        <p className="text-xs" style={{ color: 'var(--text3)' }}>
          These are a starting point, not advice — set them to your own numbers. Existing jobs
          and any invoice already issued are untouched.
        </p>
      </div>

      <div className="card space-y-3">
        <div className="label">Quote pricing</div>
        <p className="text-sm" style={{ color: 'var(--text2)' }}>
          How a quote line’s customer price is suggested from the O’Reilly figures beside it (typed,
          or read from an O’Reilly quote). You can always type your own. The price is set once, on
          the quote — after the customer approves, the receipt only records your cost.
        </p>
        <div className="flex flex-wrap gap-1">
          {QUOTE_PRICING_CHOICES.map((c) => (
            <button
              key={c.value}
              type="button"
              className="chip min-h-[36px]"
              style={{
                background: quotePricing === c.value ? 'var(--accent)' : 'var(--bg3)',
                color: quotePricing === c.value ? '#111' : undefined,
                cursor: 'pointer',
              }}
              onClick={() => setQuotePricing(c.value)}
            >
              {c.label}
            </button>
          ))}
        </div>
        <p className="text-xs" style={{ color: 'var(--text3)' }}>
          {QUOTE_PRICING_CHOICES.find((c) => c.value === quotePricing)?.hint}
        </p>
        {(quotePricing === 'walkin' || quotePricing === 'cost_plus') && (
          <div className="flex items-center gap-2 text-sm">
            <span style={{ color: 'var(--text2)' }}>
              {quotePricing === 'walkin' ? 'Above the walk-in price by' : 'Above your cost by'}
            </span>
            <input
              className="input !min-h-[38px] !w-20"
              inputMode="numeric"
              aria-label="Percent"
              value={quotePct}
              onChange={(e) => setQuotePct(e.target.value)}
            />
            <span style={{ color: 'var(--text3)' }}>%</span>
          </div>
        )}
        {quotePricing === 'walkin' && (
          <p className="text-xs" style={{ color: 'var(--text3)' }}>
            Each quote line with a part number has a “Check walk-in” link that opens the part on
            oreillyauto.com. Type the walk-in price you see and the app learns your cost-to-walk-in
            ratio for that O’Reilly line — after three parts it starts suggesting the walk-in price
            itself, rounded to .99 the way O’Reilly prices.
          </p>
        )}
      </div>

      <div className="card space-y-2">
        <div className="label">Card payments</div>
        <p className="text-sm" style={{ color: 'var(--text2)' }}>
          {cardPay == null
            ? 'Checking…'
            : cardMode === 'test'
              ? 'Test keys. Customers see no “Pay by card” button. Signed in on this device, you do: open an unpaid invoice’s customer link (or an approved estimate with a deposit) and a test button appears, for a practice run with Stripe’s test card 4242 4242 4242 4242. No real money moves, but a test payment is recorded on the job like a real one, so run it on a test invoice. To take real cards, Stripe’s live key and live webhook secret go in the Vercel project settings.'
              : cardPaused
                ? 'Paused. The Stripe keys are in place, but card payments are switched off in the code (CARD_PAYMENTS_PAUSED in lib/payments-server.ts), so customers see no “Pay by card” button. Invoices are paid by cash, check or Venmo for now.'
              : cardPay
                ? 'Live. Invoices you send show a “Pay by card” button with an optional tip, and paid invoices land in the ledger automatically. A tip is recorded as a tip on the job, never as a payment on the invoice.'
                : 'Not set up — invoices are paid by cash, check or Venmo and you record them yourself. To accept cards, add the Stripe keys in the Vercel project settings (see README).'}
        </p>
      </div>

      <div className="card space-y-2">
        <div className="label">Backup</div>
        <p className="text-sm" style={{ color: 'var(--text2)' }}>
          Downloads a zip with every table as CSV plus all receipt photos. Your data is yours —
          keep a copy somewhere safe now and then.
        </p>
        <button className="btn" onClick={exportAll} disabled={exporting}>
          {exporting ? 'Building zip…' : <>Export all data</>}
        </button>
        {exportMsg && (
          <p
            className="text-sm"
            role={exportMsg.tone === 'error' ? 'alert' : 'status'}
            style={{
              color:
                exportMsg.tone === 'ok'
                  ? 'var(--green)'
                  : exportMsg.tone === 'warn'
                    ? 'var(--orange)'
                    : exportMsg.tone === 'error'
                      ? 'var(--red)'
                      : 'var(--text2)',
            }}
          >
            {exportMsg.text}
          </p>
        )}
      </div>

      <BusinessDocuments />

      <div className="card space-y-2">
        <div className="label">Recently deleted{deletedCount ? ` (${deletedCount})` : ''}</div>
        {deletedCount === 0 ? (
          <p className="text-sm" style={{ color: 'var(--text3)' }}>Nothing in the trash.</p>
        ) : (
          <div className="space-y-1 text-sm">
            {deleted.jobs.map((j) => (
              <RestoreRow key={j.id} label={`Job ${j.job_number} — ${j.title}`} onRestore={() => restore('jobs', j.id)} />
            ))}
            {deleted.quotes.map((q) => (
              <RestoreRow key={q.id} label={`Quote ${q.quote_number} — ${q.title}`} onRestore={() => restore('quotes', q.id)} />
            ))}
            {deleted.vehicles.map((v) => (
              <RestoreRow key={v.id} label={`Vehicle — ${vehicleLabel(v)}`} onRestore={() => restore('vehicles', v.id)} />
            ))}
            {deleted.customers.map((c) => (
              <RestoreRow key={c.id} label={`Customer — ${c.name}`} onRestore={() => restore('customers', c.id)} />
            ))}
          </div>
        )}
      </div>

      <div className="pb-4 text-right">
        <button className="btn btn-sm" onClick={() => supabase.auth.signOut()}>
          Sign out
        </button>
      </div>
    </div>
  )
}

function RestoreRow({ label, onRestore }: { label: string; onRestore: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg px-2 py-1" style={{ background: 'var(--bg2)' }}>
      <span className="truncate" style={{ color: 'var(--text2)' }}>{label}</span>
      <button className="btn btn-sm" onClick={onRestore}>Restore</button>
    </div>
  )
}
