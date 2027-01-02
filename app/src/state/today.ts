// Today's view (Today redesign, build 1): the morning check's findings as one list, its freshness line, the first-day
// checklist, the Approvals line and the headline. Pure: the data, the clock and what the person can do come in. Today
// never shows a draft (the demo's drafts wait in Approvals) and never a decision button: Approvals is where the agent
// waits for a yes. The server's status cards ("The 6:00 AM check didn't finish") leave the card list and become the
// freshness line, in amber, with their fix.
import { adminNames, doOrAsk } from '../../shared/admins'
import type { Band } from '../../shared/contract/problem'
import { CHECK_TOOLS } from '../../shared/logo-keys'
import { NOTHING_SAVED, bandOf } from '../../shared/today-cards'
import type { Instant, Problem, RoutineDef } from '../agent/types'
import { calendarOf, daysBefore, fmtNearDay, fmtTime, type Display } from '../lib/format'
import { isUrgent } from '../ui/severity'
import type { Ctx } from './derive'
import { capStatus, checkOffNow, firstName, hasDraft, listState, lostTool, noCap, readingTools, setupDue, toolState, userName, vendorTools, visibleProblems } from './derive'
import { dayIndexOf, sampleQuestions, type FindingArea, type SampleSet } from './sample-questions'

/** The morning check's id, in the demo and the product (server/routines: the system routine). */
export const MORNING_CHECK = 'routine-morning-check'
/** The store Today's checklist connects first. */
export const STORE = 'shopify'

// ---------- status cards ----------

/** Why the server added a status card (server/today/ids.ts `CardCause`, in the app's own spelling). */
export type CheckCause = 'incomplete' | 'failed' | 'notRun' | 'notConnected' | 'off'
/** A status card's id: `p_check_<local date>_<cause>_<hash>` (shared/contract/audit.ts `TodayItemIdSchema`). */
const STATUS_ID = /^p_check_(\d{4}-\d{2}-\d{2})_(incomplete|failed|not_run|not_connected|off)_/
const CAUSE_OF: Record<string, CheckCause> = { incomplete: 'incomplete', failed: 'failed', not_run: 'notRun', not_connected: 'notConnected', off: 'off' }
/** The status a card stands for, or null for a finding. */
export function statusOf(p: Pick<Problem, 'id'>): { date: string; cause: CheckCause } | null {
  const m = STATUS_ID.exec(p.id)
  return m ? { date: m[1]!, cause: CAUSE_OF[m[2]!]! } : null
}

// ---------- findings ----------

/**
 * Today's cards: what the check found and nobody set aside, never a draft (those wait in Approvals) or a status card
 * (the freshness line says it), nor one a finished fix covers (`cardId`: until a later check finds the problem again).
 * One list, urgent first, then newest.
 */
export function todayFindings(ctx: Ctx): Problem[] {
  const finished = new Set(ctx.data.todayFixes.closed.map(f => f.cardId))
  return visibleProblems(ctx)
    .filter(p => !hasDraft(p) && statusOf(p) === null && !finished.has(p.id))
    .sort((a, b) => Number(isUrgent(b.sev)) - Number(isUrgent(a.sev)) || b.draftedAt.ms - a.draftedAt.ms)
}

// ---------- the ring (Today on a computer) ----------

/** The bands in the ring's order: what can't wait first. */
export const BAND_ORDER: readonly Band[] = ['now', 'today', 'week']
/** A card's band: the server's, or (on an item from before bands) the same rule worked out here. */
export const bandOfCard = (p: Pick<Problem, 'band' | 'sev' | 'area'>): Band => p.band ?? bandOf(p)

/** How a card was set aside today, as the ring and its band dots say it. */
export type HandledReason = 'done' | 'snoozed' | 'dismissed'

export interface TodayCards {
  /** The cards still to look at, in the ring's order: by band, then as `todayFindings` lists them. */
  live: Problem[]
  /** The cards set aside today, each with how. */
  handled: { item: Problem; reason: HandledReason }[]
}

