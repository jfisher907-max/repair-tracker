/**
 * The token in a customer's link (/i/…, /q/…) is a UUID the database made.
 *
 * Anything else in its place is not a link this site ever sent: a mistyped or
 * cut-off address. The database will not even look such a token up. It answers
 * with an error ("invalid input syntax for type uuid"), and to the page an
 * error looks like a read that failed. Checking the shape first keeps that
 * from being shown as "we could not load this, check your connection", which
 * sends the customer off to fix a connection that is fine.
 *
 * The same shape the checkout route asks for (app/api/pay/session).
 */
const LINK_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Whether `token` has the shape of a link token at all. */
export function isLinkToken(token: string): boolean {
  return LINK_TOKEN.test(token)
}
