// Which run Today shows, and which status cards it adds (p4-w3.md section 5). Pure: the slots and the clock come in, so
// the literal timelines in the tests are the whole oracle. "Newer" is `(local_date, claimed_at_ms)` as a pair, never the
// slot key's text; Today shows the shown run's items only, so a late older result can't bring a resolved problem back.
import { ON_TIME_MS } from '../routines/limits.ts'
import { toolsOffOf } from '../routines/tools-off.ts'
import { NEXT_WITHIN_MS, instantOf, intlZone, nextSlot, prevDate, runsOn, timesOn } from '../routines/slots.ts'
import { gapsOfSummary, toolsOfSummary } from './words.ts'
import type { CardCause } from './ids.ts'
import { PROBLEM_KINDS } from '../../shared/contract/today.ts'
import type { TodayProgress, TodayReceiptRow, TodaySkippedTool } from '../../shared/contract/today.ts'
import { CHECK_TOOLS, CHECK_TOOL_NAMES, gapOf, gapWords, kindsOfTools, unitOf, unitsOf } from '../../shared/contract/today-kinds.ts'
import type { CheckTool, ProblemKey, StoredGap } from '../../shared/contract/today-kinds.ts'
import { LeftOutSchema } from '../../shared/contract/check-rules.ts'
import type { LeftOutCount } from '../../shared/contract/today-reasons.ts'
import { isModelStop } from '../../shared/today-cards.ts'
import type { ModelStop } from '../../shared/today-cards.ts'
import { KIND_TOOLS } from './coverage.ts'
import { z } from 'zod'

export interface SlotFacts {
  slot_key: string
  local_date: string
  local_time: string | null
  state: 'claimed' | 'started' | 'ended' | 'lost' | 'missed' | 'skipped' | 'refused'
  reason: string | null
  failure: string | null
  result_text: string | null
  claimed_at_ms: number
  /** When the run's turn started, once it has: a run's length counts from here (else from its claim), as Routines counts it. */
  started_at_ms?: number | null
  ended_at_ms: number | null
  /** The slot's turn, once it has one: whose tool calls show a running check's progress. */
  turn_id?: string | null
  /** The check's own account of its read (end.ts writes them from the handler's `meta`); NULL on older rows. */
  failed_step?: string | null
  read_areas_json?: string | null
  skipped_tools_json?: string | null
  /** What the run's rules left out (check.ts), as end.ts keeps it; NULL for none and on older rows. */
  left_out_json?: string | null
  /** The slot's stored submit: it names the tools the run was made to leave out (routines/render.ts `toolsOffOf`). */
  submit_json?: string | null
}

export interface RoutineFacts {
  id: string
  enabled: boolean
  deleted: boolean
  days_mask: number
  hour: number
  minute: number
  /** The day of the month (0885), when the routine runs monthly: then `days_mask` isn't read. */
  month_day?: number | null
  /** The day's later times (0885) and the weekdays they run on (0900). */
  more_times?: string | null
  more_days_mask?: number | null
  /**
   * When the routine row last changed (`updated_at_ms`): a later time is owed only once it fell due after it, so a deploy
   * or an edit at 15:00 doesn't call the 13:00 missed (an edit moves the tick's cursor, so no slot is made for it).
   */
  updatedAtMs: number
}

export interface Card {
  cause: CardCause
  localDate: string
  /** What the id hashes: the slot's key, or `<routineId>|<local date>` for `not_run` and `off`. */
  hashed: string
  /** The clock the card names ("6:00 AM"), when it names one. */
  clock: string | null
  /** The instant shown as the card's time. */
  atMs: number
  /** `incomplete` only: the gaps the run couldn't read (stored form: Shopify's bare, `<tool>:<area>` else), and whether it found more than the cap. */
  areas: string[]
  tooMany: boolean
  /** `failed` only: the run's model call ended it, and why, so no connection needs a look. */
  modelStop?: ModelStop
}

export interface View {
  shown: SlotFacts | null
  /** The key of today's first valid run when the shown run is today's (an item another run found first is a later find), else null. */
  firstOfDay: string | null
  cards: Card[]
}

