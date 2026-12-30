// Dictation clean-up: spoken digits after an id word become digits. A pure function, kept conservative: it only ever
// replaces a run of digit words that comes right after an id word ("order", "number", "SKU", "invoice", "ticket", "id")
// with three or more of them, or right after "hash" with one or more. Every other word comes back exactly as it was.
//   "order four eight two one three"  ->  "order 48213"
//   "hash four eight two"             ->  "#482"
//   "hash 204"                        ->  "#204"                  (the model wrote the digits itself)
//   "one two three go"                ->  "one two three go"      (no id word: counting, not an id)
//   "ticket one two people"           ->  "ticket one two people" (two words: a quantity)
//   "order two oh nine three one"     ->  "order 20931"           (an "oh" between two digit words is a zero)
// A run that another number word follows ("order one two three twenty", "... hundred", "... oh", "double") might be part
// of a longer number said in words, so the whole run is left alone rather than half converted.
//
// Whisper also writes a spoken id as digit groups joined by hyphens ("order 104-42", "#844-75", "order 9-1-2-3-4"). Those
// are joined too, but only right after "order", "ticket", "invoice" (or "order number" and so on), after "hash" or as a
// "#" token, and never when the groups read as something else:
//   "Refund order 104-42, please."  ->  "Refund order 10442, please."
//   "order number 9-1-2-3-4"        ->  "order number 91234"
//   "order 2026-12-05"              ->  unchanged (a date)     "number 555-1234"  ->  unchanged (a phone number)
//   "invoice 2025-26"               ->  unchanged (a fiscal year)   "order 2026-12"  ->  unchanged (a year and month)
//   "order 50-100 mugs"             ->  unchanged (a quantity range: after a bare "order" two groups that go up are a range;
//                                       "#50-100", "hash 50-100" and "order number 50-100" are still ids)
//   "SKU 12-345"                    ->  unchanged (SKUs are hyphenated on purpose, so "sku" is not an id word here)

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

/** The digit said at `i` of a run, or null when the run ends there. "Oh" is a zero only inside a run: a digit word before it (`inside`) and one after it. */
function spokenDigit(parts: readonly string[], i: number, inside: boolean): { digit: string; trail: string } | null {
  const w = word(parts[i] ?? '')
  if (!w) return null
  if (w.core in DIGITS) return { digit: DIGITS[w.core]!, trail: w.trail }
  if (!inside || w.core !== 'oh' || w.trail !== '' || parts[i + 1] !== ' ') return null
  return spokenDigit(parts, i + 2, true) && { digit: '0', trail: '' }
}

