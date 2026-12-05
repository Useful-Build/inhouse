// Dictation clean-up: spoken digits after an id word become digits. A pure function, kept conservative: it only ever
// replaces a run of digit words that comes right after an id word ("order", "number", "SKU", "invoice", "ticket", "id")
// with three or more of them, or right after "hash" with one or more. Every other word comes back exactly as it was.
//   "order four eight two one three"  ->  "order 48213"
//   "hash four eight two"             ->  "#482"
//   "one two three go"                ->  "one two three go"      (no id word: counting, not an id)
//   "ticket one two people"           ->  "ticket one two people" (two words: a quantity)
// A run that another number word follows ("order one two three twenty", "... hundred", "... oh", "double") might be part
// of a longer number said in words, so the whole run is left alone rather than half converted.

const DIGITS: Readonly<Record<string, string>> = { zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' }
const ID_WORDS = new Set(['order', 'number', 'sku', 'invoice', 'ticket', 'id'])
const HASH = 'hash'
const MIN_RUN_AFTER_ID = 3
/** A word that says the digits before it may be part of a bigger number: ten to nineteen, the tens, hundreds, "oh", "double", "point", or a digit. */
const NUMBERISH = /^(?:ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|hundred|thousand|million|billion|oh|o|double|triple|point|dot|dash|\d.*)$/

/** A word token split into its letters and the sentence punctuation after them (null when it has other characters). */
function word(token: string): { core: string; trail: string } | null {
  const m = /^([A-Za-z]+)([.,;:!?]*)$/.exec(token)
  return m ? { core: m[1]!.toLowerCase(), trail: m[2]! } : null
}

/** Whether `token` could carry on a number said in words (also its hyphenated forms: "twenty-one", "nineteen-ninety", "four-teen"). */
const continuesNumber = (token: string): boolean => {
  const [head, ...rest] = token.toLowerCase().replace(/[.,;:!?)]+$/, '').split('-')
  return NUMBERISH.test(head!) || (rest.length > 0 && head! in DIGITS)
}

export function cleanDictation(text: string): string {
  // Odd entries are the whitespace between words (kept as it was); even entries are the words.
  const parts = text.split(/(\s+)/)
  const out: string[] = []
  let i = 0
  while (i < parts.length) {
    const lead = word(parts[i]!)
    if (lead && lead.trail === '' && (lead.core === HASH || ID_WORDS.has(lead.core)) && parts[i + 1] === ' ') {
      let end = -1
      let digits = ''
      let trail = ''
      for (let j = i + 2; j < parts.length; j += 2) {
        const w = word(parts[j]!)
        if (!w || !(w.core in DIGITS)) break
        digits += DIGITS[w.core]
        end = j
        trail = w.trail
        if (trail !== '' || parts[j + 1] !== ' ') break
      }
      const hash = lead.core === HASH
      const count = end === -1 ? 0 : (end - (i + 2)) / 2 + 1
      // After the run only a plain single space then a word can be a number word (a punctuation mark ends the run).
      const next = trail === '' && parts[end + 1] === ' ' ? parts[end + 2] : undefined
      // A comma and then another digit word is a list ("one, two, three"), not one id.
      const listed = trail.startsWith(',') && parts[end + 1] === ' ' && (word(parts[end + 2] ?? '')?.core ?? '') in DIGITS
      if (count >= (hash ? 1 : MIN_RUN_AFTER_ID) && !listed && !(next !== undefined && continuesNumber(next))) {
        out.push(hash ? `#${digits}${trail}` : `${parts[i]} ${digits}${trail}`)
        i = end + 1
        continue
      }
    }
    out.push(parts[i]!)
    i++
  }
  return out.join('')
}
