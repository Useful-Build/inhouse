// The card for a write on a tool nobody has reviewed (Stage 1 M4-U2b; mockup set 2, screen 4A: a quiet summary with every detail).
// The server's card (server/outbox/operations/mcp-tool-call.ts) says the tool in its title and lists every argument as one line,
// `name: value`, the value as JSON, nothing cut. This reads those lines back as rows: the name as the tool wrote it (plain words when
// it is one name), the value as it was sent. A line it can't read whole is never dropped: one unreadable line puts every line back
// as the server wrote it. Pure, so the card, the demo's sample card and the tests read the same words.
import type { ActionCard } from '../../agent/types'

/** The one sentence the card says about the tool. Ours: nothing from the tool's own text reaches a card (N44). */
export const UNREVIEWED_TEXT = "Your Inhouse team hasn't reviewed this tool yet, so an admin approves each use."

/** A single card for a write on a tool connected by address: the server marks it `unreviewed` (a batch never is, N46). */
export const isUnreviewed = (card: Pick<ActionCard, 'guardrail' | 'batch'>): boolean => card.guardrail === 'unreviewed' && !card.batch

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

/**
 * Text from the tool's side, safe to read in an approval: a control character, a zero-width one or one that turns text around (a
 * right-to-left override) is shown as its \uXXXX escape, so a value can't hide or reorder what it says. Line breaks and tabs stay.
 */
export function visible(s: string): string {
  return s.replace(/[\p{Cc}\u061C\u200B\u200C\u200E\u200F\u2028\u2029\u202A-\u202E\u2060-\u2069\uFEFF]/gu, c => (c === '\n' || c === '\t' ? c : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`))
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
 * the true, the number or the empty list never read alike.
 */
function show(v: unknown): { value: string; rawValue: boolean } | null {
  if (typeof v === 'string') return LOOKALIKE.test(v) ? { value: JSON.stringify(v), rawValue: true } : { value: visible(v), rawValue: false }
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
