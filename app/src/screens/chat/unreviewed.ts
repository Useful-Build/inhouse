// The card for a write on a tool nobody has reviewed (Stage 1 M4-U2b; mockup set 2, screen 4A: a quiet summary with every detail).
// The server's card (server/outbox/operations/mcp-tool-call.ts) says the tool in its title and lists every argument as one line,
// `name: value`, the value as JSON, nothing cut. This reads those lines back as rows: the name as the tool wrote it (plain words when
// it is one name), the value as it was sent. A line it can't read whole is never dropped: one unreadable line puts every line back
// as the server wrote it. Pure, so the card, the demo's sample card and the tests read the same words.
// S-39: a long value is folded behind "Show all" (`folds`), its whole text still on the card, and a card whose values hold
// one of the two joiners (U+200C, U+200D: Persian, Arabic, Hindi and emoji need them) says so in a note (`hasJoiners`).
// The joiners are shown as they are, never escaped or stripped, so the card holds exactly what is sent.
import type { ActionCard } from '../../agent/types'
import { ALLOWED_INVISIBLE_ALL, JOINER } from '../../../shared/mcp-args-guard'
import { CARD_ROWS } from './ask-look'

/** The one sentence the card says about the tool. Ours: nothing from the tool's own text reaches a card (N44). */
export const UNREVIEWED_TEXT = "Inhouse hasn't reviewed this custom tool yet, so an admin approves each use."
/**
 * Stage 2 S-40: the sentence on a card its own asker answers: an admin's own write, or a member's write to the one tool an
 * admin marked "members can approve". Still an approval for each use, every time.
 */
export const UNREVIEWED_OWN_TEXT = "Inhouse hasn't reviewed this custom tool yet, so each use needs its own approval."

/** The card's sentence: an admins card says an admin approves; a card its asker answers says each use needs its OK. Never on a tool Inhouse reviewed (`reviewed`). */
export const unreviewedText = (card: Pick<ActionCard, 'approverKind'>): string => (card.approverKind === 'admins' ? UNREVIEWED_TEXT : UNREVIEWED_OWN_TEXT)

/** A single card for a write on a tool connected by address: the server marks it `unreviewed` (a batch never is, N46), a tool Inhouse reviewed too (`reviewed`). */
export const isUnreviewed = (card: Pick<ActionCard, 'guardrail' | 'batch'>): boolean => card.guardrail === 'unreviewed' && !card.batch

/**
 * A tool nobody has reviewed and no review says spends, a call that only may spend included: its inputs are all the card
 * says about the call, so they come in the order a person needs them and each is named whole.
 */
export const isUnknown = (card: Pick<ActionCard, 'guardrail' | 'batch' | 'movesMoney' | 'spend'>): boolean =>
  isUnreviewed(card) && !card.movesMoney && (card.spend === undefined || card.spend.maybe === true)

/**
 * The most inputs an `isUnknown` card shows before "Show N more", unless what a person needs first takes more. Nothing else
 * on it says what the call does, so a message to a customer must not wait behind a button at the usual `CARD_ROWS`.
 */
export const UNKNOWN_ROWS = 8

/** A card's inputs as it shows them: for `isUnknown`, what a person needs first (`neededFirst`), and `cap` rows keep it in view. */
export function inputsOf<C extends Pick<ActionCard, 'guardrail' | 'batch' | 'lines' | 'movesMoney' | 'spend'>>(card: C): { card: C; unknown: boolean; cap: number } {
  if (!isUnknown(card)) return { card, unknown: false, cap: CARD_ROWS }
  const { lines, needed } = neededFirst(card.lines)
  return { card: { ...card, lines }, unknown: true, cap: Math.min(ARGS_SHOWN, Math.max(UNKNOWN_ROWS, needed)) }
}

/**
 * One argument: its label and its value as a person reads them. `rawLabel` and `rawValue`: shown as the server wrote them (a path,
 * an empty string, `{}`), so the card sets them in the mono face.
 */