/**
 * The ring's cards and the day's handled ones. The demo keeps a set-aside card in its list (hidden by its record); the
 * product leaves it out and lists it in `todayScene.handled`, where the client puts a card at once when it's set aside
 * (src/agent/http/client.ts `setAside`). Both count, once each; a card that is live again (an Undo) is never handled.
 */
export function todayCards(ctx: Ctx): TodayCards {
  const found = todayFindings(ctx)
  const live = BAND_ORDER.flatMap(b => found.filter(p => bandOfCard(p) === b))
  const liveIds = new Set(live.map(p => p.id))
  const handled: TodayCards['handled'] = []
  const take = (item: Problem, reason: string | null | undefined) => {
    if (liveIds.has(item.id) || handled.some(h => h.item.id === item.id)) return
    if (reason === 'done' || reason === 'snoozed' || reason === 'dismissed') handled.push({ item, reason })
  }
  for (const p of ctx.data.problems) if (!hasDraft(p) && statusOf(p) === null) take(p, ctx.agent.setAside[p.id]?.reason)
  for (const h of ctx.data.todayScene.handled) take(h.item, ctx.agent.setAside[h.item.id]?.reason ?? h.aside.reason)
  return { live, handled }
}

/** A list read in UI copy: "Stripe", "Stripe and Klaviyo", "Stripe, Klaviyo and Slack". */
export { listNames as listWords } from './derive'

/** A board-length chip: the question cut at a word under `max` characters, with an ellipsis. */
export function chipText(text: string, max = 46): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const at = cut.lastIndexOf(' ')
  return `${(at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,.;:]+$/, '')}…`
}

/** A finding's area, as the sample questions name them (shared/contract/today.ts `AREAS`). */
const areaOf = (p: Problem): FindingArea | null => (p.area === 'Orders' || p.area === 'Stock' || p.area === 'Money' ? p.area : null)

// ---------- the check ----------

/** The morning check's routine, when the agent has one. */
export const morningCheck = (ctx: Ctx): RoutineDef | undefined => ctx.data.routines.find(r => r.id === MORNING_CHECK)

const storeNameOf = (ctx: Ctx): string => ctx.data.tools.details[STORE]?.name ?? 'Shopify'

/** Whether the store has been checked once: a run of the check, or a finding (a status card isn't a check of the store). */
export const checkedOnce = (ctx: Ctx): boolean => morningCheck(ctx)?.last !== undefined || ctx.data.problems.some(p => statusOf(p) === null)

/**
 * Whether any tool the Store check has problem kinds for (Shopify or another connected check tool, excluding Slack) is
 * readable now and not switched off for the check (`checkOffNow`). The brand's connections only: the check never reads
 * a person's own.
 */
const hasCheckTool = (ctx: Ctx): boolean => {
  const off = checkOffNow(ctx)
  return vendorTools(ctx, 'brand').readable.some(t => t.vendor !== 'slack' && (CHECK_TOOLS as readonly string[]).includes(t.vendor) && !off.includes(t.vendor))
}

/**
 * An established brand (checked before) with no readable check tool connected now and no status card saying so.
 * Only once the tools are read: a list being read, or one whose read failed, says nothing about the tools.
 */
export const storeDisconnected = (ctx: Ctx): boolean =>
  listState(ctx.data, 'tools') === 'ready' && checkStatus(ctx) === null && checkedOnce(ctx) && !ctx.data.tools.connected.includes(STORE) && !hasCheckTool(ctx)

/** The status card that matters most now: one that stops the check over one that only trims it. */
export function checkStatus(ctx: Ctx): { problem: Problem; cause: CheckCause; date: string } | null {
  const order: CheckCause[] = ['notConnected', 'off', 'failed', 'notRun', 'incomplete']
  const found = visibleProblems(ctx).flatMap(p => {
    const s = statusOf(p)
    return s ? [{ problem: p, ...s }] : []
  })
  found.sort((a, b) => order.indexOf(a.cause) - order.indexOf(b.cause))
  return found[0] ?? null
}

