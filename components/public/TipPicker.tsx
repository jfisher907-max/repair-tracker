'use client'

import { TIP_CHOICES_CENTS, TIP_OPTIONAL_NOTE, type TipPick } from '@/lib/card-tip'

/**
 * The tip choice above "Pay by card" on a customer's invoice. Starts on
 * "No tip" and never moves off it by itself. The sentence under the choices is
 * not decoration: it is the written statement that the tip may be declined
 * (see TIP_LINE_NAME in lib/card-tip for why it must stay).
 *
 * Drawn for the invoice page's dark band, with its own colours.
 */
export default function TipPicker({
  pick,
  onPick,
  error,
  disabled,
}: {
  pick: TipPick
  onPick: (pick: TipPick) => void
  /** Why the typed amount cannot be charged, or null. */
  error: string | null
  disabled?: boolean
}) {
  const options: { key: string; label: string; pick: TipPick; on: boolean }[] = [
    { key: 'none', label: 'No tip', pick: { kind: 'none' }, on: pick.kind === 'none' },
    ...TIP_CHOICES_CENTS.map((cents) => ({
      key: String(cents),
      label: `$${cents / 100}`,
      pick: { kind: 'preset', cents } as TipPick,
      on: pick.kind === 'preset' && pick.cents === cents,
    })),
    {
      key: 'other',
      label: 'Other',
      pick: { kind: 'other', text: pick.kind === 'other' ? pick.text : '' },
      on: pick.kind === 'other',
    },
  ]

  return (
    <fieldset className="w-full max-w-sm" style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <legend className="mb-2 text-sm font-semibold" style={{ color: '#e8ebf2', padding: 0 }}>
        Add a tip?{' '}
        <span style={{ color: '#8b94a7', fontWeight: 400 }}>Optional</span>
      </legend>
      <div className="grid grid-cols-5 gap-1.5">
        {options.map((o) => (
          <button
            key={o.key}
            type="button"
            className="btn !px-1 text-sm"
            aria-pressed={o.on}
            disabled={disabled}
            style={
              o.on
                ? {
                    borderColor: 'var(--action-primary)',
                    backgroundColor: 'color-mix(in srgb, var(--action-primary) 24%, transparent)',
                    color: '#ffffff',
                  }
                : { color: '#e8ebf2' }
            }
            onClick={() => onPick(o.pick)}
          >
            {o.label}
          </button>
        ))}
      </div>
      {pick.kind === 'other' && (
        <label className="mt-2 flex items-center gap-2">
          <span className="text-base font-semibold" style={{ color: '#c9cfdb' }} aria-hidden>
            $
          </span>
          <input
            className="input"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            aria-label="Tip amount in dollars"
            aria-invalid={!!error}
            value={pick.text}
            disabled={disabled}
            onChange={(e) => onPick({ kind: 'other', text: e.target.value })}
          />
        </label>
      )}
      {error && (
        <p role="alert" className="mt-1 text-xs" style={{ color: '#f58e8b' }}>
          {error}
        </p>
      )}
      <p className="mt-2 text-xs" style={{ color: '#8b94a7' }}>
        {TIP_OPTIONAL_NOTE}
      </p>
    </fieldset>
  )
}