export interface ArgRow { label: string; value: string; rawLabel: boolean; rawValue: boolean }

const PLAIN_STEP = /^[A-Za-z_][A-Za-z0-9_-]*/

/**
 * The path at the start of a line (`name`, `a.b`, `a[0]`, `["a b"]`) and the index just after it, or null when the line doesn't
 * start with one. A quoted step is a JSON string, so a key holding `: ` or `]` can't end the path early.
 */
function readPath(line: string): { path: string; end: number } | null {
  let i = 0
  let first = true
  for (;;) {
    const c = line[i]
    if (c === '[') {
      let j = i + 1
      if (line[j] === '"') {
        j++
        while (j < line.length && line[j] !== '"') j += line[j] === '\\' ? 2 : 1
        if (line[j] !== '"') return null
        j++
      } else {
        const digits = /^\d+/.exec(line.slice(j))
        if (!digits) return null
        j += digits[0].length
      }
      if (line[j] !== ']') return null
      i = j + 1
    } else if (c === '.' && !first) {
      const name = PLAIN_STEP.exec(line.slice(i + 1))
      if (!name) return null
      i += 1 + name[0].length
    } else if (first) {
      const name = PLAIN_STEP.exec(line)
      if (!name) return null
      i = name[0].length
    } else break
    first = false
  }
  return i > 0 ? { path: line.slice(0, i), end: i } : null
}

/** A line whose name says it only points at something (an id, an order id, a params.ref, the first of a list of ids): no words a person can judge. */
const POINTER_LINE = /^(?:[^:]*[.\]])?(?:ids?|refs?|uuid|key|[A-Za-z0-9_-]*(?:_(?:ids?|refs?|uuid)|[a-z0-9](?:Ids?|Refs?|Uuid)))(?:\[\d+\])*: /
/** Whether all a connected tool's card shows is ids (its yes and no values aside), so it can't say it shows what goes out. */
export function onlyPointers(lines: readonly string[]): boolean {
  const said = lines.filter(l => !/: (?:true|false|null)$/.test(l))
  return said.length > 0 && said.every(l => POINTER_LINE.test(l))
}

/** S-39: what the card says when a value holds a joiner. Ours, like every word on the card. */
export const JOINER_NOTE = 'Some of this text has joiner characters, as Persian, Arabic, Hindi and emoji use. They go out exactly as shown.'

/** S-39: true when a line of the card holds one of the two joiners (the server refuses them in names, so it is in a value). */
export const hasJoiners = (lines: readonly string[]): boolean => lines.some(l => JOINER.test(l))

/**
 * S-39: when a value is folded behind "Show all": past 600 characters or 8 lines. The folded value keeps its whole text on the
 * card (only its height is clamped, to `FOLD.shownLines`), so nothing is cut and "Show all" shows the rest in place.
 */
export const FOLD = { chars: 600, lines: 8, shownLines: 6 } as const

/**
 * A call may carry up to 5,000 values, so a card with more than this many argument rows shows the first ones and
 * "Show all <n> details" under them, which shows the rest in place. Every row is the server's, in order; none is cut.
 */
export const ARGS_SHOWN = 40
/** The button under a long list of arguments: its count is every row on the card. */
export const allArgsLabel = (count: string, open: boolean): string => (open ? 'Show fewer details' : `Show all ${count} details`)
export const folds = (value: string): boolean => value.length > FOLD.chars || value.split('\n').length > FOLD.lines

/** What a request is made of, by the last word of an input's name: its method, then its address. */
const METHOD_NAMES = new Set(['method', 'verb'])
const PATH_NAMES = new Set(['path', 'url', 'uri', 'endpoint', 'route'])
const MONEY_NAMES = new Set(['amount', 'total', 'subtotal', 'price', 'cost', 'budget', 'bid', 'refund', 'payment', 'payout', 'fee', 'charge', 'credit', 'deposit', 'sum', 'due', 'balance', 'value', 'cent', 'paid', 'discount', 'tip', 'tax', 'salary'])
/** A short value with a currency by it ("500 EUR", "US$5"). */
const CURRENCY = /[$€£¥₹₩]\s?\d|\d\s?[$€£¥₹₩]|\b(?:USD|EUR|GBP|JPY|CHF|CAD|AUD|INR|SEK|NOK|DKK|NZD|SGD|HKD)\b\s?\d|\d\s?(?:USD|EUR|GBP|JPY|CHF|CAD|AUD|INR|SEK|NOK|DKK|NZD|SGD|HKD)\b/