export type CheckFix = 'run' | 'routine' | 'tools'
export interface CheckLine {
  /** Amber when the check failed or can't read the store. */
  amber: boolean
  text: string
  fix: { kind: CheckFix; label: string } | null
}

/** "6:00 AM" today, "yesterday, 6:02 PM", "Fri, Nov 13, 6:02 AM" further back. */
export function whenText(at: Instant, now: number, d: Display): string {
  const days = daysBefore(at, now, d)
  return days === 0 ? fmtTime(at, d) : days === 1 ? `yesterday, ${fmtTime(at, d)}` : `${fmtNearDay(at, now, d)}, ${fmtTime(at, d)}`
}
/** When the next check runs: "at 6:00 AM" today, "tomorrow at 6:00 AM", "Mon, Nov 23 at 6:00 AM". */
export const nextText = (at: Instant, now: number, d: Display): string => {
  const days = daysBefore(at, now, d)
  return days === 0 ? `at ${fmtTime(at, d)}` : days === -1 ? `tomorrow at ${fmtTime(at, d)}` : `${fmtNearDay(at, now, d)} at ${fmtTime(at, d)}`
}

/** The next check as a sentence starts with it: "The 11:30 AM check" today, else "The next check, tomorrow at 6:00 AM,". */
export const nextCheckName = (next: Instant | null, now: number, d: Display): string =>
  next === null || next.ms <= now ? 'The next check' : daysBefore(next, now, d) === 0 ? `The ${fmtTime(next, d)} check` : `The next check, ${nextText(next, now, d)},`

/**
 * When the last full check ran, for every "Last full check" the page says. A check that fails still writes the figures,
 * so beside a status card only the check's own time counts: with none, the page names no time.
 */
export function lastFullCheck(ctx: Ctx): Instant | null {
  const { lastAt } = ctx.data.todayCheck
  if (checkStatus(ctx)) return lastAt
  return lastAt ?? ctx.data.todaySummary?.asOf ?? null
}

/**
 * The freshness line. A status card turns it amber with its fix: "Run the check again" when this person may run it, else
 * "View routine"; a check that's off opens the routine; a store that isn't connected opens Tools. Otherwise "Checked
 * 6:01 AM. Next check tomorrow at 6:00 AM." from the morning check, or nothing when it has never run.
 */
export function checkLine(ctx: Ctx, now: number, d: Display): CheckLine | null {
  const status = checkStatus(ctx)
  const routine = morningCheck(ctx)
  // A store whose login ran out has the banner saying so, with its fix: the line would say it a second time.
  if (status?.cause === 'notConnected' && lostTool(ctx)?.key === STORE) return null
  if (status) {
    const canRun = routine !== undefined && routine.canManage !== false
    const fix: CheckLine['fix'] = status.cause === 'notConnected' ? { kind: 'tools', label: 'Open Connectors' }
      : status.cause === 'off' || !canRun ? (routine ? { kind: 'routine', label: 'View routine' } : null)
        : { kind: 'run', label: 'Run the check again' }
    // The figures under it are from the last full check: say when that was, once.
    const at = status.cause === 'failed' || status.cause === 'notRun' ? lastFullCheck(ctx) : null
    const last = at ? ` Last full check ${whenText(at, now, d)}.` : ''
    // What a failed check's card says before its fixed ending: why the model call ended it, and when it tries again.
    const why = status.cause === 'failed' && status.problem.sub.endsWith(NOTHING_SAVED) ? status.problem.sub.slice(0, -NOTHING_SAVED.length).trim() : ''
    return { amber: true, text: `${status.problem.title.replace(/\.$/, '')}.${why === '' ? '' : ` ${why}`}${last}`, fix }
  }
  // An established brand whose store was disconnected: no card says so yet, so the line does.
  if (storeDisconnected(ctx)) return { amber: true, text: `${storeNameOf(ctx)} isn't connected.`, fix: { kind: 'tools', label: 'Open Connectors' } }
  if (!routine?.last) return null
  const next = routine.next.ms > now ? ` Next check ${nextText(routine.next, now, d)}.` : ''
  return { amber: false, text: `Checked ${whenText(routine.last.at, now, d)}.${next}`, fix: null }
}

