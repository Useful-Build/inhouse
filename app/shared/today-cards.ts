// What a Today card shows beside the check's own words, derived in code, never model text: its band (now, today or this
// week), its clock note ("Waiting 5 days") and its facts row; and a scene with nothing to show. Plain values only (no
// schema), so the demo and the HTTP client can use them without loading zod.
import type { Band, ProblemFact } from './contract/problem.ts'
import type { Reorder } from './contract/reorder.ts'
import type { DueStyle } from './contract/today-kinds.ts'
import type { TodayScene, TodaySkippedTool } from './contract/today.ts'

/**
 * Why a check's model call ended it, by the code its run keeps: the model service refused it or didn't answer, or one of
 * our own limits did (shared/protocol/timing.ts `OWN_LIMITS`). The run report, Today's card and its line say it.
 */
export const MODEL_STOP_TEXT = {
  model_unavailable: "The model service wasn't available.",
  input_too_long: 'The check read more than the model can take in one run.',
  budget_wait: 'The check waited too long for its budget.',
} as const
/** How a failed check's card ends, after why it stopped and when it tries again, if either is known. */
export const NOTHING_SAVED = 'Nothing from that run was saved.'
export type ModelStop = keyof typeof MODEL_STOP_TEXT
export const isModelStop = (code: string | null): code is ModelStop => code !== null && Object.hasOwn(MODEL_STOP_TEXT, code)

/** The check's red: what makes a card urgent (shared/contract/today.ts `SEVERITIES`). */
const RED = '#b23c22'
const DAY_MS = 86_400_000

/** A card's band: red is now; amber Stock can wait for the week, but not an order whose day has come; any other amber is today. */
export function bandOf(card: { sev: string; area: string; reorder?: Reorder | undefined }): Band {
  if (card.sev === RED) return 'now'
  if (card.reorder && card.reorder.lines[0]!.orderBy !== null) return 'today'
  return card.area === 'Stock' ? 'week' : 'today'
}

/**
 * The clock note from when the problem started, in whole days elapsed (so it reads the same in every time zone):
 * "Waiting 5 days" for what is waiting on someone, "Started 2 days ago" for what began on its own. Null with no start,
 * or a start after now (a clock the card can't trust).
 */
export function dueOf(style: DueStyle, sinceMs: number | null, nowMs: number): string | null {
  if (sinceMs === null || sinceMs > nowMs) return null
  const days = Math.floor((nowMs - sinceMs) / DAY_MS)
  if (style === 'waiting') return days === 0 ? 'Waiting under a day' : `Waiting ${days} ${days === 1 ? 'day' : 'days'}`
  return days === 0 ? 'Started under a day ago' : `Started ${days} ${days === 1 ? 'day' : 'days'} ago`
}

/** Today's scenes with nothing to show: before the first read, and in the demo's scenarios that set none. */
export const NO_TODAY_SCENE: TodayScene = { handled: [], previous: [], progress: null, receipt: null, skippedTool: null, picks: null }
/** The check's times and the later finds before the first read, and in the demo's scenarios that set none. */
export const NO_TODAY_CHECK = { lastAt: null, nextAt: null, newAt: {}, escalatedIds: [] }

/** No fix started, finished or offered: before the first read, from an older server, and in the demo until one starts. */
export const NO_TODAY_FIXES = { open: {}, closed: [], can: {} }

/** The card's facts row when the check gave none: its first 3 `found` rows (the check lists the most important first). */
export function factsOf(found: readonly (readonly [string, string])[]): ProblemFact[] | undefined {
  const facts = found.slice(0, 3).map(([label, value]) => ({ label, value, note: '' }))
  return facts.length > 0 ? facts : undefined
}

/**
 * Whether the card's found rows are pieces of one prose sentence that cite its sources (the demo's older cards):
 * each piece ends on a source number, so they read back as that sentence, never as label and value rows.
 */
export function citedFound(found: readonly (readonly [string, string])[], sources: readonly { n: string }[]): boolean {
  return found.some(([, v]) => v !== '' && sources.some(s => s.n === v))
}

/** What the card's back shows of its `found`: one prose sentence, or the non-empty label and value rows. */
export function foundView(found: readonly (readonly [string, string])[], sources: readonly { n: string }[]): { rows: [string, string][] } | { text: string } {
  return citedFound(found, sources)
    ? { text: found.map(([text]) => text).join('').trim() }
    : { rows: found.filter(([, value]) => value !== '').map(([label, value]) => [label, value]) }
}

/**
 * A source's reference after its name: never a legacy citation row index ("1", "2"), while a real record id reads
 * whole even when it is all digits. A legacy index is one the prose cites or the source's own 1-based position.
 */
export function sourceRef(source: { n: string; text?: string }, index: number, label: string, cited: boolean): string | null {
  if (source.n === '' || label.includes(source.n) || source.text?.includes(source.n)) return null
  if (/^\d+$/.test(source.n) && (cited || Number(source.n) === index + 1)) return null
  return source.n
}

/** Why a check couldn't read a tool, as route 57 says it (shared/contract/today.ts `TodaySkippedToolSchema`), for code that takes no zod. */
export const SKIP = { notRead: 'not_read', lostLogin: 'login_expired', paused: 'paused', unavailable: 'unavailable' } as const satisfies Record<string, TodaySkippedTool['reason']>