/** Newest first by (local_date, claimed_at_ms). */
export const byNewest = (a: SlotFacts, b: SlotFacts): number => (a.local_date === b.local_date ? b.claimed_at_ms - a.claimed_at_ms : a.local_date < b.local_date ? 1 : -1)

const pad = (n: number) => String(n).padStart(2, '0')
/** `06:00` as "6:00 AM". */
export function clockWords(time: string): string {
  const h = Number(time.slice(0, 2))
  return `${h % 12 === 0 ? 12 : h % 12}:${time.slice(3, 5)} ${h < 12 ? 'AM' : 'PM'}`
}

function slotStatus(s: SlotFacts): 'failed' | 'not_connected' | 'off' | null {
  if (s.state === 'ended') {
    if (s.failure === 'not_connected') return 'not_connected'
    return s.failure !== null && s.failure !== 'incomplete' ? 'failed' : null
  }
  if (s.state === 'lost' || s.state === 'missed' || s.state === 'refused') return 'failed'
  if (s.state === 'skipped') return s.reason === 'disabled' || s.reason === 'deleted' ? 'off' : 'failed'
  return null
}

const modelStopOf = (s: SlotFacts): Pick<Card, 'modelStop'> => (isModelStop(s.failure) ? { modelStop: s.failure } : {})

export function todayView(input: { nowMs: number; tz: string; routine: RoutineFacts | null; slots: readonly SlotFacts[] }): View {
  const zone = intlZone(input.tz)
  const today = zone(input.nowMs).date
  const slots = [...input.slots].sort(byNewest)
  const valid = (s: SlotFacts) => s.state === 'ended' && (s.failure === null || s.failure === 'incomplete')
  const shown = slots.find(valid) ?? null
  // Today's first find is the valid run of today that ended first (a Run now beside a scheduled check can end before or
  // after it, whichever was claimed first).
  const firstOfDay = shown !== null && shown.local_date === today
    ? slots.filter(s => s.local_date === today && valid(s)).reduce((a, b) => (endOf(b) < endOf(a) ? b : a)).slot_key
    : null
  const clockOf = (s: SlotFacts) => clockWords(s.local_time ?? zone(s.ended_at_ms ?? s.claimed_at_ms).time)
  const atOf = (s: SlotFacts) => s.ended_at_ms ?? s.claimed_at_ms
  const cards: Card[] = []
  const slotCard = (cause: CardCause, s: SlotFacts, extra: Partial<Card> = {}): Card =>
    ({ cause, localDate: s.local_date, hashed: s.slot_key, clock: clockOf(s), atMs: atOf(s), areas: [], tooMany: false, ...extra })

  if (shown !== null && shown.failure === 'incomplete') {
    const g = gapsOfSummary(shown.result_text)
    cards.push(slotCard('incomplete', shown, { areas: g.areas, tooMany: g.tooMany }))
  }
  // The latest of today's times past its deadline: when it has no slot and no run (a Run now) began after it was due, the
  // check hasn't run (or is off). A later time's "hasn't run" card names its clock and has an id of its own, so
  // dismissing the 6:00 card never hides the 1:00 PM one. The day's first time keeps the card's old id and words, and so
  // does every "is off" card: one dismissal holds for the day. A time a spring-forward gap moved onto an earlier time's
  // instant is that slot.
  const r = input.routine
  const late = r === null || !runsOn(r, today) ? undefined : latestPastDeadline(r, today, input.nowMs, zone, slots)
  if (r !== null && late !== undefined && !slots.some(s => s.local_date === today && (s.local_time === late.time || s.claimed_at_ms >= late.due))) {
    const off = !r.enabled || r.deleted
    const own = late.time !== firstTime(r) && !off
    cards.push({
      cause: off ? 'off' : 'not_run', localDate: today, hashed: own ? `${r.id}|${today}|${late.time}` : `${r.id}|${today}`,
      clock: own ? clockWords(late.time) : null, atMs: late.due + ON_TIME_MS, areas: [], tooMany: false,
    })
    return { shown, firstOfDay, cards }
  }
  const newest = slots.find(s => s.local_date === today)
  if (newest) {
    const status = slotStatus(newest)
    if (status === 'off') cards.push(slotCard('off', newest, { hashed: `${input.routine?.id ?? ''}|${today}` }))
    else if (status !== null) cards.push(slotCard(status, newest, modelStopOf(newest)))
    return { shown, firstOfDay, cards }
  }
  // No slot today and none late. A deleted routine has nothing to carry. The previous local date's latest failure stays
  // visible: before the deadline on a due day, all day on a day off, and never from two days back.
  if (r === null) return { shown, firstOfDay, cards }
  const previous = slots.find(s => s.local_date === prevDate(today))
  if (previous && slotStatus(previous) === 'failed') cards.push(slotCard('failed', previous, modelStopOf(previous)))
  return { shown, firstOfDay, cards }
}

