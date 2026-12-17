import { anonClient } from '@/lib/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * The daily check-in: a few real database reads so the project is never idle.
 *
 * The database is on Supabase's free plan, which switches a project off when it
 * sees too little use over a week. On 2026-12-16 the live one was off for 8
 * hours: no sign-in, no customer links, no service requests. Supabase's own
 * guidance is "a few user requests to the database each day", so vercel.json
 * calls this three times a day (6 AM, noon and 6 PM Juneau, an hour later in
 * summer). Three because Vercel neither retries a failed run nor promises every
 * one, and each schedule may run only once a day on its free plan.
 *
 * This makes a pause less likely. It does not rule one out, and it cannot
 * switch a paused database back on: that is a button in Supabase's dashboard.
 *
 * Open to anyone, with no secret, because there is nothing here to protect. It
 * takes no input, runs the same lookups any visitor can run by opening a
 * customer link with a made-up address, and answers only yes or no. It must
 * stay that way: never read a real document here, and never call a function
 * that writes (log_invoice_opened, mark_quote_viewed).
 */

/** No document can have this address: tokens are random UUIDs, never all zeros. */
const NO_SUCH_TOKEN = '00000000-0000-0000-0000-000000000000'

const READS = ['get_public_invoice', 'get_public_quote', 'get_public_statement'] as const

export async function GET() {
  const supabase = anonClient()

  const results = await Promise.all(
    READS.map(async (fn) => {
      // A database that is off can leave a call hanging, so each has a limit.
      const { error } = await supabase
        .rpc(fn, { token: NO_SUCH_TOKEN })
        .abortSignal(AbortSignal.timeout(10_000))
      return { fn, error }
    }),
  )

  const failed = results.filter((r) => r.error)
  for (const { fn, error } of failed) {
    // The runtime log is the only place this can be seen afterwards. Capped: a
    // database that is off can answer with a whole HTML error page.
    console.error(`[check-in] ${fn} failed: ${(error?.message ?? '').slice(0, 300)}`)
  }

  const ok = failed.length === 0
  if (ok) console.log(`[check-in] database answered ${READS.length} of ${READS.length} reads`)

  return Response.json({ ok }, { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } })
}
