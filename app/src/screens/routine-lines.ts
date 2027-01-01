// The Routines page's words, apart from its components so each rule has its own test: a routine row's schedule chip,
// status and what it does, the personal sign-in note, a run's line in Last runs (its summary, a question it waits on,
// a run only its maker reads, quiet runs folded together), how long a run took, and an approval card's "From" line.
import type { RoutineDef } from '../agent'
import type { ClockTime, Instant, RoutineHistoryRun } from '../agent/types'
import { daysBefore, fmtClock, fmtTime, fmtWeekday } from '../lib/format'
import { display } from '../state/display'
import { cap1, firstName, lastRunLine, morningReadTools, routineRunLines, whenOf } from '../state/derive'
import type { Ctx, RoutineRunLine } from '../state/derive'
import { RUN_OUTCOME } from './routine-run'

/** A routine as the page lists it: its id (the agent's) and whether it is switched on. */
export interface Item { r: RoutineDef; id: string; on: boolean; key: string }
export type Actions = Record<'run' | 'pause' | 'edit' | 'remove', (it: Item) => void>

/** Whether this person may switch or delete it: the server's `canManage` (its creator or an Admin); absent means yes. */
export const manages = (it: Item): boolean => it.r.canManage !== false

/** The routine's row on the list, which gets focus back when its sheet closes. */
export const rowOf = (id: string): HTMLElement | null => document.querySelector<HTMLElement>(`[data-routine-open="${CSS.escape(id)}"]`)

const DAILY = 0b1111111
const WEEKDAYS = 0b0011111
const DAY_NAMES = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays']

/** "X", "X and Y", "X, Y and Z": no comma before "and". */
export const listWords = (items: readonly string[]): string =>
  items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

/** A weekday mask (bit 0 Monday) as the chip says it: "daily", "weekdays", "Mondays and Thursdays". */
const daysWord = (mask: number) => (mask === DAILY ? 'daily' : mask === WEEKDAYS ? 'weekdays' : listWords(DAY_NAMES.filter((_, i) => (mask & (1 << i)) !== 0)))

/** The days a routine's first time runs on, from its `freq` and `day`, as `daysWord` says them. */
const firstDaysWord = (r: Pick<RoutineDef, 'freq' | 'day'>) =>
  r.freq === 'Daily' ? (r.day === 'Weekdays' ? 'weekdays' : 'daily') : r.freq === 'Weekdays' ? 'weekdays'
    : r.freq === 'Weekly' ? listWords(r.day.split(', ').map(d => `${d}s`)) : `on the ${r.day}`

/**
 * The schedule chip: the routine's schedule sentence ("Every day at 6:00 AM"), or, when its later times run on their own
 * days, each part with its days: "7:30 AM daily, and 11:30 AM, 2:00 PM, 6:00 PM weekdays".
 */
export function scheduleChip(r: Pick<RoutineDef, 'freq' | 'day' | 'time' | 'times' | 'moreDaysMask'>): string {
  const later = r.times?.slice(1) ?? []
  if (r.moreDaysMask === undefined || later.length === 0) return whenOf(r)
  const clocks = (ts: readonly ClockTime[]) => ts.map(t => fmtClock(t, display())).join(', ')
  return `${clocks([r.time])} ${firstDaysWord(r)}, and ${clocks(later)} ${daysWord(r.moreDaysMask)}`
}

/** A routine's status word: its own switch, unless the whole agent is paused. Never "Always on". */
export const statusWord = (on: boolean, paused: boolean): 'On' | 'Off' | 'Paused' => (!on ? 'Off' : paused ? 'Paused' : 'On')

/**
 * The tools a routine uses, for its row's logos and count: a built-in check's connected ones, else its last run's. The
 * check's sheet draws its folded "Reads" line from the same list, so the two can't show different tools. Slack is the one
 * tool a check can read with no problem kinds and no switch, so only its last run says whether it does.
 */
export const toolsOf = (ctx: Ctx, r: RoutineDef): { keys: string[]; names: string[]; logos: string[] } => {
  const keys: string[] = []
  const names: string[] = []
  const logos: string[] = []
  const last = r.last?.tools ?? []
  const isSlack = (key: string) => key === 'slack' || ctx.data.tools.details[key]?.connection?.logo === 'slack'
  for (const key of r.builtIn ? [...morningReadTools(ctx), ...last.filter(isSlack).slice(0, 1)] : last) {
    const d = ctx.data.tools.details[key]
    const name = key === 'slack' ? 'Slack' : d?.name
    if (name === undefined) continue
    const logo = key === 'slack' ? 'slack' : d === undefined ? null : d.connection === undefined ? key : d.connection.logo ?? null
    keys.push(key)
    names.push(name)
    if (logo !== null) logos.push(logo)
  }
  return { keys, names, logos }
}