/** Words after which hyphenated digit groups are one id. Not "sku" (hyphenated by design) and not a bare "number" (phone numbers). */
const GROUP_ID_WORDS = new Set(['order', 'ticket', 'invoice'])
const MIN_GROUP_DIGITS = 4
/** "104-42", "9-1-2-3-4", with an optional "#" in front and sentence punctuation after. Every group is 1 to 6 digits. */
const GROUPED = /^(#?)(\d{1,6}(?:-\d{1,6})+)([.,;:!?]*)$/

/** Groups that read as a date (2026-12-05, 12-05-2026, 05-12-26) or a phone number (555-1234, 555-123-4567, 1-555-123-4567), so they are not an id. */
function looksLikeDateOrPhone(groups: readonly string[]): boolean {
  const lens = groups.map(g => g.length).join(',')
  if (lens === '3,4' || lens === '3,3,4' || lens === '1,3,3,4') return true
  if (lens === '4,2') {
    // A year then a month (2026-12), or a fiscal year (2025-26).
    const [year, second] = groups.map(Number) as [number, number]
    return year >= 1900 && year <= 2099 && ((second >= 1 && second <= 12) || second === (year + 1) % 100)
  }
  if (groups.length !== 3) return false
  const [a, b, c] = groups.map(Number) as [number, number, number]
  const shape = /^(?:4,[12],[12]|[12],[12],(?:2|4))$/.test(lens)
  // A month and a day are both in 1..31 and one of them is a month; a year (4 digits, or 2 at the end) is left over.
  const monthDay = (x: number, y: number) => x >= 1 && y >= 1 && x <= 31 && y <= 31 && (x <= 12 || y <= 12)
  return shape && (groups[0]!.length === 4 ? monthDay(b, c) : monthDay(a, b))
}

/** The hyphenated token at `i` as plain digits (with the "#" or the spoken "hash" before it), or null when it must stay as written. */
function joinedGroups(parts: string[], i: number): { value: string; from: number } | null {
  const m = GROUPED.exec(parts[i]!)
  if (!m) return null
  const groups = m[2]!.split('-')
  if (groups.join('').length < MIN_GROUP_DIGITS || looksLikeDateOrPhone(groups)) return null
  // After the groups only a plain single space then a word can be a number word (a punctuation mark ends them).
  const next = m[3] === '' && parts[i + 1] === ' ' ? parts[i + 2] : undefined
  if (next !== undefined && continuesNumber(next)) return null
  const digits = groups.join('')
  if (m[1] === '#') return { value: `#${digits}${m[3]}`, from: i }
  const prev = parts[i - 1] === ' ' ? word(parts[i - 2] ?? '') : null
  if (!prev || prev.trail !== '') return null
  if (prev.core === HASH) return { value: `#${digits}${m[3]}`, from: i - 2 }
  const orderNumber = prev.core === 'number' && parts[i - 3] === ' ' && GROUP_ID_WORDS.has(word(parts[i - 4] ?? '')?.core ?? '')
  // After a bare id word ("order" can be a verb) two groups that go up with no leading zero are a quantity range ("order 50-100 mugs").
  if (GROUP_ID_WORDS.has(prev.core) && groups.length === 2 && groups[1]![0] !== '0' && Number(groups[1]) > Number(groups[0])) return null
  return GROUP_ID_WORDS.has(prev.core) || orderNumber ? { value: `${parts[i - 2]} ${digits}${m[3]}`, from: i - 2 } : null
}

/** Digits the model wrote itself, with sentence punctuation after. */
const WRITTEN = /^\d+[.,;:!?]*$/

/** Whether the word can be part of a number, a code or an id, which people also pause inside: "LAMP-seven", "order", "MWB", "four". */
function partOfCode(word: string): boolean {
  const core = word.replace(/^[^A-Za-z\d]+|[^A-Za-z\d]+$/g, '')
  if (core === 'I') return false
  const small = core.toLowerCase()
  if (small === HASH || ID_WORDS.has(small)) return true
  return core.split('-').some(part => !/^\D*[a-z]\D*$/.test(part) || part.toLowerCase() in DIGITS || continuesNumber(part))
}

/**
 * Where a recording can be cut, by hearing the pause twice. `said` is what the model wrote when it heard up to a pause, and
 * `text` what it wrote when it heard on. The first answer ends a sentence at nearly every pause, so only the second one
 * counts: the same words, with the punctuation they have in context. Null when the words changed, or when an id, a code or
 * a number may run across the pause.
 */
export function splitAfter(text: string, said: string): { head: string; tail: string; sentence: boolean } | null {
  const now = text.split(/\s+/)
  const before = said.split(/\s+/)
  const same = (a: string, b: string) => a.toLowerCase().replace(/[^a-z\d]/g, '') === b.toLowerCase().replace(/[^a-z\d]/g, '')
  if (said === '' || now.length <= before.length || !before.every((w, i) => same(w, now[i]!))) return null
  const last = now[before.length - 1]!
  if (partOfCode(last) || partOfCode(now[before.length]!)) return null
  return { head: now.slice(0, before.length).join(' '), tail: now.slice(before.length).join(' '), sentence: /[^.][.?!]$/.test(last) }
}

/** The pieces of one recording as one text. The model ends a sentence at the end of every piece: a next one that starts small says it went on. */
export function joinPieces(texts: readonly string[]): string {
  return texts.filter(t => t !== '').reduce((all, t) => (all === '' ? t : `${/^[a-z]+(?![A-Za-z])/.test(t) ? all.replace(/\.+$/, '') : all} ${t}`), '')
}

export function cleanDictation(text: string): string {
  // Odd entries are the whitespace between words (kept as it was); even entries are the words.
  const parts = text.split(/(\s+)/)
  // Hyphenated digit groups first. Joining only ever blanks the entries it replaces, so the word/space alternation stays.
  for (let i = 0; i < parts.length; i += 2) {
    const joined = joinedGroups(parts, i)
    if (!joined) continue
    for (let k = joined.from; k < i; k++) parts[k] = ''
    parts[i] = joined.value
  }
  const out: string[] = []
  let i = 0
  while (i < parts.length) {
    const lead = word(parts[i]!)
    // "Hash 12 fifty" may be a longer number: left alone, as with spoken digits.
    if (lead?.core === HASH && lead.trail === '' && parts[i + 1] === ' ' && WRITTEN.test(parts[i + 2] ?? '') && !(/\d$/.test(parts[i + 2]!) && parts[i + 3] === ' ' && continuesNumber(parts[i + 4] ?? ''))) {
      out.push(`#${parts[i + 2]}`)
      i += 3
      continue
    }
    if (lead && lead.trail === '' && (lead.core === HASH || ID_WORDS.has(lead.core)) && parts[i + 1] === ' ') {
      let end = -1
      let digits = ''
      let trail = ''
      for (let j = i + 2; j < parts.length; j += 2) {
        const w = spokenDigit(parts, j, digits !== '')
        if (!w) break
        digits += w.digit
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
