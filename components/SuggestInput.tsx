'use client'

import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import Overlay from '@/components/Overlay'
import { rankSuggestions, soleCompletionFor } from '@/lib/suggest'

const TOUCH_FIRST = '(pointer: coarse)'

function watchTouchFirst(onChange: () => void) {
  const query = window.matchMedia(TOUCH_FIRST)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

type Props = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'list'> & {
  value: string
  onValue: (value: string) => void
  /** What the field may be completed to. Still free text: never a locked list. */
  options: readonly string[]
  /** The list for what is typed so far has not arrived yet. */
  loading?: boolean
  /** A <datalist> holding the same options, for a touch-first device. */
  nativeListId: string
  /**
   * Show the options as soon as the field is entered EMPTY, by Tab or by a
   * click, with no typing (the engine list: its options start with numbers
   * nobody wants to type). Nothing is marked until a key picks a row, so Tab
   * alone still leaves the field blank.
   */
  openOnEntry?: boolean
}

/**
 * A free-text field with suggestions that the keyboard can take: type part of
 * the answer, press Tab, and the field is completed and the next one is ready.
 *
 * At a desk (a mouse or trackpad is the main pointer) the field draws its own
 * list, with the best fit marked:
 *   Tab         writes the marked row and moves on (Shift+Tab: back)
 *   Enter       writes the marked row and stays (and does not submit a form)
 *   Up / Down   move the mark; one step above the top row marks nothing
 *   Esc         closes the list and keeps what was typed
 * A row is marked only once something has been typed here, so tabbing through
 * a form that is already filled in changes nothing; and never for an emptied
 * field, so a field can be cleared and left blank.
 *
 * With openOnEntry the list also shows itself when the field is entered empty.
 * The same rule holds: no row is marked until Down (or typing) picks one, so
 * Tab straight through leaves the field blank rather than taking the first row.
 *
 * Tab can outrun a list that is still loading (models wait on the make,
 * engines on the model). A field left with typed text that nothing fitted yet
 * remembers it, and is completed when a list arrives that has exactly one
 * answer for it (soleCompletionFor) — unless the field has been entered or
 * changed since, or Esc said to keep the text.
 *
 * A phone or tablet keeps the browser's own suggestions (the <datalist>),
 * exactly as before: this list is not drawn there.
 */
export default function SuggestInput({
  value,
  onValue,
  options,
  loading = false,
  nativeListId,
  openOnEntry = false,
  onKeyDown,
  onFocus,
  onBlur,
  onClick,
  onMouseDown,
  ...rest
}: Props) {
  const touchFirst = useSyncExternalStore(
    watchTouchFirst,
    () => window.matchMedia(TOUCH_FIRST).matches,
    () => true,
  )
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  /** Something was typed here since the field was entered. */
  const typedHere = useRef(false)
  /** Esc, or stepping the mark off the list, said: keep what I typed. */
  const keptAsTyped = useRef(false)
  /** The mouse press now under way is the one that enters the field. */
  const pressEnters = useRef(false)
  const [open, setOpen] = useState(false)
  /** The marked row; -1 marks nothing. */
  const [active, setActive] = useState(-1)
  /** Typed text Tab left behind before any list fitted it. */
  const [awaiting, setAwaiting] = useState<string | null>(null)

  const ready = loading ? [] : options
  const rows = open && !touchFirst ? rankSuggestions(ready, value) : []
  // A list whose only row is what the field already says offers nothing.
  const shown = rows.length > 0 && !(rows.length === 1 && rows[0] === value)
  const at = shown ? Math.min(active, rows.length - 1) : -1
  const marked = at >= 0 ? rows[at] : null

  function accept(row: string) {
    if (row !== value) onValue(row)
    setOpen(false)
    setAwaiting(null)
  }

  // A list arrived after Tab had already moved on.
  useEffect(() => {
    if (awaiting === null || awaiting !== value || loading) return
    const done = soleCompletionFor(options, awaiting)
    if (done) onValue(done)
  }, [awaiting, value, loading, options, onValue])

  // The list is fixed to the screen (it lives on <body>), so it is placed
  // against the field here and again whenever the page moves under it.
  useLayoutEffect(() => {
    if (!shown) return
    const place = () => {
      const field = inputRef.current
      const list = listRef.current
      if (!field || !list) return
      const r = field.getBoundingClientRect()
      // The page's own width and height: window.innerHeight would count the
      // strip a scrollbar covers, and the last row would sit under it.
      const viewW = document.documentElement.clientWidth
      const viewH = document.documentElement.clientHeight
      const width = Math.min(Math.max(r.width, 220), viewW - 16)
      const below = viewH - r.bottom - 12
      const above = r.top - 12
      const up = below < 180 && above > below
      list.style.width = `${width}px`
      list.style.left = `${Math.max(8, Math.min(r.left, viewW - width - 8))}px`
      list.style.maxHeight = `${Math.max(96, Math.min(292, up ? above : below))}px`
      // Upward, it hangs from the field by its own measured height, so its
      // place never rests on the height of the window.
      list.style.top = `${up ? Math.max(8, r.top - 4 - list.offsetHeight) : r.bottom + 4}px`
    }
    // A resize can report the old window for one frame; place again on the next.
    let frame = 0
    const moved = () => {
      place()
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(place)
    }
    place()
    window.addEventListener('scroll', moved, true)
    window.addEventListener('resize', moved)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', moved, true)
      window.removeEventListener('resize', moved)
    }
  }, [shown, rows.length])

  useEffect(() => {
    if (at < 0) return
    document.getElementById(`${listId}-${at}`)?.scrollIntoView({ block: 'nearest' })
  }, [at, listId])

  return (
    <>
      <input
        {...rest}
        ref={inputRef}
        value={value}
        list={touchFirst ? nativeListId : undefined}
        autoComplete={touchFirst ? rest.autoComplete : 'off'}
        role={touchFirst ? undefined : 'combobox'}
        aria-autocomplete={touchFirst ? undefined : 'list'}
        aria-expanded={touchFirst ? undefined : shown}
        aria-controls={shown ? listId : undefined}
        aria-activedescendant={at >= 0 ? `${listId}-${at}` : undefined}
        onChange={(e) => {
          onValue(e.target.value)
          typedHere.current = true
          keptAsTyped.current = false
          setAwaiting(null)
          setOpen(true)
          // An emptied field marks nothing: Tab must be able to leave it blank.
          setActive(e.target.value.trim() ? 0 : -1)
        }}
        onFocus={(e) => {
          typedHere.current = false
          keptAsTyped.current = false
          setAwaiting(null)
          // Entered empty: show what there is to choose from, marking nothing.
          // If the list is still on its way, it shows when it arrives.
          if (openOnEntry && !touchFirst && !value.trim()) {
            setActive(-1)
            setOpen(true)
          }
          onFocus?.(e)
        }}
        onBlur={(e) => {
          setOpen(false)
          onBlur?.(e)
        }}
        onMouseDown={(e) => {
          pressEnters.current = document.activeElement !== inputRef.current
          onMouseDown?.(e)
        }}
        onClick={(e) => {
          onClick?.(e)
          const entered = pressEnters.current
          pressEnters.current = false
          if (touchFirst) return
          // The click that entered the field has already opened its list
          // (openOnEntry): toggling here would shut it again at once.
          if (entered && openOnEntry && !value.trim()) return
          // A click shows the list; it marks a row only if this visit typed one.
          setActive(typedHere.current ? 0 : -1)
          setOpen((was) => !was)
        }}
        onKeyDown={(e) => {
          onKeyDown?.(e)
          if (touchFirst || e.defaultPrevented) return
          if (e.key === 'ArrowDown') {
            e.preventDefault()
            if (!shown) {
              setOpen(true)
              setActive(0)
            } else {
              const next = at + 1 >= rows.length ? -1 : at + 1
              keptAsTyped.current = next < 0
              setActive(next)
            }
          } else if (e.key === 'ArrowUp' && shown) {
            e.preventDefault()
            const next = at < 0 ? rows.length - 1 : at - 1
            keptAsTyped.current = next < 0
            setActive(next)
          } else if (e.key === 'Enter' && marked) {
            // Finish the field; a form around it is not sent by this Enter.
            e.preventDefault()
            accept(marked)
          } else if (e.key === 'Escape' && shown) {
            e.preventDefault()
            e.stopPropagation()
            keptAsTyped.current = true
            setOpen(false)
          } else if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
            // Not prevented: the same key press still moves to the next field.
            if (marked) accept(marked)
            else if (
              typedHere.current &&
              !keptAsTyped.current &&
              value.trim() &&
              rankSuggestions(ready, value, 1).length === 0
            ) {
              setAwaiting(value)
            }
          }
        }}
      />
      {shown && (
        <Overlay>
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            className="glass-dialog suggest-list"
            // Keeps the cursor in the field while a row is clicked.
            onMouseDown={(e) => e.preventDefault()}
          >
            {rows.map((row, i) => (
              <div
                key={row}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === at}
                data-active={i === at ? 'true' : undefined}
                className="suggest-row"
                onClick={() => accept(row)}
              >
                <span className="suggest-row-text">{row}</span>
                {i === at && <span className="suggest-key" aria-hidden="true">Tab</span>}
              </div>
            ))}
            {marked && <div className="suggest-foot">Esc keeps what you typed</div>}
          </div>
        </Overlay>
      )}
    </>
  )
}