const firstTime = (r: RoutineFacts) => `${pad(r.hour)}:${pad(r.minute)}`
/** A valid (ended) run's end; a valid run without one is a broken row. */
function endOf(s: SlotFacts): number {
  if (s.ended_at_ms === null) throw new Error(`todayView: the ended run ${s.slot_key} has no end time`)
  return s.ended_at_ms
}

/**
 * The latest of a date's times whose deadline (due plus `ON_TIME_MS`) has passed, skipping a time due at an earlier time's
 * instant, and a time due before the routine last changed (`updatedAtMs`: the tick made no slot for it). The day's first
 * time is skipped so only when the date already had a scheduled slot before the change: the first time moved later (06:00
 * to 07:30) after the day's check had its turn, and that slot speaks for it. With none, the first time is still owed.
 */
function latestPastDeadline(r: RoutineFacts, date: string, nowMs: number, zone: ReturnType<typeof intlZone>, slots: readonly SlotFacts[]): { time: string; due: number } | undefined {
  const hadItsTurn = slots.some(s => s.local_date === date && s.local_time !== null && s.claimed_at_ms < r.updatedAtMs)
  const seen = new Set<number>()
  let latest: { time: string; due: number } | undefined
  for (const time of timesOn(r, date)) {
    const due = instantOf(zone, date, time)
    if (seen.has(due)) continue
    seen.add(due)
    if (due < r.updatedAtMs && (time !== firstTime(r) || hadItsTurn)) continue
    if (nowMs > due + ON_TIME_MS) latest = { time, due }
  }
  return latest
}

/**
 * The check's next scheduled time: null when it's off (no row, switched off or deleted). A check that is on and has no
 * time in the next 32 days is a broken schedule: it throws, naming why, instead of guessing one.
 */
export function nextCheckMs(r: (RoutineFacts & { id: string }) | null, tz: string, nowMs: number): number | null {
  if (r === null || !r.enabled || r.deleted) return null
  const next = nextSlot(r, tz, nowMs, NEXT_WITHIN_MS)
  if (next === null) throw new Error(`nextCheckMs: ${r.id} is on but has no scheduled time in the next 32 days`)
  return next.dueAtMs
}

// ---------- the scenes' data (Today and New Task redesign) ----------

/**
 * What the shown run's open items are on Today when the shown run is from an earlier date: yesterday's cards beside
 * today's failed or missing check (`previous`); withheld beside a store that isn't connected or a check that's off today
 * (`paused`: that scene, never yesterday's cards as today's); else still today's cards (`today`). A run of today, even
 * one that failed after an earlier valid one, keeps its cards as today's.
 */
export function shownStanding(view: View, today: string): 'today' | 'previous' | 'paused' {
  if (view.shown === null || view.shown.local_date === today) return 'today'
  const causes = new Set(view.cards.filter(c => c.localDate === today).map(c => c.cause))
  if (causes.has('failed') || causes.has('not_run')) return 'previous'
  return causes.has('not_connected') || causes.has('off') ? 'paused' : 'today'
}

/**
 * The tools a run couldn't read at all, named with its `incomplete` card, in `CHECK_TOOLS` order: each tool every one of
 * whose units went unread. None for a partial read (the card names the areas it missed, and the cards it did read still
 * show) and for a card for the cap alone. `skippedTool` (older tabs) is the first of them.
 */
