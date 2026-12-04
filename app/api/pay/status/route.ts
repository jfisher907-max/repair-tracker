import {
  CARD_PAYMENTS_PAUSED,
  cardPaymentsConfigured,
  cardPaymentsMode,
  cardPaymentsOffered,
  cardPaymentsOwnerTest,
} from '@/lib/payments-server'

export const dynamic = 'force-dynamic'

/**
 * Public: tells the invoice page whether to offer customers a Pay-by-card
 * button, Settings whether the keys are Stripe's test or live ones, and the
 * owner's own browser whether a rehearsal on test keys is open to them.
 * Exposes only that — never a key. `ownerTest` opens nothing by itself: the
 * session route still demands the owner's sign-in before it starts a checkout.
 */
export async function GET() {
  return Response.json({
    enabled: cardPaymentsOffered(),
    paused: CARD_PAYMENTS_PAUSED && cardPaymentsConfigured(),
    mode: cardPaymentsMode(),
    ownerTest: cardPaymentsOwnerTest(),
  })
}