/**
 * What a routine does: what its last finished run changed or that it drafts for approval; a built-in check never does.
 * A Slack post reads "Posts to Slack" rather than "Read only". A private run hides whether it wrote from a teammate
 * who may not read it, so it shows no label unless the routine drafts for approval.
 */
export const doesWord = (r: Pick<RoutineDef, 'drafts' | 'builtIn' | 'last'>): string =>
  r.builtIn ? 'Read only'
    : r.last?.privateTo && !r.drafts ? ''
      : r.last?.write === 'slack' ? 'Posts to Slack'
        : r.drafts ? 'Drafts for your approval'
          : r.last?.write === 'tools' ? 'Makes changes'
            : 'Read only'

const FORMER_MEMBER = 'A former member'
/** A person's short label: first name, keeping "a former member" whole instead of cutting it to "A". */
export const personLabel = (name: string): string => (name === FORMER_MEMBER ? 'a former member' : firstName(name))

/** "Uses Sam's own Gorgias sign-in", "Uses your own Gorgias and Slack sign-ins", or none for a routine that uses none. */
export function personalNote(r: Pick<RoutineDef, 'personal'>, me: string): string | null {
  if (!r.personal) return null
  const who = r.personal.by === me ? 'your' : `${personLabel(r.personal.by)}'s`
  const { tools } = r.personal
  return tools.length === 0 ? `Uses ${who} own sign-in` : `Uses ${who} own ${listWords(tools)} sign-in${tools.length > 1 ? 's' : ''}`
}

/**
 * The sheet's longer note on a routine that uses its maker's own sign-ins: who reads its runs. "It uses Sam's own Gorgias
 * sign-in, so only Sam can open its runs." For the maker: "... so only you can open its runs. Your team sees when it ran."
 * Both end by saying the files it saves are in Library: only the run is private.
 */
export function personalSheetLine(r: Pick<RoutineDef, 'personal'>, me: string): string | null {
  if (!r.personal) return null
  const mine = r.personal.by === me
  const first = personLabel(r.personal.by)
  const { tools } = r.personal
  const what = tools.length === 0 ? 'sign-in' : `${listWords(tools)} sign-in${tools.length > 1 ? 's' : ''}`
  const who = mine ? `It uses your own ${what}, so only you can open its runs. Your team sees when it ran.`
    : `It uses ${first}'s own ${what}, so only ${first} can open its runs.`
  return `${who} Files it saves go to Library, where your team can see them.`
}

/** Why a teammate can't switch or delete it: "Only Sam or an admin can change it.", or can't bring a deleted one back, its maker named in full: "Only Sam Mercer or an admin can restore it." */
export const onlyMakerLine = (by: string | undefined, verb: 'change' | 'restore' = 'change'): string =>
  `Only ${!by ? 'its maker' : verb === 'restore' && by !== FORMER_MEMBER ? by : personLabel(by)} or an admin can ${verb} it.`

/** How long a run took: "Took under a minute", "Took 3 min", "Took 1 hr 5 min". */
export function tookWords(ms: number): string {
  const min = Math.round(ms / 60_000)
  if (min < 1) return 'Took under a minute'
  if (min < 60) return `Took ${min} min`
  const h = Math.floor(min / 60), m = min % 60
  return `Took ${h} hr${m > 0 ? ` ${m} min` : ''}`
}

/** What a run's line shows beyond its words: why it waits, and whether only its maker reads it. */
export type RunLineKind = 'waiting' | 'private' | 'quiet' | 'plain'

/** One line of Last runs: a run, or quiet runs folded into one (`folded`, newest first). */
export interface RunRow extends RoutineRunLine { kind: RunLineKind; durationMs?: number; folded?: RunRow[] }

/** Who a run's open question waits on, in words: the viewer, any Admin, or a teammate by first name. */
export function waitingWords(q: NonNullable<RoutineHistoryRun['openQuestion']>): string {
  if (q.isSelf) return 'Waiting for your answer'
  if (q.admins) return 'Waiting on an admin to answer a question'
  return `Waiting on ${q.waitingOn ? personLabel(q.waitingOn) : 'a teammate'} to answer a question`
}

/**
 * A routine row's one-line last run from route 52: its open question first (who it waits on, never its words), else
 * its summary for a viewer who may read it, else "Private to <name>", else its result.
 */
export function lastRowWords(last: NonNullable<RoutineDef['last']>, now: number): string {
  const result = last.openQuestion ? waitingWords(last.openQuestion)
    : last.privateTo ? `Private to ${personLabel(last.privateTo)}`
      : last.summary ?? last.result
  return lastRunLine({ at: last.at, result }, now)
}

