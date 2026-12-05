// Dictation clean-up: spoken digits, in order and SKU contexts, become digits. A pure function, kept conservative: it
// only ever replaces a run of digit words (or "hash" before one), and every other word comes back exactly as it was.
//   "order four eight two one three"  ->  "order 48213"
//   "hash four eight two"             ->  "#482"
//   "I need one box"                  ->  "I need one box"   (one digit word alone is a normal word)

const DIGITS: Readonly<Record<string, string>> = { zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' }
/** Words that say the digits after them are an id: two digit words are enough there (three elsewhere). */
const ID_CONTEXT = new Set(['order', 'orders', 'number', 'sku', 'skus', 'invoice', 'ticket', 'id'])
/** "hash" before digit words: one is enough, and the run becomes `#` plus digits. */
const HASH = 'hash'
const MIN_RUN = 3
const MIN_RUN_IN_CONTEXT = 2

/** A word token split into its letters and the sentence punctuation after them (null when it has other characters). */
function word(token: string): { core: string; trail: string } | null {
  const m = /^([A-Za-z]+)([.,;:!?]*)$/.exec(token)
  return m ? { core: m[1]!.toLowerCase(), trail: m[2]! } : null
}

/**
 * Turns runs of spoken digits into digits. A run is digit words (zero to nine) one space apart; punctuation may follow
 * only its last word (and is kept). A run needs three words, two right after an id word (order, number, SKU, invoice,
 * ticket, id), one right after "hash" (which becomes `#`). Nothing else changes, including whitespace.
 */
export function cleanDictation(text: string): string {
  // Odd entries are the whitespace between words (kept as it was); even entries are the words.
  const parts = text.split(/(\s+)/)
  const out: string[] = []
  let i = 0
  while (i < parts.length) {
    const first = word(parts[i]!)
    // A digit run starts here when its words are one single space apart.
    if (first && first.core in DIGITS) {
      let end = i
      let digits = ''
      for (let j = i; j < parts.length; j += 2) {
        const w = word(parts[j]!)
        if (!w || !(w.core in DIGITS)) break
        digits += DIGITS[w.core]
        end = j
        if (w.trail !== '' || parts[j + 1] !== ' ') break
      }
      const prev = out.length >= 2 ? word(out[out.length - 2]!) : null
      const spaced = out.length >= 2 && out[out.length - 1] === ' '
      const prevCore = spaced && prev && prev.trail === '' ? prev.core : null
      const count = (end - i) / 2 + 1
      const need = prevCore === HASH ? 1 : prevCore !== null && ID_CONTEXT.has(prevCore) ? MIN_RUN_IN_CONTEXT : MIN_RUN
      if (count >= need) {
        const last = word(parts[end]!)!
        if (prevCore === HASH) { out.length -= 2; out.push(`#${digits}${last.trail}`) } else out.push(`${digits}${last.trail}`)
        i = end + 1
        continue
      }
    }
    out.push(parts[i]!)
    i++
  }
  return out.join('')
}