export function skippedToolsOf(cards: readonly Card[]): TodaySkippedTool[] {
  const card = cards.find(c => c.cause === 'incomplete')
  if (card === undefined) return []
  const at = { iso: new Date(card.atMs).toISOString(), ms: card.atMs }
  return CHECK_TOOLS.flatMap(tool => {
    const gaps = unitsOf(tool).map(gapOf)
    if (!gaps.every(g => card.areas.includes(g))) return []
    return [{ tool, name: CHECK_TOOL_NAMES[tool], reason: 'not_read' as const, areaNote: `Couldn't read ${gaps.map(gapWords).join(', ')}`, at }]
  })
}
export const skippedToolOf = (cards: readonly Card[]): string | null => skippedToolsOf(cards)[0]?.tool ?? null

/** The store check's sources, in reading order, and the Shopify reads each is made of (the prompt's tool list). */
export const CHECK_SOURCES: readonly { label: string; unit: StoredGap; reads: readonly string[] }[] = [
  { label: 'Orders', unit: 'orders', reads: ['orders_search', 'order_get'] },
  { label: 'Stock', unit: 'inventory', reads: ['products_search', 'inventory_levels_get'] },
  { label: 'Returns', unit: 'returns', reads: ['returns_search'] },
  { label: 'Refunds', unit: 'refunds', reads: ['refunds_search'] },
]
/** Each other tool's one source on the "Checking now" card: its tools' names differ by server, so it is read as one. */
export const TOOL_SOURCE_LABELS: Readonly<Record<CheckTool, string>> = {
  shopify: 'Store', stripe: 'Payments', klaviyo: 'Email', gorgias: 'Tickets', shipbob: 'Shipments', loopreturns: 'Returns', triplewhale: 'Ad metrics', slack: 'Messages',
}
/** A turn's tool call as `tool_calls` holds it: the hook's row, in call order. */
export interface CallFacts { n: number; hook: string; tool: string; decision: string }
/** A hub tool as `tool_calls` names it: the `apps` server's prefix, then the hub tool's own name (`orders_search`, `payments_list_disputes`). */
const APPS_TOOL = /^mcp__apps__(.+)$/

/**
 * The tools a running check can read and which check tool each hub tool belongs to (coverage.ts `toolOwners`), from the
 * hub's lists. Absent: the store's sources alone, each known by its tool's name.
 */
export interface ProgressPlan { owners: ReadonlyMap<string, CheckTool>; tools: readonly CheckTool[] }

interface Source { tool: CheckTool; label: string; unit: StoredGap; reads: readonly string[] | null }

/** The sources in reading order: the store's four while it is connected, then one per other connected tool, in `CHECK_TOOLS` order. */
function sourcesOf(plan: ProgressPlan | undefined): Source[] {
  const store = plan === undefined || plan.tools.includes('shopify')
  return [
    ...(store ? CHECK_SOURCES.map(s => ({ tool: 'shopify' as const, label: s.label, unit: s.unit, reads: s.reads })) : []),
    ...KIND_TOOLS.filter(t => t !== 'shopify' && plan !== undefined && plan.tools.includes(t)).map(tool => ({ tool, label: TOOL_SOURCE_LABELS[tool], unit: gapOf(unitsOf(tool)[0]!), reads: null })),
  ]
}

/** The source of each allowed read, in call order. Another hub call (code_run, a figures page, a tool no source reads) moves nothing. */
function sourceSteps(calls: readonly CallFacts[], sources: readonly Source[], plan: ProgressPlan | undefined): number[] {
  return [...calls].filter(c => c.hook === 'PreToolUse' && c.decision === 'allow').sort((a, b) => a.n - b.n).flatMap(c => {
    const name = APPS_TOOL.exec(c.tool)?.[1]
    if (name === undefined) return []
    const owner = plan === undefined ? 'shopify' : plan.owners.get(name)
    const i = sources.findIndex(s => s.tool === owner && (s.reads === null || s.reads.includes(name)))
    return i >= 0 ? [i] : []
  })
}