const wordsOf = (text: string): string[] => text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).filter(Boolean).map(w => w.replace(/s$/, ''))

/**
 * How early a line is read: the call's own method (0), its address (1), its sums (2), sums inside lists (3), methods and
 * addresses inside lists (4), then the rest (5). A list can be long, so nothing in one goes ahead of the call's own. The
 * listed methods and addresses share a place, so each request's two stay side by side as the tool sent them.
 */
function rank(line: string): 0 | 1 | 2 | 3 | 4 | 5 {
  const p = readPath(line)
  if (!p) return 5
  const name = wordsOf(p.path), value = line.slice(p.end + 2)
  const listed = /\[\d/.test(p.path), own = name.at(-1) ?? ''
  if (METHOD_NAMES.has(own)) return listed ? 4 : 0
  if (PATH_NAMES.has(own)) return listed ? 4 : 1
  const money = /\d/.test(value) && (name.some(w => MONEY_NAMES.has(w))
    || (value.length <= 40 && CURRENCY.test(value))
    // A body sent as JSON text names its sums inside it.
    || (/^"[{[]/.test(value) && wordsOf(value).some(w => MONEY_NAMES.has(w))))
  return money ? (listed ? 3 : 2) : 5
}

/** Whether an input's line is a sum of the call's own, or one inside a list. Null for anything else. */
export const sumOf = (line: string): 'own' | 'listed' | null => { const at = rank(line); return at === 2 ? 'own' : at === 3 ? 'listed' : null }

/**
 * The inputs of a tool nobody has reviewed in the order a person needs them (`rank`, then the tool's own order), and how
 * many of the first ones a card keeps in view however few rows it shows. It only orders: every line is here.
 */
export function neededFirst(lines: readonly string[]): { lines: string[]; needed: number } {
  const ranked = lines.map(line => ({ line, at: rank(line) })).sort((a, b) => a.at - b.at)
  return { lines: ranked.map(r => r.line), needed: ranked.filter(r => r.at < 5).length }
}

/**
 * Text from the tool's side, safe to read in an approval: a control character, a zero-width one or one that turns text around (a
 * right-to-left override) is shown as its \uXXXX escape, so a value can't hide or reorder what it says. Line breaks, CRLF pairs and tabs stay,
 * and so do the two joiners (S-39): they join letters, can't reorder anything, and the card notes them (`hasJoiners`).
 */
export function visible(s: string): string {
  return s.replace(/[\p{Cc}\u061C\u200B\u200E\u200F\u2028\u2029\u202A-\u202E\u2060-\u2069\uFEFF]/gu, (c, i: number, all: string) =>
    c === '\n' || c === '\t' || (c === '\r' && all[i + 1] === '\n') ? c : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/** A name with underscores or capitals as words: ticket_id reads "Ticket id", notifyCustomer reads "Notify customer". */
export function humanize(name: string): string {
  const words = name.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').trim().toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** A string the card would otherwise show like another kind of value: Yes, No, None, [], {}, nothing, or digits (a number). */
const LOOKALIKE = /^(?:Yes|No|None|\[\]|\{\}|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)?$/

/**
 * A value as a person reads it: a string as it is (its line breaks kept), a number as its digits, true and false as Yes and No. A string
 * that looks like one of those (the text "Yes", "4821", "[]") is shown quoted in the mono face, so on an exact approval the text and
 * the true, the number or the empty list never read alike. The look is judged without the joiners and emoji style selectors (S-39:
 * invisible, and allowed in values), so "Yes" with a joiner after it is quoted too.
 */
function show(v: unknown): { value: string; rawValue: boolean } | null {
  if (typeof v === 'string') return LOOKALIKE.test(v.replace(ALLOWED_INVISIBLE_ALL, '')) ? { value: JSON.stringify(v), rawValue: true } : { value: visible(v), rawValue: false }
  if (typeof v === 'number') return { value: String(v), rawValue: false }
  if (v === true) return { value: 'Yes', rawValue: false }
  if (v === false) return { value: 'No', rawValue: false }
  if (v === null) return { value: 'None', rawValue: false }
  if (Array.isArray(v) && v.length === 0) return { value: '[]', rawValue: true }
  if (typeof v === 'object' && Object.keys(v).length === 0) return { value: '{}', rawValue: true }
  return null
}

/**
 * The card's lines as rows, or null when any line isn't one the server writes (then the card shows its lines as they came, so
 * no argument is ever hidden). A top-level name that is one plain word set gets a label made of words; a nested path or a name
 * that would read like another row's stays exactly as written.
 */
export function argRows(lines: readonly string[]): ArgRow[] | null {
  const raw: { path: string; value: string; rawValue: boolean }[] = []
  for (const line of lines) {
    const p = readPath(line)
    if (!p || line.slice(p.end, p.end + 2) !== ': ') return null
    let parsed: unknown
    try { parsed = JSON.parse(line.slice(p.end + 2)) } catch { return null }
    const v = show(parsed)
    if (!v) return null
    raw.push({ path: p.path, ...v })
  }
  if (raw.length === 0) return null
  const words = raw.map(r => (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(r.path) ? humanize(r.path) || null : null))
  const clash = new Set(words.filter((w, i) => w !== null && words.indexOf(w) !== i))
  return raw.map((r, i) => {
    const w = words[i]
    return w !== null && w !== undefined && !clash.has(w)
      ? { label: w, value: r.value, rawLabel: false, rawValue: r.rawValue }
      : { label: visible(r.path), value: r.value, rawLabel: true, rawValue: r.rawValue }
  })
}

/**
 * A row's label for the card itself: a nested path (`body.data[3].attributes.sku`) reads as its last plain name and the
 * position of the item it sits in ("Sku 4"), so no field path is on the card. The full path stays on the row in the full
 * view (`label`). Two rows that would read alike keep their full path, so no two rows on a card look the same.
 */
export function shortLabels(rows: readonly ArgRow[]): string[] {
  const short = rows.map(r => {
    if (!r.rawLabel) return r.label
    const steps = [...r.label.matchAll(/(?:^|\.)([A-Za-z_][A-Za-z0-9_-]*)|\[(\d+)\]/g)]
    const names = steps.filter(s => s[1] !== undefined)
    const last = names.at(-1)
    if (!last || r.label.startsWith('[')) return r.label
    const item = steps.filter(s => s[2] !== undefined).at(0)
    return `${humanize(last[1]!)}${item ? ` ${Number(item[2]) + 1}` : ''}`
  })
  // "Sku 1" stands for items of one list only: rows that share a short name but differ once item numbers are removed
  // (`from.email` and `to[0].email`) are different fields, so they keep their full paths.
  const stripped = (r: ArgRow) => r.label.replace(/\[\d+\]/g, '[]')
  const name = (s: string) => s.replace(/ \d+$/, '')
  // One pass each way: a call may carry thousands of rows.
  const shapes = new Map<string, Set<string>>()
  const uses = new Map<string, number>()
  short.forEach((s, i) => {
    const same = shapes.get(name(s)) ?? new Set<string>()
    shapes.set(name(s), same.add(stripped(rows[i]!)))
    uses.set(s, (uses.get(s) ?? 0) + 1)
  })
  return short.map((s, i) => (shapes.get(name(s))!.size === 1 && uses.get(s) === 1 ? s : rows[i]!.label))
}