// ---------- the scenes (Today with no finding cards) ----------

/**
 * The scenes (TodayScene.dc.html): a check running, a quiet day with its receipt, every card set aside today, day one,
 * a check that stopped, checks paused (the store isn't connected, or the check is off), today's cards that couldn't be
 * read, and the lists still being read.
 */
export type SceneName = 'checking' | 'clear' | 'handled' | 'first' | 'failed' | 'paused' | 'error' | 'loading'

export interface SceneInput {
  kind: TodayKind
  /** The status card that matters most (`checkStatus`), or null. */
  cause: CheckCause | null
  /** A check is running now (`todayScene.progress` isn't null). */
  checking: boolean
  /** Cards of today's run set aside today (`handledToday`). */
  handled: number
  /** The check read every tool it could in full and only whole other tools went unread (`clearButSkipped`). */
  skippedOnly?: boolean
}

/**
 * The scene for a Today with no finding cards; null when it has cards (the ring shows them). A list that failed is the
 * error whatever else is known. A running check comes before day one and a stopped check, since it is what will change
 * them. A check that read only part of the store and found nothing is a stopped check, never a clear day; one that only
 * missed other tools is a clear day that names them. Once every card is handled, their list shows either way.
 */
export function sceneOf(i: SceneInput): SceneName | null {
  if (i.kind === 'cards') return null
  if (i.kind === 'error') return 'error'
  if (i.checking) return 'checking'
  if (i.kind === 'loading') return 'loading'
  if (i.kind === 'setup') return 'first'
  if (i.cause === 'incomplete' && i.handled > 0) return 'handled'
  if (i.cause === 'incomplete' && i.skippedOnly) return 'clear'
  if (i.kind === 'check-failed') return i.cause === 'notConnected' || i.cause === 'off' || i.cause === null ? 'paused' : 'failed'
  return i.handled > 0 ? 'handled' : 'clear'
}

// ---------- all handled ----------

/** `by`: the member who set it aside. */
export interface HandledRow { item: Problem; asked?: boolean | undefined; reason: HandledReason; at: Instant; by: string }

const isTodayReason = (r: string | null | undefined): r is HandledReason => r === 'done' || r === 'snoozed' || r === 'dismissed'

/**
 * Today's run's cards set aside today, in the run's order: what the server lists (`todayScene.handled`), with this
 * person's own change since when there is one, then the cards set aside in this visit that it doesn't list yet. A card
 * set aside before today, or turned down as a draft (`declined`, which isn't Today's), isn't one.
 */
export function handledToday(ctx: Ctx, now: number, d: Display): HandledRow[] {
  const local = ctx.agent.setAside
  const rows: HandledRow[] = []
  const seen = new Set<string>()
  for (const { item, aside } of ctx.data.todayScene.handled) {
    seen.add(item.id)
    const mine = local[item.id]
    const reason = mine ? mine.reason : aside.reason
    if (isTodayReason(reason)) rows.push({ item, reason, asked: (mine ?? aside).asked, at: mine?.at ?? aside.at, by: mine?.by ?? aside.by })
  }
  for (const p of ctx.data.problems) {
    const rec = local[p.id]
    // Only Today's own cards, as todayFindings shows them: never an Approvals draft or a status card.
    if (seen.has(p.id) || hasDraft(p) || statusOf(p) !== null || !rec || !isTodayReason(rec.reason) || daysBefore(rec.at, now, d) !== 0) continue
    rows.push({ item: p, reason: rec.reason, asked: rec.asked, at: rec.at, by: rec.by })
  }
  return rows
}

// ---------- first day ----------