/**
 * The running check's progress, from today's newest slot while it is claimed or started and its turn's tool calls:
 * each source is waiting until a read of it is allowed, reading while the newest source read is one of its own, and
 * done once a later read moved on. How many problems it found isn't known until it ends (null). Null when no check runs.
 */
export function progressOf(slots: readonly SlotFacts[], today: string, calls: readonly CallFacts[], plan?: ProgressPlan): TodayProgress | null {
  const running = [...slots].filter(s => s.local_date === today).sort(byNewest)[0]
  if (running === undefined || (running.state !== 'claimed' && running.state !== 'started')) return null
  const sources = sourcesOf(plan)
  const steps = sourceSteps(calls, sources, plan)
  const last = steps.at(-1) ?? -1
  const touched = new Set(steps)
  return {
    startedAt: { iso: new Date(running.claimed_at_ms).toISOString(), ms: running.claimed_at_ms },
    found: null,
    sources: sources.map((s, i) => ({ tool: s.tool, label: s.label, reads: null, state: i === last ? 'reading' : touched.has(i) ? 'done' : 'waiting' })),
  }
}

/**
 * What a stopped run read, as canonical read-unit keys (`StoredGap`, matching `today-scene.ts` `unitOf`) for
 * `stoppedMeta`, or just the tool when it is a non-Shopify tool with several read areas (read as one source, so its
 * exact area isn't known): the source it was reading when it stopped (null when it read nothing, or when its turn
 * finished and only its result failed), and the sources it read before that, first read first.
 */
export function stoppedStepsOf(calls: readonly CallFacts[], plan: ProgressPlan | undefined, finished: boolean): { failedStep: string | null; readAreas: string[] } {
  const sources = sourcesOf(plan)
  const steps = sourceSteps(calls, sources, plan)
  const stepkey = (i: number) => {
    const s = sources[i]!
    return s.tool !== 'shopify' && unitsOf(s.tool).length > 1 ? s.tool : s.unit
  }
  const order = [...new Set(steps)]
  const last = finished ? undefined : steps.at(-1)
  return { failedStep: last === undefined ? null : stepkey(last), readAreas: order.filter(i => i !== last).map(stepkey) }
}

/** Why a tool was skipped, in fixed words for its row (a `not_read` tool names the areas it couldn't read). */
function skippedNote(tool: CheckTool, reason: TodaySkippedTool['reason']): string {
  switch (reason) {
    case 'not_read': return `Couldn't read ${unitsOf(tool).map(gapOf).map(gapWords).join(', ')}`
    case 'login_expired': return 'Needs someone to sign in again'
    case 'paused': return 'Paused in Tools'
    case 'unavailable': return "Wasn't answering"
  }
}

const SKIP_REASONS: readonly string[] = ['not_read', 'login_expired', 'paused', 'unavailable']

/**
 * The tools a run recorded it couldn't read (`skipped_tools_json`), as Today serves them, dated `atMs`; null when the run
 * recorded none (a row from before the column). A tool or reason a newer build recorded that this one can't name is
 * left out, for a rollback. A value that isn't a list of entries is a broken row: it throws.
 */
export function storedSkippedTools(json: string | null | undefined, atMs: number): TodaySkippedTool[] | null {
  if (json === null || json === undefined) return null
  const value: unknown = JSON.parse(json)
  if (!Array.isArray(value) || !value.every(e => typeof e === 'object' && e !== null && typeof e.tool === 'string' && typeof e.reason === 'string')) {
    throw new Error('today: a slot\'s skipped tools are not a list of entries')
  }
  const at = { iso: new Date(atMs).toISOString(), ms: atMs }
  return (value as { tool: string; reason: string }[]).flatMap(e => {
    if (!(CHECK_TOOLS as readonly string[]).includes(e.tool) || !SKIP_REASONS.includes(e.reason)) return []
    const tool = e.tool as CheckTool
    const reason = e.reason as TodaySkippedTool['reason']
    return [{ tool, name: CHECK_TOOL_NAMES[tool], reason, areaNote: skippedNote(tool, reason), at }]
  })
}

