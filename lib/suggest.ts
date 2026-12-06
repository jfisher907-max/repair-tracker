/**
 * Which suggestions fit what is typed in a field. Shared by the suggestion
 * list (components/SuggestInput) and by the Tab key, which takes the top one,
 * so the row shown first is always the row Tab writes.
 *
 * Four groups, best first: the option that IS what was typed, options that
 * start with it, options with a later word that starts with it, and options
 * that only contain it. Inside a group the list keeps its own order (makes and
 * models arrive sorted, years newest first). Case is ignored; with nothing
 * typed every option fits.
 */
function grouped(options: readonly string[], typed: string): string[][] {
  const needle = typed.trim().toLowerCase()
  const seen = new Set<string>()
  const groups: string[][] = [[], [], [], []]
  for (const option of options) {
    const text = option.trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    const hay = text.toLowerCase()
    if (!needle) groups[1].push(text)
    else if (hay === needle) groups[0].push(text)
    else if (hay.startsWith(needle)) groups[1].push(text)
    else if (startsAWord(hay, needle)) groups[2].push(text)
    else if (hay.includes(needle)) groups[3].push(text)
  }
  return groups
}

/** True when `needle` begins a word of `hay` other than the first. */
function startsAWord(hay: string, needle: string): boolean {
  for (let at = hay.indexOf(needle, 1); at !== -1; at = hay.indexOf(needle, at + 1)) {
    if (!/[a-z0-9]/.test(hay[at - 1])) return true
  }
  return false
}

/** The suggestions that fit, best first. */
export function rankSuggestions(options: readonly string[], typed: string, limit = 60): string[] {
  return grouped(options, typed).flat().slice(0, limit)
}

/**
 * What typed text may be completed to when nobody is looking at the list (it
 * arrived after Tab had moved on): the best fit, and only when it is the ONLY
 * one of its kind. "out" among a make's models has one answer; "2.5" between a
 * 2.5L and a 2.5L Turbo does not, and stays as typed. Null also when nothing
 * was typed, nothing fits, or the field already reads that way.
 */
export function soleCompletionFor(options: readonly string[], typed: string): string | null {
  if (!typed.trim()) return null
  const best = grouped(options, typed).find((group) => group.length > 0)
  if (!best || best.length !== 1) return null
  return best[0] !== typed ? best[0] : null
}
