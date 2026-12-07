# Turning on card payments

The app already contains everything needed to take a card online. Who is
offered a card button depends on which Stripe keys the site holds:

| Keys in Vercel | Customers | The owner, signed in on that device |
|---|---|---|
| none | no button | no button |
| **test** keys | no button | a **Test: pay … by card** button with a note |
| **live** keys | **Pay … by card** | the same button customers get |
| **live** keys, `CARD_PAYMENTS_PAUSED` set back to `true` | no button | no button |

Settings → **Card payments** says which of these the site is in.

## 1. Create the Stripe account

<https://dashboard.stripe.com/register> — business details, SSN or EIN for a
sole proprietorship, and the bank account payouts land in. The public details
(the name on a customer's card statement, 5 to 22 characters) are at
<https://dashboard.stripe.com/settings/public>.

## 2. Three environment variables in Vercel

Vercel → the project → Settings → Environment Variables. All three are
**server-side only — none may ever be given a `NEXT_PUBLIC_` prefix**, which
would publish them in the browser bundle.

| Variable | Where it comes from |
|---|---|
| `STRIPE_SECRET_KEY` | Stripe → Developers → API keys. Test: `sk_test_…`. Live: `sk_live_…`, or a restricted `rk_live_…` key (below) |
| `STRIPE_WEBHOOK_SECRET` | the signing secret of the webhook destination, step 3 |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API → `service_role` |

The service-role key is what lets the webhook write a payment when nobody is
signed in. It is powerful — treat it like the key to the database, because it
is one.

A restricted key is the safer live key: it can do only what the app does. Make
it with **Create restricted key** → "Powering an integration you built" →
"Choose your own", and set exactly these four rows, leaving every other row on
None:

| Row in Stripe | Level | What the app uses it for |
|---|---|---|
| Checkout Sessions | Write | opening a checkout, reading it back on the customer's return, and closing the earlier open ones for the same document |
| PaymentIntents | Read | finding the charge behind a paid checkout |
| Charges | Read | the charge itself, for the fee |
| Balance | Read | the fee Stripe took (the charge's balance transaction) |

This list was proven on a restricted test key on 2026-12-04: checkout, payment,
tip and fee all recorded. A key missing one of the last three still takes
payments, and what is lost shows in the server log as a `[card]` line on every
payment:

- Without **Balance**: no fee is booked ("Stripe refused the look at the fee").
  The app then looks at the charge alone, so the refund check below still
  works.
- Without **Charges** or **PaymentIntents**: the charge cannot be looked at at
  all ("Stripe will not let this key look at the charge"). No fee is booked,
  and the app cannot tell that a charge was refunded, so that protection is
  off for every payment, old ones included (see "A payment that was made hours
  ago" below).

The first live payment showing its fee on the job proves all four rows are
right. Stripe shows a live secret key once.

The key and the webhook destination (step 3) must come from the **same Stripe
account**, and when testing from the same sandbox. A key from one and a signing
secret from another opens the checkout, but the webhook's report fails its
signature check, and only the customer's return page records the payment.

## 3. Point Stripe at the webhook

Stripe → Developers → **Workbench** → **Webhooks** → create a destination.
Test mode and live mode each have their own destination and their own signing
secret.

- URL: `https://wingsnthings.repair/api/pay/webhook`
- Events: `checkout.session.completed` **and** `checkout.session.async_payment_succeeded`
- Payload: **Snapshot**. Stripe suggests "Thin"; the app reads the session out
  of the event itself, so a thin event records nothing.

Copy the **Signing secret** into `STRIPE_WEBHOOK_SECRET`, then redeploy so the
new variables take effect.

The second event only matters if a delayed payment method is ever turned on;
today the checkout is card-only and settles instantly.

## 4. Rehearse on test keys

Stripe's agreement does not allow testing in live mode with a real card. The
rehearsal is on test keys:

1. Sign in to the app on the device.
2. Open a **test** invoice's customer link on that same device. A "Test: pay
   $X by card" button appears, with a note. Nobody who is not signed in as the
   owner sees it, and the server refuses anyone else who asks.
3. Pay with card `4242 4242 4242 4242`, any future expiry, any CVC.
4. The payment (and a tip, if one was added) appears on the job.

No real money moves, but **the rows are real**: a test payment is written to
the ledger like any other. Use a test customer and delete the rows afterward.

## 5. Go live

The pause (`CARD_PAYMENTS_PAUSED` in `lib/payments-server.ts`) is off, so the
keys alone decide what customers are offered: nothing while the site holds
test keys, the card button once it holds live ones.

In the Stripe account's **live** mode, make a webhook destination exactly as in
step 3 and a restricted key with the four rows from step 2. Put the live key
and the live signing secret in Vercel, in place of the test ones, and redeploy.
From that redeploy Settings → Card payments reads "Live" and every unpaid
invoice link shows the button.

To stop card payments again without touching the keys, set
`CARD_PAYMENTS_PAUSED` back to `true` and ship it.

Stripe does not allow a live test with a real card, but the live key and the
live signing secret can both be proven before any customer pays, with no
charge:

- **The signing secret.** Add one harmless event to the live destination for a
  minute (`customer.created`), then create a customer by hand in the Dashboard
  and delete it. Stripe's delivery for that event reads **200** when the secret
  in Vercel is this destination's, and **400** when it is not (the server log
  then has a `[card] webhook signature check failed` line). Take the extra
  event off again. The app answers an event it does not handle with a 200 and
  does nothing with it.
- **The key.** Open an unpaid invoice's link, tap Pay, and go back from
  Stripe's page without entering a card. Stripe's page opening at all means
  the key works and may open checkouts; the invoice then reads "No charge was
  made."

What is left for the first real payment is the key's Read rows (PaymentIntents,
Charges, Balance), which only a settled charge uses. Read the ledger after it.
A payment, a fee, and (if one was added) a tip, written a second or two before
the customer's page came back, means everything is right.

A key or a signing secret pasted with a space or a line break on its end is
tidied before use. If the key and the signing secret are ever from different
modes (one test, one live), the webhook refuses every report with a 409 and a
`[card] ... must come from the same mode` log line, and writes nothing.

## What Stripe's page offers besides a card

Every session is created with `payment_method_types: ['card']`. With Link
switched on in the Stripe account, Stripe's page still shows more than a card
form: Apple Pay or Google Pay, a Link button, and two rows Link brings with it,
"Bank" (Link's Instant Bank Payments) and "Klarna". Seen on the test account on
2026-12-05. Stripe's documentation says both confirm at once and pay out like a
card, and that the charge reads as a Link payment. The recorder would then
treat one as it treats a card: the ledger row reads "Paid online by card" and
the fee booked is whatever Stripe took. Neither has been paid with here.

They are switched off in the Stripe Dashboard, not in this code: Klarna alone
in the Link settings ("Pay later with Klarna"); the bank row only by turning
Link off altogether, in the payment method settings. Test mode and live mode
each have their own settings.

Stripe's API version 2026-09-30.endive removes `payment_method_types` from
Checkout (a 400 if it is passed). The installed `stripe` package pins
2026-07-29.dahlia, so nothing changes until that package is upgraded. When it
is, pass `allowed_payment_method_types` instead.

## Tips

On an invoice, above the card button, the customer may add a tip: No tip (the
default), $10, $20, $50, or another amount up to $500.00. The page says the tip
is optional and not part of the invoice; Stripe's page shows it as its own
line, "Optional tip", with the same statement.

- A tip is **never a payment**. The charge is split when it is recorded: the
  invoice amount becomes a `card` payment on the job, and the tip becomes a row
  in `tips` (method `card`, note "Added at card checkout"). It changes nothing
  owed, is not part of the sale, and carries no sales tax.
- The tip is the one amount the customer supplies. It is a whole number of
  cents from 0 to 50,000; anything else is refused, never rounded.
- The tip row carries the Stripe charge in `tips.external_ref` (unique), so a
  retried webhook cannot post the tip twice.
- Deposits take no tip.
- Stripe's fee is taken on the whole charge, tip included.

## Deposits on approved quotes

The same three keys also turn on **deposits**. On any quote, pick a deposit
rule — *Parts*, *50%*, or a custom dollar amount — and it rides along:

- The customer sees the deposit on the quote and in the approval box, and
  agrees to it as part of approving. The figure follows what they actually
  approve: if they untick a line, the deposit shrinks with it.
- Once approved, a **Pay deposit by card** button appears on their quote page.
  Paying it **creates the job** automatically (same job the *Convert* button
  would make) and records the deposit against it.
- The deposit counts toward the final invoice, so the customer is only ever
  charged the remaining balance. Nothing is double-collected.
- You can also take a deposit in cash or by check — record it on the job as a
  normal payment. The quote page then shows the deposit as received and stops
  offering the card button.

## How the money is recorded

- The customer pays on Stripe's own hosted page — card details never touch
  this app or its server, which keeps PCI scope at the simplest tier.
- Stripe reports the completed payment to `/api/pay/webhook`, which verifies
  the signature before believing anything. As a backstop, the customer's own
  return from Checkout also reconciles with Stripe directly, so the page never
  shows "pay again" over money that already moved. Both paths run the same
  idempotent recorder, so a payment can never post twice.
- **The balance on any invoice is the job total minus every payment ever
  recorded on that job.** Invoices are whole-job snapshots (revisions, never
  installments), so a deposit — or a payment made against an invoice that was
  later voided and reissued — always carries to the live invoice and is never
  re-billed.
- The payment is written to the ledger as a normal `card` payment, exactly as
  if it had been entered by hand, and the job and invoice statuses follow.
- Stripe deposits **net** of its fee, so the fee is booked automatically as a
  "Payment fees" expense from Stripe. The ledger stays on gross, so the
  reports remain honest.
- Stripe reports a payment a moment before it has worked out its own fee, so
  the webhook usually records the payment with no fee. It then looks again
  after it has answered Stripe, about 3 and 8 seconds later
  (`bookFeeWhenReady`), and books the fee when it is there. The customer's
  return page does the same if it was the first to record the payment. Before
  this, the fee was booked only when the customer's browser made it back to
  the invoice. If Stripe still has no fee after the second look, the payment
  stands and the fee row is missing: add it by hand under Expenses.
- Webhook retries are idempotent: the payment carries Stripe's PaymentIntent
  id in `payments.external_ref`, which is unique, so the same money cannot
  post twice.

## When something goes wrong (`lib/card-guard.ts`)

The owner is emailed, through the same Resend setup as the request alerts
(`RESEND_API_KEY`, `OWNER_NOTIFY_EMAIL`), in three cases. All three emails come
from the webhook only, the one route nobody but Stripe can reach.

- **"Card payment NOT recorded"**: Stripe took the money and the write to the
  job was refused (the database was down, the invoice no longer exists). Stripe
  resends its report for about three days and each one is tried again, so most
  causes clear themselves; the email goes out each time a try fails. Do not
  enter the payment by hand while retries are still coming: a hand entry and a
  late retry together post it twice.
- **"Card payment needs a look"**: the payment was recorded, and it landed
  somewhere odd: the invoice is now paid over its total (the email gives the
  figure), the invoice had been voided, the job is deleted, or a deposit was
  already covered. Nothing is changed or refunded automatically.
- **"Card payment refunded or disputed before it was recorded"**: Stripe shows
  the charge refunded or disputed, in whole or in part, and the payment is not
  on the job. The app never writes such a charge (below), so if part of it was
  kept, it has to be entered by hand. This only happens when a payment could
  not be written at first and was refunded or disputed before a later try. An
  ordinary refund, with the payment on the job, sends nothing.

Three things keep a customer from paying the same bill twice:

- Opening a checkout closes every earlier open checkout for the same invoice
  or estimate. A checkout otherwise stays payable for 60 to 90 minutes, which
  is how a customer who backed out to change the tip, or two people holding
  the same link, could pay twice.
- Recording a payment closes them too. That covers the checkout a second
  person opened while the first was typing in their card: opening it could not
  close the first (already paid), so the first payment closes it when it lands
  on the job. Only the call that writes the payment does this (the webhook or
  the customer's return page, whichever gets there first): a report Stripe
  sends again later closes nothing, so it cannot close a checkout opened
  since.
- If Stripe says a payment went through and the page has not seen it recorded,
  the browser remembers that checkout and asks about it again on the next
  visit. A reload re-checks (and tries the write again) and does not draw the
  pay button. The page says the payment went through and asks them not to pay
  again.

When the return page cannot ask Stripe what became of a checkout (Stripe slow
or down, this server failing), `/api/pay/session-state` answers 502, never
"no such checkout". The page says it could not check, asks the customer not to
pay again, and tells someone who did not pay that nothing was charged. It
keeps asking by itself for as long as the page stays open (quickly at first,
then once a minute, then every five minutes), asks at once when the phone gets
its signal back or the customer returns to the tab, and remembers the checkout
for the next visit. Each time it asks, answered or not, it also reads the
invoice or estimate again: a payment the webhook has written then shows as
paid on the page even while Stripe cannot be asked. Only this
site's own "no such checkout" (404) or "not a checkout id" (400) is read as
"nothing moved". Any other answer that is not a yes is read as "could not
check": a fault, no answer in time, or a refusal from in front of the site (a
rate limit, a "checking your browser" page).

A read of the invoice or estimate that fails (a phone with no signal, just
back from Stripe's page) never shows "this link isn't valid"; only the
database saying there is no such document does. A document already on screen
stays there. With nothing on screen yet, the page says it could not load,
tries again five times by itself, and still says above that what became of the
payment. A link whose token is not a token at all (mistyped, cut off) is the
exception: the database would refuse to look it up, which to the page looks
like a failed read, so the page checks the token's shape first and says "this
link isn't valid" at once, without reading anything (`lib/link-token.ts`).

The page's own requests have time limits: 25 seconds to open a checkout, 20 to
ask about one, 10 to read whether cards are on, 30 to send an approval or a
decline. Each covers the whole answer, its body included. The server's calls
to Stripe have shorter ones (ten seconds twice to open a checkout), so a
stalled Stripe reads as "could not be opened, try again in a minute" and never
as a button stuck on "Opening secure checkout…". A re-read of the invoice or
estimate that stalls holds up the next question to Stripe for 15 seconds at
most.

A payment that was made hours ago, is not on the job, and whose charge Stripe
cannot show at that moment is not written until Stripe can show it: that is
exactly the payment the owner may have refunded and taken off the job, and the
customer's old return link can ask for it at any time. A payment just made is
written as before, whether or not Stripe can show the charge yet. The wait is
for a Stripe that is slow or down. When Stripe refuses the look outright (a
restricted key without the Charges or PaymentIntents row), waiting would never
end and a real payment would never be written, so it is written, with a
`[card] Stripe will not let this key look at the charge` line in the log. With
such a key the refund check is off; the fix is the key's rows.

A customer who changes the tip and then changes it back inside the same half
hour sends a request identical to their first one, and Stripe answers an
identical request from memory: the first checkout, as it read when it was
made, although opening the second one closed it. So `/api/pay/session` looks
an answer from Stripe's memory up as it stands now. Still open: it is handed
back (the repeat tap). Closed: a new checkout is opened. Already paid: no
second checkout, the customer is sent to the return page for the one they
paid, which records it. When Stripe cannot be asked at that moment, the
remembered checkout is handed back as it is, which is right for a repeat tap,
and no other checkout is closed on the strength of that answer.

A report to the webhook whose signature does not check is refused with a 400
and a `[card] webhook signature check failed` line in the server log. With the
wrong signing secret set, every report ends that way.

A customer who leaves Stripe's page without paying comes back by one of three
roads, and all three end at "No charge was made." Stripe's own back arrow
returns to `?canceled=1`. The browser's back button, and a swipe back on a
phone, bring the page back exactly as it was left with nothing in the URL, and
they are the common ones. So the page notes which checkout it opened before it
leaves (`leaveForCheckout`, kept for the life of the tab only) and asks Stripe
about that checkout however the customer returns. Stripe's answer decides the
words: not paid reads "No charge was made."; paid reads as paid, also when the
customer paid and then came back with the back button. `/api/pay/session`
returns the session id beside the URL for this. The URL already carries it, and
the id opens nothing without the document's token.

A checkout is not opened at all for an invoice whose job has been deleted, or
for a deposit on an extra-work estimate whose job is finished and which has
not yet been moved to its own job ("Start a new job"). The checkout is always
in dollars: Stripe's Adaptive Pricing is switched off on every session.

When Stripe refuses to open a checkout, the customer reads plain words and
Stripe's own message goes to the server log (`[card] ...` lines). Only the
owner's rehearsal on test keys is shown Stripe's message itself.

## What is deliberately NOT possible

- The page never tells the server how much of the invoice to charge — that
  amount is read from the invoice server-side. The tip is the only figure the
  page sends, and it is checked on the server and again when the charge is
  split.
- `record_card_payment` and `record_deposit_payment` are granted to
  `service_role` only. The token is shared with the customer, so an `anon`
  grant would let anyone holding a link mark their own invoice paid. This is
  enforced in the database, not just in the app.
- On test keys, only the signed-in owner can open a checkout. The check is on
  the server (`isOwnerRequest`), not only in what the page shows.
- The amount comes from Stripe's settled figure, and only a USD charge is
  accepted. With the live webhook secret in place, a test-mode event fails the
  signature check and cannot post into the ledger; and a report from the other
  mode than the site's key is refused even when its signature checks.
- A charge that Stripe shows as refunded or disputed, in whole or in part, is
  never written to a job by the app: not from the customer's old return link
  (which reaches the recorder without a sign-in), and not from a report sent
  again. The checkout itself stays "paid" in Stripe for ever, so the recorder
  looks at the charge.
- The redirect back from Checkout is built from the shop's own domain, never
  from the request's `Origin` header, so a forwarded link can't send a paying
  customer to a look-alike page afterward.
- Already-paid and voided invoices, and already-covered deposits, are refused
  before checkout opens.

## Not handled

- A refund or a dispute made in Stripe does not come back into the app. Record
  it by hand on the job: refund in Stripe first, then delete that payment on
  the job (after a part refund, enter what was kept by hand). In that order
  the app leaves the job alone afterwards (above). The other order is not
  guarded: a payment deleted on the job while Stripe still shows its charge
  as paid and whole is written again the next time its return link is opened
  or its report is sent.
- A customer who pays, is refunded, has the payment deleted, and tries to pay
  the same amount with the same tip again inside the same half hour is sent
  back to the invoice instead of to a new checkout. It clears by itself when
  the half hour turns.
- An extra-work estimate with a deposit, written against a job that is
  finished and paid in full, shows the customer "Deposit received" before
  anything was paid, until the owner taps "Start a new job". The card checkout
  refuses it (above); the wording is `quote_deposit_outstanding_cents`, which
  caps the deposit at what the old job still owes, and needs a migration.
- The two public routes (`/api/pay/session`, `/api/pay/session-state`) are not
  rate-limited. Someone holding an invoice link can open checkouts over and
  over; each one closes the last, and no money moves.