/** The row's last-run line: a newer run that never finished comes before the last one that did. None for a routine with neither. */
export const rowLastRun = (r: Pick<RoutineDef, 'last' | 'notRun'>, now: number): string | undefined =>
  r.notRun ? lastRunLine(r.notRun, now) : r.last ? lastRowWords(r.last, now) : undefined

/**
 * The routine's last-run line: a Run now from this session until the agent has a later run, else the agent's last run. The
 * server dates a run by its end, and one that never finished by its start (else its press), so what became of the
 * pressed run takes over from the press.
 */
export const lastOf = (runs: { routine: string; at: Instant; result?: string }[], r: Pick<RoutineDef, 'id' | 'last' | 'notRun'>, now: number) => {
  const own = runs.find(x => x.routine === r.id)
  if (own && ![r.last, r.notRun].some(x => x !== undefined && x.at.ms >= own.at.ms)) return lastRunLine(own, now)
  return rowLastRun(r, now)
}

/** The day part of a line's when ("Today", "Thu, Dec 11"), for a folded row's range. */
const dayOf = (at: Instant, now: number) => (daysBefore(at, now, display()) === 0 ? 'Today' : fmtWeekday(at, display()))

/**
 * Last runs as the panel lists them, newest first. A run waiting on an answer says who it waits on (never the question);
 * a run only its maker reads says so with how it ended; a run the viewer reads shows its summary ("Sent 1 notice to
 * #support"). Two or more quiet runs in a row fold into one line ("4 quiet runs. Nothing to report"); the server marks a
 * run quiet only for a viewer who reads it, so a private run never folds.
 */
export function runRows(runs: readonly RoutineHistoryRun[], now: number): RunRow[] {
  const lines = routineRunLines(runs, now)
  const rows = runs.map((x, i): RunRow & { at: Instant } => {
    const l = lines[i]!
    const base = { ...l, at: x.at, ...(x.durationMs !== undefined ? { durationMs: x.durationMs } : {}) }
    if (x.openQuestion) return { ...base, kind: 'waiting', text: waitingWords(x.openQuestion) }
    if (x.privateTo) return { ...base, kind: 'private', text: `${RUN_OUTCOME[x.outcome]}. Private to ${personLabel(x.privateTo)}` }
    if (x.quiet) return { ...base, kind: 'quiet', text: 'Nothing to report' }
    if (x.summary) return { ...base, kind: 'plain', text: x.manual ? `Run now. ${cap1(x.summary)}` : x.summary }
    return { ...base, kind: 'plain' }
  })
  const out: RunRow[] = []
  for (let i = 0; i < rows.length;) {
    let j = i
    while (j < rows.length && rows[j]!.kind === 'quiet') j++
    if (j - i >= 2) {
      const folded = rows.slice(i, j)
      const first = dayOf(folded[0]!.at, now), last = dayOf(folded[folded.length - 1]!.at, now)
      out.push({ key: `quiet|${folded[0]!.key}`, when: first === last ? first : `${first} to ${last}`, text: `${folded.length} quiet runs. Nothing to report`, outcome: 'done', kind: 'quiet', folded })
      i = j
    } else {
      out.push(rows[i]!)
      i++
    }
  }
  return out.map(({ at: _at, ...r }: RunRow & { at?: Instant }) => r)
}

/** A run report's meta line: "Today at 7:30 AM. Finished. Took 3 min". */
export const runMeta = (line: Pick<RunRow, 'when' | 'outcome' | 'durationMs'>): string =>
  [line.when, RUN_OUTCOME[line.outcome], ...(line.durationMs !== undefined && line.outcome !== 'running' ? [tookWords(line.durationMs)] : [])].join('. ')

/** A count with its noun: "1 approval", "2 approvals". */
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** The run report's chips: what it drafted, changed with nobody asked and saved. None for a run that did none of it. */
export const runChips = (approvals: number, changes: number, files: number): string[] =>
  [...(approvals > 0 ? [`Drafted ${count(approvals, 'approval')}`] : []), ...(changes > 0 ? [`Made ${count(changes, 'change')}`] : []), ...(files > 0 ? [`Saved ${count(files, 'file')}`] : [])]

/** An approval card's routine line: "From Restock planner, today 7:30 AM", "From Restock planner, Mon, Dec 14, 7:30 AM". */
export function fromRoutineWords(run: { routineName: string; runAt?: Instant }, now: number): string {
  if (!run.runAt) return `From ${run.routineName}`
  const d = display()
  const t = fmtTime(run.runAt, d)
  return `From ${run.routineName}, ${daysBefore(run.runAt, now, d) === 0 ? `today ${t}` : `${fmtWeekday(run.runAt, d)}, ${t}`}`
}
