// Activity read-side (p4-w4 revision 3.2): a stored line is a template id, fields and member ids. Here each becomes the
// `ActivityLine` the screen shows, with names from the members table read in the same request. A member who is
// pseudonymised (no name) or gone shows as "A former member"; a removed member who isn't deleted keeps their name. The
// served `actorId` stays the id (C2).
import type { ActivityLine } from '../../shared/contract/activity.ts'
import type { Instant } from '../../shared/contract/common.ts'
import { KIND_REASONS } from '../../shared/contract/today-reasons.ts'
import type { ProblemKey } from '../../shared/contract/today-kinds.ts'
import { ACTIVITY_TEMPLATES, isActivityTemplate, ROUTINE_SWITCHED } from './templates.ts'
import type { ActivityTemplate } from './templates.ts'

export const FORMER = 'A former member'

/**
 * Refusals the client has no words for (the submit failed, or answered with a bare code). Its fallback says the run went
 * wrong partway, and one refused never started, so these keep the template's own `why`.
 */
const UNWORDED_REFUSALS: ReadonlySet<string> = new Set(['internal', 'forbidden', 'invalid', 'conflict'])

/** One `activity_lines` row. */
export interface LineRow {
  n: number
  id: string
  at_ms: number
  kind: 'read' | 'change' | 'needs' | 'problem'
  template: string
  fields_json: string
  actor_id: string | null
  subject_id: string | null
  trace: string | null
  source_key?: string
  /** The current name of the routine the line's key names; null or absent when the key names none. */
  routine_name?: string | null
  /** Why a `routine_refused` line's run couldn't start, as its slot stored it. */
  refused_reason?: string | null
}

export const instantOf = (ms: number): Instant => ({ iso: new Date(ms).toISOString(), ms })

/** The template's `{slot}` filled in one pass (a value is never read again as a slot, so a name holding `{items}` stays text). */
export function fill(text: string, slots: Readonly<Record<string, string>>): string {
  return text.replace(/\{([a-z]+)(?::([a-z]+))?\}/g, (token, key: string, noun?: string) => {
    if (!Object.hasOwn(slots, key)) throw new Error(`slot ${token} has no value`)
    // `{key:noun}` is the count with its noun, singular for exactly 1: "0 things", "1 thing", "2 things".
    return noun === undefined ? slots[key] : `${slots[key]} ${slots[key] === '1' ? noun : `${noun}s`}`
  })
}

/** A member's name for a slot: the current one with braces removed, or "A former member" when they have none. */
export const nameOf = (id: string, names: ReadonlyMap<string, string>): string => (names.get(id) ?? FORMER).replace(/[{}]/g, '')

/** A Today card's kind in fixed words: "the late orders card"; null for a key that names no kind of today's table. */
const cardKind = (key: string | undefined): string | null => {
  if (key === undefined || !Object.hasOwn(KIND_REASONS, key)) return null
  const words = KIND_REASONS[key as ProblemKey].in
  return words.startsWith('the ') ? `${words} card` : `the ${words} card`
}

/**
 * `names` holds the current name of each member who has one; a missing id is a former member. `items` holds the
 * card key (kind) of each Today card a line names by id; a missing one reads "an item".
 */
export function renderLine(row: LineRow, names: ReadonlyMap<string, string>, items: ReadonlyMap<string, string> = new Map()): ActivityLine {
  if (!isActivityTemplate(row.template)) throw new Error(`unknown activity template ${row.template}`)
  const t = ACTIVITY_TEMPLATES[row.template] as ActivityTemplate
  const fields = JSON.parse(row.fields_json) as Record<string, string | number>
  const slots: Record<string, string> = {}
  // A slot exists only for an id the row has: a template that names {actor} on a row without one fails loud in `fill`,
  // never reads "A former member". The name has no braces, so it can't carry a `{slot}` into any text.
  if (row.actor_id !== null) slots.actor = nameOf(row.actor_id, names)
  if (row.subject_id !== null) slots.subject = nameOf(row.subject_id, names)
  for (const [k, v] of Object.entries(fields)) {
    if (t.fields[k] === 'item') slots[k] = (typeof v === 'string' ? cardKind(items.get(v)) : null) ?? 'an item'
    else slots[k] = String(v)
  }
  const at = instantOf(row.at_ms)
  const switched = row.template === 'routine_changed' ? /\|(paused|resumed)$/.exec(row.source_key ?? '')?.[1] as keyof typeof ROUTINE_SWITCHED | undefined : undefined
  const words = switched === undefined ? t : ROUTINE_SWITCHED[switched]
  const name = row.routine_name?.replace(/[{}]/g, '')
  slots.routine = name ?? (words.text.startsWith('{routine}') ? 'A routine' : 'a routine')
  // The reason is a code, put in the sentence a failed run's line uses, so the client words both from one list.
  const why = row.refused_reason && !UNWORDED_REFUSALS.has(row.refused_reason) ? `It stopped with ${row.refused_reason}` : fill(words.why, slots)
  const who = fill(t.who, slots)
  // `by` goes through fmtProse, which reads `{key:time}` tokens: a name has no braces (nameOf).
  const by = { text: `${who}, at {at:time}`, times: { at } }
  return {
    at, kind: row.kind,
    text: fill(words.text, slots), who, ...(row.actor_id === null ? {} : { actorId: row.actor_id }),
    why, result: fill(words.result, slots), by, ...(row.trace === null ? {} : { trace: row.trace }),
  }
}