export type StepState = 'todo' | 'connecting' | 'waiting' | 'done'
export interface SetupStep {
  key: 'store' | 'check' | 'team'
  title: string
  text: string
  state: StepState
  /** What the step's right side says when it has no button ("After Shopify", "Starting soon"). */
  note: string | null
  optional: boolean
}

/**
 * What keeps the first check from starting by itself, as the server decides it (server/routines/first-check.ts): the
 * agent is paused, the check is off or deleted, the store's access is paused, or the month's spending limit is reached.
 * Each is asked only once its list is read: a list still loading holds nothing, and a brand with no store has no entry for it.
 * `note` is the step's right side, `text` says it with what to do (a Member reads whom to ask). Null: nothing does.
 */
export function firstCheckHeld(ctx: Ctx, admin: boolean): { note: string; text: string } | null {
  const held = (note: string, why: string, action: string) =>
    ({ note, text: `${why} ${doOrAsk(admin ? null : adminNames(ctx.data.people.members), action)} and the first check runs.` })
  const routine = morningCheck(ctx)
  if (ctx.agent.paused) return held('Paused', 'Your Inhouse agent is paused.', 'resume it')
  if (listState(ctx.data, 'routines') === 'ready') {
    if (routine === undefined || ctx.agent.routinesDeleted[routine.id]) return held('Deleted', 'The store check is deleted.', 'restore it in Routines')
    if (ctx.agent.toggles[`r:${routine.id}`] === false) return held('Off', 'The store check is off.', 'turn it on in Routines')
  }
  if (listState(ctx.data, 'tools') === 'ready' && ctx.data.tools.details[STORE] && toolState(ctx, STORE) === 'paused') return held('Paused', `${storeNameOf(ctx)} is paused.`, 'resume it in Plugins > Connectors')
  const { reached, cap } = capStatus(ctx)
  if (reached && noCap(cap)) return held('No limit set', 'No monthly spending limit is set.', 'set one in Settings > Spending')
  if (reached) return held('Limit reached', "This month's spending limit is reached.", 'raise it in Settings')
  return null
}

/** Day one's status line: when the first check runs, which is as soon as the store is connected, or what holds it. */
export function firstCheckText(ctx: Ctx, opts: { now: number; d: Display; admin: boolean }): { text: string; held: boolean } {
  const name = storeNameOf(ctx)
  const held = firstCheckHeld(ctx, opts.admin)
  if (held) return { text: held.text, held: true }
  if (!ctx.data.tools.connected.includes(STORE)) return { text: `The first check runs as soon as ${name} is connected.`, held: false }
  // One that began and was lost isn't started again: the next scheduled check is the next one.
  const next = morningCheck(ctx)?.next
  if (checkStatus(ctx)?.cause === 'failed') return { text: `The first check didn't finish.${next && next.ms > opts.now ? ` The next one runs ${nextText(next, opts.now, opts.d)}.` : ''}`, held: true }
  return { text: `${name} is connected. The first check starts within a minute or two.`, held: false }
}

/**
 * The first-day checklist, from what the app already knows: whether the store is connected or being connected; whether
 * the morning check has run; and, for an admin, whether anyone else is on the team.
 */
export function setupSteps(ctx: Ctx, opts: { admin: boolean }): SetupStep[] {
  const { tools } = ctx.data
  const storeName = tools.details[STORE]?.name ?? 'Shopify'
  const connected = tools.connected.includes(STORE)
  const connecting = !connected && (tools.beingConnected.includes(STORE) || !!tools.details[STORE]?.progress)
  const checked = checkedOnce(ctx)
  const held = firstCheckHeld(ctx, opts.admin)
  const steps: SetupStep[] = [
    {
      key: 'store', title: 'Connect your store', text: `Connect ${storeName} in Plugins > Connectors. There is nothing to install.`,
      state: connected ? 'done' : connecting ? 'connecting' : 'todo',
      // When it connects, as its row on Tools says ("Connecting today"); without a date, that it's under way.
      note: connecting ? setupDue(ctx.data, STORE) ?? 'Being connected' : null, optional: false,
    },
    {
      key: 'check', title: 'First check of your store', text: 'Your Inhouse agent reads orders, stock and refunds, then lists what needs you.',
      state: checked ? 'done' : connected ? 'waiting' : 'todo',
      note: checked ? null : held ? held.note : !connected ? `After ${storeName}` : checkStatus(ctx)?.cause === 'failed' ? "Didn't finish" : 'Starting soon',
      optional: false,
    },
  ]
  if (opts.admin) {
    const others = ctx.data.people.members.filter(m => m.id !== ctx.data.meta.currentUser.id).length
    steps.push({ key: 'team', title: 'Invite your team', text: 'Everyone you add can ask questions and see Today.', state: others > 0 ? 'done' : 'todo', note: null, optional: true })
  }
  return steps
}

