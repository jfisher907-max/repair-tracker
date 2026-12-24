import { formatCents } from '@/lib/money'
import type { PartsBreakdown } from '@/lib/parts-breakdown'

/** The foot of a job's Parts list: his cost, O'Reilly's walk-in price and what
 *  the customer is charged, on the same parts (lib/parts-breakdown). Owner only:
 *  never import this from a customer-facing page. */
export default function PartsPriceBreakdown({
  data,
  noCharge,
  quoteReadFailed,
  quoteWord,
  onAddWalkIn,
}: {
  data: PartsBreakdown
  noCharge: boolean
  /** The estimate's walk-in prices did not load, so "missing" may be wrong. */
  quoteReadFailed: boolean
  /** "estimate" on a car, "quote" on an aircraft. */
  quoteWord: string
  /** Opens the edit form of the part that needs a price, by its line id. */
  onAddWalkIn: (lineId: string) => void
}) {
  if (data.parts === 0) return null
  const { cost_cents: cost, walk_in_cents: walkIn, charged_cents: charged } = data
  const overWalkIn = walkIn != null && charged != null ? charged - walkIn : null
  const overCost = charged != null && data.awaiting === 0 ? charged - cost : null
  const pct =
    overWalkIn != null && walkIn ? Math.round((Math.abs(overWalkIn) / walkIn) * 100) : 0
  const pctText = pct >= 1 ? ` (${pct}%)` : ''
  const next = data.missing[0]

  return (
    <div
      id="parts-breakdown"
      className="space-y-1 rounded-lg border p-3"
      style={{ borderColor: 'var(--border2)' }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <div className="label !mb-0">Price breakdown</div>
        <span className="text-xs" style={{ color: 'var(--text3)' }}>
          {walkIn != null && data.compared < data.parts
            ? `${data.compared} of ${data.parts} parts`
            : `${data.parts} part${data.parts === 1 ? '' : 's'}`}
          {', before sales tax'}
        </span>
      </div>

      <Line label={data.awaiting > 0 ? 'Your cost so far' : 'Your cost'} value={formatCents(cost)} />
      <Line label="O’Reilly walk-in" value={walkIn != null ? formatCents(walkIn) : 'Not added yet'} dim={walkIn == null} />
      <Line label="What you charge" value={charged != null ? formatCents(charged) : 'Typed by hand'} dim={charged == null} />

      {(overWalkIn != null || overCost != null) && (
        <div className="mt-1 space-y-1 border-t pt-1" style={{ borderColor: 'var(--border)' }}>
          {overWalkIn != null &&
            (overWalkIn > 0 ? (
              <Line strong label="Over walk-in" value={`${formatCents(overWalkIn)}${pctText}`} color="var(--orange)" />
            ) : overWalkIn < 0 ? (
              <Line strong label="Customer saves" value={`${formatCents(-overWalkIn)}${pctText}`} color="var(--green)" />
            ) : (
              <Line strong label="Compared to walk-in" value="Same price" />
            ))}
          {overCost != null && (
            <Line
              label={overCost < 0 ? 'Under your cost' : 'Over your cost'}
              value={formatCents(Math.abs(overCost))}
              color={overCost < 0 ? 'var(--red)' : undefined}
            />
          )}
        </div>
      )}

      {noCharge && (
        <Note>This is a no-charge job, so the customer pays nothing for these parts.</Note>
      )}
      {charged == null && (
        <Note>
          The parts total on this job was typed in by hand under Money, so it can’t be split between
          these parts.
        </Note>
      )}
      {data.awaiting > 0 && (
        <Note>
          {data.awaiting === 1
            ? '1 of these parts has no cost entered yet.'
            : `${data.awaiting} of these parts have no cost entered yet.`}
        </Note>
      )}
      {data.returns > 0 && <Note>Returned parts are not taken out of these numbers.</Note>}
      {quoteReadFailed && (
        <Note>{`The walk-in prices saved on the ${quoteWord} didn’t load. Refresh the page to try again.`}</Note>
      )}
      {next && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="min-w-0 text-xs" style={{ color: 'var(--text3)' }}>
            {data.compared === 0
              ? 'Add O’Reilly’s walk-in price to a part to compare it.'
              : data.missing.length === 1
                ? '1 part has no walk-in price, so it’s left out.'
                : `${data.missing.length} parts have no walk-in price, so they’re left out.`}
          </span>
          <button type="button" className="btn btn-sm max-w-full" onClick={() => onAddWalkIn(next.id)}>
            <span className="truncate">{`Add walk-in: ${next.description}`}</span>
          </button>
        </div>
      )}
    </div>
  )
}

function Line({
  label,
  value,
  color,
  strong,
  dim,
}: {
  label: string
  value: string
  color?: string
  strong?: boolean
  dim?: boolean
}) {
  return (
    <div className={`flex items-center justify-between gap-2 ${strong ? 'font-semibold' : ''}`}>
      <span style={{ color: 'var(--text2)' }}>{label}</span>
      <span
        className={dim ? 'text-sm' : 'money'}
        style={{ color: dim ? 'var(--text3)' : color }}
      >
        {value}
      </span>
    </div>
  )
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-xs" style={{ color: 'var(--text3)' }}>
      {children}
    </p>
  )
}