/**
 * What a run's rules left out, as Today serves it. A kind a newer build stored that this one can't name is left out, for a
 * rollback; any other value is a broken row: it throws.
 */
export function storedLeftOut(json: string | null | undefined): LeftOutCount[] {
  if (json === null || json === undefined) return []
  return z.array(LeftOutSchema.extend({ kind: z.string() })).parse(JSON.parse(json))
    .flatMap(l => (Object.hasOwn(PROBLEM_KINDS, l.kind) ? [{ ...l, kind: l.kind as ProblemKey }] : []))
}

/**
 * The tools a run was made to leave out, as Today serves them: each check tool its stored submit names, in
 * `CHECK_TOOLS` order. A name a newer build stored that this one can't show is left out, for a rollback.
 */
export function offToolsOf(shown: Pick<SlotFacts, 'submit_json'> | null): { tool: string; name: string }[] {
  // A row stored before slots recorded their left-out tools (no submit, or one with no `toolsOff`) reads as nothing off, on purpose.
  if (shown === null || shown.submit_json === null || shown.submit_json === undefined) return []
  const off = toolsOffOf(shown.submit_json)
  return CHECK_TOOLS.filter(t => off.includes(t)).map(tool => ({ tool, name: CHECK_TOOL_NAMES[tool] }))
}

/**
 * A stopped run's step and the areas it read before it (`failed_step`, `read_areas_json`), for its `failed` card; null
 * when the run recorded none. A stored list that isn't one of strings is a broken row: it throws.
 */
export function storedStoppedMeta(s: Pick<SlotFacts, 'failed_step' | 'read_areas_json'>): { failedStep: string | null; readAreas: string[] } | null {
  if (s.read_areas_json === null || s.read_areas_json === undefined) return null
  const areas: unknown = JSON.parse(s.read_areas_json)
  if (!Array.isArray(areas) || !areas.every(a => typeof a === 'string')) throw new Error('today: a slot\'s read areas are not a list of strings')
  return { failedStep: s.failed_step ?? null, readAreas: areas as string[] }
}

/**
 * The clear day's receipt for the shown run: one row per problem kind of the tools it checked (its summary names them;
 * Shopify alone when it names none, so a Shopify-only brand's receipt is Shopify's eight), in the kinds' order. `found`
 * when the run has an item of that kind (set aside or not), `notRead` when it couldn't read a unit the kind needs (a
 * gap, or a tool it couldn't read at all) or its rules left out all it found of the kind, else `clear`. Null with no shown run. No figures yet (`note` null): the
 * stored summary holds totals, not one per kind.
 */
export function receiptOf(shown: SlotFacts | null, foundKeys: ReadonlySet<string>, skipped: readonly Pick<TodaySkippedTool, 'tool'>[] = [], leftOut: readonly Pick<LeftOutCount, 'kind'>[] = []): TodayReceiptRow[] | null {
  if (shown === null) return null
  const unread = new Set([...gapsOfSummary(shown.result_text).areas.map(unitOf), ...skipped.flatMap(s => ((CHECK_TOOLS as readonly string[]).includes(s.tool) ? unitsOf(s.tool as CheckTool) : []))])
  return kindsOfTools(toolsOfSummary(shown.result_text)).map(key => {
    const kind = PROBLEM_KINDS[key]
    const state = foundKeys.has(key) ? 'found' : kind.reads.some(u => unread.has(u)) || leftOut.some(l => l.kind === key) ? 'notRead' : 'clear'
    return { key, label: kind.label, state, note: null, ...(kind.thresholdNote === undefined ? {} : { thresholdNote: kind.thresholdNote }) }
  })
}

/** How long the shown run took, from its start (else its claim) to its end, as Routines counts it; null with no shown run. */
export const durationOf = (shown: SlotFacts | null): number | null =>
  (shown === null || shown.ended_at_ms === null ? null : Math.max(0, shown.ended_at_ms - (shown.started_at_ms ?? shown.claimed_at_ms)))