/**
 * Whether the checklist is still needed: until the store has been checked once (which needs it connected). The team step
 * never holds it, and a store disconnected after its first check doesn't bring day one back (the amber line says it).
 */
export const setupOpen = (steps: readonly SetupStep[]): boolean => steps.some(s => s.key === 'check' && s.state !== 'done')
/** "3 steps left": every step not done, the optional one included while it shows. */
export const stepsLeft = (steps: readonly SetupStep[]): number => steps.filter(s => s.state !== 'done').length
export const stepsLeftText = (n: number): string => `${n} ${n === 1 ? 'step' : 'steps'} left`

// ---------- the Approvals line ----------

/**
 * The line that points to Approvals: "{n} waiting for you" when any waiting item is a question, "{n} waiting for your
 * OK" when all are actions. `n` is the sidebar badge's count (only what this person can decide). Null at 0: Today never
 * shows an empty line, and never an Approve button.
 */
export function approvalsLine(count: number, forYou: number): string | null {
  if (!Number.isInteger(count) || count < 0 || !Number.isInteger(forYou) || forYou < 0) throw new Error(`approvalsLine: counts must be whole numbers, got ${count} and ${forYou}`)
  if (count === 0) return null
  return `${count} waiting for ${forYou > 0 ? 'you' : 'your approval'}`
}

// ---------- the page ----------

export type TodayKind = 'loading' | 'setup' | 'cards' | 'quiet' | 'check-failed' | 'error'

/**
 * Which Today shows. Findings come first; with none, day one's checklist while the store isn't connected and checked
 * once; then a failed or missing check (never "all caught up"); else the quiet day. A list still being read is loading,
 * one that failed is an error, never an empty day.
 */
export function todayKind(ctx: Ctx, i: { loading: boolean; error: boolean; setup: boolean; findings: number }): TodayKind {
  if (i.loading) return 'loading'
  if (i.error) return 'error'
  if (i.findings > 0) return 'cards'
  if (i.setup) return 'setup'
  return checkStatus(ctx) || storeDisconnected(ctx) ? 'check-failed' : 'quiet'
}

export interface TodayHead { greeting: string; headline: string; sub: string | null }

/** The team's rules left something out of the shown check: Today names it, so nothing here may say there was nothing. */
export const leftSome = (ctx: Ctx): boolean => (ctx.data.todayScene.leftOut ?? []).length > 0
/** A clear day's headline. */
export const caughtUp = (ctx: Ctx): string => (leftSome(ctx) ? 'Nothing outside your rules needs you today.' : "You're all caught up.")

/**
 * The greeting and its second line. A failed check never says "all caught up"; a quiet day says when it was checked.
 * `setupHidden`: the person hid the checklist, so day one asks for a question instead. `waiting`: the Approvals line's count.
 */
export function todayHead(ctx: Ctx, input: { kind: TodayKind; cards: number; now: number; d: Display; setupHidden: boolean; partOfDay: string; waiting: number; waitingReady: boolean }): TodayHead {
  const first = firstName(userName(ctx))
  if (input.kind === 'setup') return { greeting: `Welcome, ${first}.`, headline: input.setupHidden ? 'Start with a question.' : "Let's get your Inhouse agent ready.", sub: null }
  const greeting = `Good ${input.partOfDay}, ${first}.`
  if (input.kind === 'loading') return { greeting, headline: 'Loading your day.', sub: null }
  if (input.kind === 'error') return { greeting, headline: ' ', sub: null }
  if (input.kind === 'cards') return { greeting, headline: `${input.cards} ${input.cards === 1 ? 'thing needs' : 'things need'} you today.`, sub: null }
  const status = checkStatus(ctx)
  if (input.kind === 'check-failed' && status) {
    const c = calendarOf(input.now, input.d)
    const today = status.date === `${c.year}-${String(c.month).padStart(2, '0')}-${String(c.day).padStart(2, '0')}`
    const headline = status.cause === 'off' ? "Your store isn't being checked."
      : status.cause === 'notConnected' ? `${ctx.data.tools.details[STORE]?.name ?? 'Shopify'} isn't connected.`
        : status.cause === 'incomplete' ? "Some of your store wasn't checked."
          : today ? "Your store wasn't checked today." : "Your last check didn't finish."
    return { greeting, headline, sub: null }
  }
  if (input.kind === 'check-failed') return { greeting, headline: `${storeNameOf(ctx)} isn't connected.`, sub: null }
  const last = morningCheck(ctx)?.last
  const headline = caughtUp(ctx)
  if (!last) return { greeting, headline, sub: null }
  // "Nothing needs you" only from today's check that left nothing out, once Approvals' lists are read and nothing waits there.
  const today = daysBefore(last.at, input.now, input.d) === 0
  const nothing = today && !leftSome(ctx) && input.waitingReady && input.waiting === 0 ? ' Nothing needs you.' : ''
  return { greeting, headline, sub: today ? `Checked at ${fmtTime(last.at, input.d)}.${nothing}` : `Checked ${whenText(last.at, input.now, input.d)}.` }
}

/** Today's sample questions: the tools read now, the brand's local date, and a topic with a card today left out. */
export function todaySamples(ctx: Ctx, now: number, d: Display): SampleSet {
  return sampleQuestions({ tools: readingTools(ctx), dayIndex: dayIndexOf(calendarOf(now, d)), findingAreas: todayFindings(ctx).flatMap(p => areaOf(p) ?? []) })
}

/** A finding's facts as one line: its title, detail and amount ("A chargeback is due in 2 days. Order #1042 ... $189.00."). */
export function findingFacts(p: Pick<Problem, 'title' | 'sub' | 'costNote'>, amount: string | null): string {
  return [`${p.title.replace(/\.$/, '')}.`, p.sub.trim(), [amount, p.costNote.trim()].filter(Boolean).join(' ')].filter(Boolean).join(' ').replace(/([^.?!])$/, '$1.')
}

/** A question for a finding's area, for a card whose kind has no fixed question (an older item, Approvals' drafts). */
const areaQuestion = (area: string): string => area === 'Stock' ? 'Which products are affected, and what should we do first?'
  : area === 'Money' ? "What's behind it, and what should we check first?"
    : 'Which orders are affected, and what should we check first?'

/**
 * The one short question a card's Ask Inhouse puts in Today's composer: its kind's fixed question, else one for its
 * area. The card's facts go with it as the question's quote (`findingFacts`), so the field holds only the question.
 */
export const findingQuestion = (p: Pick<Problem, 'question' | 'area'>): string => p.question ?? areaQuestion(p.area)

/**
 * What "Ask Inhouse" sends at once about a finding (the phone's cards, the problem panel): the same question and quote
 * Today's composer sends. The message is the person's own words; the finding's title and detail go in the quote.
 */
export const askAboutFinding = (p: Pick<Problem, 'title' | 'sub' | 'question' | 'area' | 'costNote'>, amount: string | null): [question: string, opts: { quote: string }] =>
  [findingQuestion(p), { quote: findingFacts(p, amount) }]
