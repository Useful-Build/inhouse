// Today across the day, for the desktop page: the store check's times (the header's dots and line, the clock a card
// names), the tools it couldn't read, and the day's cards as To do and Handled today. Pure: the data, the clock and what
// the person did on this visit come in (the visit itself is today-visit.ts).
import { adminNames, askAdmins } from '@/lib/admins'
import type { Instant, Problem } from '../agent/types'
import { calendarOf, daysBefore, fmtClock, fmtTime, type Display } from '../lib/format'
import type { AddCheckRule } from '../../shared/contract/check-rules'
import type { TodayFixed, TodaySkippedTool } from '../../shared/contract/today'
import { SKIP } from '../../shared/today-cards'
import type { Ctx } from './derive'
import { vendorTools } from './derive'
import {
  BAND_ORDER, bandOfCard, checkStatus, handledToday, listWords, morningCheck, nextText, STORE, todayCards, whenText,
  type HandledReason, type HandledRow,
} from './today'

// ---------- the check's times ----------

/** How long after a scheduled time a check's start, end or find still counts as that time's. */
const SLOT_MINUTES = 30

const minutesOf = (t: { hour: number; minute: number }) => t.hour * 60 + t.minute
const slotsOf = (ctx: Ctx) => {
  const r = morningCheck(ctx)
  return r === undefined ? [] : r.times ?? [r.time]
}
/** The scheduled time an instant belongs to, or null for a Run now (or a schedule changed since). */
function slotOf(ctx: Ctx, at: Instant, d: Display) {
  const m = minutesOf(calendarOf(at, d))
  return slotsOf(ctx).findLast(t => m >= minutesOf(t) && m - minutesOf(t) <= SLOT_MINUTES) ?? null
}
/** A check's clock as people know it ("2:00 PM", its scheduled time, though it ended at 2:03), else the instant's own. */
export function checkClock(ctx: Ctx, at: Instant, d: Display): string {
  const slot = slotOf(ctx, at, d)
  return slot === null ? fmtTime(at, d) : fmtClock(slot, d)
}
/** Whole minutes from a check's scheduled time to `at` (how far in it stopped), or null when it had none. */
export function minutesIn(ctx: Ctx, at: Instant, d: Display): number | null {
  const slot = slotOf(ctx, at, d)
  return slot === null ? null : minutesOf(calendarOf(at, d)) - minutesOf(slot)
}

/** When the check last ran and runs next: route 57's times, else the routine's own (an older server, the demo). */
export function checkTimes(ctx: Ctx): { last: Instant | null; next: Instant | null } {
  const { lastAt, nextAt } = ctx.data.todayCheck
  if (lastAt !== null || nextAt !== null) return { last: lastAt, next: nextAt }
  const r = morningCheck(ctx)
  return { last: r?.last?.at ?? null, next: r?.next ?? null }
}

/**
 * Today's latest scheduled time that passed under `within` ms ago with no check ended since, else null. By the wall clock,
 * to the minute; a day the check doesn't run gives one too, and reading for it does no harm.
 */
export function dueLately(ctx: Ctx, now: number, d: Display, within: number): number | null {
  const minute = minutesOf(calendarOf(now, d))
  const ago = Math.min(...slotsOf(ctx).map(t => (minute - minutesOf(t) + 1440) % 1440))
  const at = Math.floor(now / 60_000 - ago) * 60_000
  const { last } = checkTimes(ctx)
  return now - at < within && (last === null || last.ms < at) ? at : null
}

/** "Checked 2:00 PM. Next at 6:00 PM.", or null when it has never run. */
export function checkedLine(ctx: Ctx, now: number, d: Display): string | null {
  const { last, next } = checkTimes(ctx)
  if (last === null) return null
  const when = daysBefore(last, now, d) === 0 ? checkClock(ctx, last, d) : whenText(last, now, d)
  return `Checked ${when}.${next !== null && next.ms > now ? ` Next ${nextText(next, now, d)}.` : ''}`
}

/** "The 3:12 PM check started. Usually done in about 3 minutes." while a check runs, else null. */
export function checkingLine(ctx: Ctx, d: Display): string | null {
  const p = ctx.data.todayScene.progress
  if (p === null) return null
  return `The ${checkClock(ctx, p.startedAt, d)} check started. Usually done in about 3 minutes.`
}

/** One of the day's checks in the header's row of dots. */
export interface CheckDot { time: string; state: 'run' | 'running' | 'stopped' | 'next' }
/**
 * A dot per check of the day. Run: a check ended at or after its time (which of several earlier ones ran isn't served).
 * A time still to come shows only when today has a check left, so a weekend's single check is one dot.
 */
export function checkDots(ctx: Ctx, now: number, d: Display): CheckDot[] {
  const { last, next } = checkTimes(ctx)
  const ran = last !== null && daysBefore(last, now, d) === 0 ? minutesOf(calendarOf(last, d)) : -1
  const moreToday = next !== null && next.ms > now && daysBefore(next, now, d) === 0
  const nextAt = moreToday ? minutesOf(calendarOf(next, d)) : null
  const started = ctx.data.todayScene.progress?.startedAt
  const running = started ? slotOf(ctx, started, d) : null
  const status = checkStatus(ctx)
  const stopped = status?.cause === 'failed' && daysBefore(status.problem.draftedAt, now, d) === 0 ? slotOf(ctx, status.problem.draftedAt, d) : null
  return slotsOf(ctx).flatMap((t): CheckDot[] => {
    const at = minutesOf(t)
    const time = fmtClock(t, d)
    if (t === running) return [{ time, state: 'running' }]
    if (t === stopped) return [{ time, state: 'stopped' }]
    if (at <= ran) return [{ time, state: 'run' }]
    return nextAt !== null && at >= nextAt ? [{ time, state: 'next' }] : []
  })
}

/** A card's freshness mark: moved to Now by a later check, or first found by one. One or none. */
export function freshnessOf(ctx: Ctx, id: string, d: Display): { kind: 'new' | 'up'; time: string } | null {
  const { lastAt, newAt, escalatedIds } = ctx.data.todayCheck
  // The server says that it moved, not which check moved it: the last one is the check whose word the card shows.
  if (escalatedIds.includes(id) && lastAt !== null) return { kind: 'up', time: checkClock(ctx, lastAt, d) }
  const found = Object.hasOwn(newAt, id) ? newAt[id]! : null
  return found === null ? null : { kind: 'new', time: checkClock(ctx, found, d) }
}

// ---------- the tools a check couldn't read ----------

/** What each tool's checks are about, for "so email checks were skipped". Fixed words: the server's note lists its areas. */
const CHECKS_OF: Record<string, string> = {
  stripe: 'payment', shopify: 'store', klaviyo: 'email', gorgias: 'support', slack: 'Slack', shipbob: 'shipping', loopreturns: 'return', triplewhale: 'ad',
}
/** The check's tools whose key isn't their name: a tool the person's list doesn't hold still reads as people write it. */
const NAMES: Record<string, string> = { shipbob: 'ShipBob', loopreturns: 'Loop', triplewhale: 'Triple Whale' }

/**
 * A tool's name by its vendor key: as this brand's Tools names it, whichever way it's connected. The brand's own
 * connection before a person's: the check reads the brand's, so its rows carry that name.
 */
export function toolName(ctx: Ctx, key: string): string {
  const { details } = ctx.data.tools
  const by = Object.values(details).filter(t => t.connection?.logo === key)
  const own = details[key] ?? by.find(t => t.connection?.personal !== true) ?? by[0]
  return own?.name ?? NAMES[key] ?? key.charAt(0).toUpperCase() + key.slice(1)
}

/**
 * The tools an Admin had switched off for the shown check, for its receipt ("Stripe: off for this check"): those the
 * brand still has connected, since one removed since has nothing left to say. A person's own connection doesn't count:
 * the check never read it, and the routine's sheet has no row to switch it back on.
 */
export function offTools(ctx: Ctx): { tool: string; name: string }[] {
  const { readable, stopped } = vendorTools(ctx, 'brand')
  const connected = new Set([...readable, ...stopped].map(t => t.vendor))
  return (ctx.data.todayScene.offTools ?? []).filter(t => connected.has(t.tool)).map(t => ({ tool: t.tool, name: toolName(ctx, t.tool) }))
}

/** Every tool the shown check couldn't read at all; from an older server, the one it names with its status card. */
export function skippedTools(ctx: Ctx): TodaySkippedTool[] {
  const { skippedTools: list, skippedTool: one } = ctx.data.todayScene
  if (list !== undefined) return list
  const status = checkStatus(ctx)
  if (one === null || status?.cause !== 'incomplete') return []
  return [{ tool: one, name: toolName(ctx, one), reason: SKIP.notRead, areaNote: '', at: morningCheck(ctx)?.last?.at ?? status.problem.draftedAt }]
}

export type NoticeFix = { kind: 'run'; label: string } | { kind: 'tools'; label: string } | { kind: 'tool'; key: string; label: string }
/** One row about tools the check couldn't read: their logos' keys, what happened and, for an admin, the way to fix it. */
export interface ToolNotice { tools: string[]; text: string; fix: NoticeFix | null }

/**
 * The problem-tool rows, at most one per reason: tools that need reconnecting, paused ones, then the ones that only
 * weren't read. An admin gets the fix; a member is told what happened and who can fix it. What a tool needs is its
 * connection's state now, which Tools shows too, never the check's reason: a login that ended for the check may have been
 * renewed since, and then there is nothing to reconnect. The brand's connection, never a person's own: the check skipped
 * the brand's.
 */
export function toolNotices(ctx: Ctx, d: Display, admin: boolean): ToolNotice[] {
  const stopped = vendorTools(ctx, 'brand').stopped
  const groups: Record<'lost' | 'paused' | 'failed', TodaySkippedTool[]> = { lost: [], paused: [], failed: [] }
  for (const t of skippedTools(ctx)) {
    const now = stopped.find(s => s.vendor === t.tool)
    groups[now?.lost === 'login' || now?.lost === 'key' ? 'lost' : now?.paused ? 'paused' : 'failed'].push(t)
  }
  const routine = morningCheck(ctx)
  const canRun = admin && routine !== undefined && routine.canManage !== false
  return (['lost', 'paused', 'failed'] as const).flatMap((why): ToolNotice[] => {
    const list = groups[why]
    const [first] = list
    if (first === undefined) return []
    const many = list.length > 1
    const names = listWords(list.map(t => t.name))
    const at = checkClock(ctx, first.at, d)
    const known = list.map(t => CHECKS_OF[t.tool])
    const checks = known.every(w => w !== undefined) ? listWords(known) : many ? 'their' : 'its'
    const skipped = `so ${checks} checks were skipped at ${at}.`
    const wasnt = `${names} ${many ? "weren't" : "wasn't"} read at ${at}`
    const key = stopped.find(s => s.vendor === first.tool)?.key ?? first.tool
    const open = (verb: string): NoticeFix => (many || !ctx.data.tools.details[key] ? { kind: 'tools', label: 'Open Connectors' } : { kind: 'tool', key, label: `${verb} ${first.name}` })
    const of = { tools: list.map(t => t.tool) }
    if (why === 'lost') {
      return [admin
        ? { ...of, text: `${names} ${many ? 'need' : 'needs'} reconnecting, ${skipped}`, fix: open('Reconnect') }
        : { ...of, text: `${wasnt}. ${askAdmins(adminNames(ctx.data.people.members), `reconnect ${many ? 'them' : first.name}`)}`, fix: null }]
    }
    if (why === 'paused') return [{ ...of, text: `${names} ${many ? 'are' : 'is'} paused, ${skipped}`, fix: admin ? open('Open') : null }]
    return [{ ...of, text: `${wasnt}, so ${checks} checks were skipped.`, fix: canRun ? { kind: 'run', label: 'Check again' } : null }]
  })
}

/**
 * Whether the tools' own rows already say everything the amber line would: the check couldn't read some areas, and each
 * is one of a tool it couldn't read at all. The status card's title names them, another tool's area after the tool's
 * name ("Klaviyo flows") and the store's bare ("refunds"). A title that reads any other way keeps the line.
 */
export function toolRowsSayIt(ctx: Ctx): boolean {
  const status = checkStatus(ctx)
  const areas = status?.cause === 'incomplete' ? /couldn't read everything: ([^.]+)$/.exec(status.problem.title)?.[1] : undefined
  if (areas === undefined) return false
  const skipped = skippedTools(ctx)
  return areas.split(', ').every(a => skipped.some(t => a === t.name || a.startsWith(`${t.name} `) || (t.tool === STORE && /^[a-z]/.test(a))))
}

/**
 * Whether the check is incomplete only because whole tools went unread while it read others in full: the clear day then
 * says so in its first row. Never when the store itself went unread.
 */
export function clearButSkipped(ctx: Ctx): boolean {
  const skipped = skippedTools(ctx)
  return skipped.length > 0 && !skipped.some(t => t.tool === STORE) && (ctx.data.todayScene.receipt ?? []).some(r => r.state === 'clear')
}

// ---------- To do and Handled today ----------

/**
 * How a card was handled, as Handled today shows it: set aside, asked about (saved as done, with its task kept here), or
 * its fix finished (`closed`: what that came to is the server's line alone, since orders put on hold count as done too).
 */
export type HandledState = HandledReason | 'asked' | 'closed'
export const STATE_WORD: Record<HandledState, string> = { done: 'Done', snoozed: 'Back tomorrow', dismissed: 'Not a problem', asked: 'Asked Inhouse', closed: 'Closed' }
export interface HandledCard extends HandledRow {
  state: HandledState
  /** The task an Ask Inhouse or this person's fix started. */
  chatId: string | null
  /** A finished fix's counted line. It is over, so the card can't be brought back. */
  result?: TodayFixed['result']
  /** On a card brought back: the rule that went with it, which its Redo saves again. */
  rule?: SavedRule
}
/** A rule saved with a card's Not a problem. `added`: that press made it, so its Undo takes the rule back too. `said`: what it was made from. */
export interface SavedRule { id: string; added: boolean; said: AddCheckRule }
/** The cards asked about in this browser: the task each started, by the card's id. */
export type AskedCards = Readonly<Record<string, { chatId: string; by: string; atMs: number }>>

export interface DayCards {
  /** Still to do, in the ring's order. */
  live: Problem[]
  /** Handled today, newest first. */
  handled: HandledCard[]
}

const NO_MONEY = { minor: 0, currency: 'USD' }
/**
 * A finished fix as a card: what the problem said about itself (its detail, facts, number and clock) is over. Its card may
 * have left the check's list, or be to do again, so it goes by an id of its own.
 */
const finishedCard = (f: TodayFixed, card: Problem | undefined): Problem => {
  const { due: _due, ...rest } = card ?? {
    sev: '', area: '', title: f.name, logos: [], next: '', doneText: '', found: [], sources: [], draftedAt: f.closedAt, draft: { title: '', lines: [], cta: '' },
  }
  return { ...rest, id: `fixed_${f.kind}_${f.closedAt.ms}`, next: f.result.line, sub: '', facts: [], cost: NO_MONEY, costNote: '', headline: null }
}

/**
 * The day's cards. `back`: the rows brought back on this visit. One still listed exactly as it was when it was brought
 * back is to do (the demo's sample rows; the product drops it from the list itself).
 */
export function dayCards(ctx: Ctx, now: number, d: Display, back: Readonly<Record<string, HandledRow>>, asked: AskedCards): DayCards {
  const listed = todayCards(ctx).live
  const ids = new Set(listed.map(p => p.id))
  const returned: Problem[] = []
  const handled: HandledCard[] = []
  for (const row of handledToday(ctx, now, d)) {
    const { id } = row.item
    if (ids.has(id)) continue
    if (back[id]?.at.ms === row.at.ms) { returned.push(row.item); continue }
    const ask = Object.hasOwn(asked, id) ? asked[id]! : null
    // Pre-flag records rely on the local task. A later explicit Done supersedes it.
    const mine = ask !== null && row.reason === 'done' && row.asked !== false && row.by === ask.by && row.by === ctx.data.meta.currentUser.id
    handled.push({ ...row, state: row.asked || mine ? 'asked' : row.reason, chatId: mine ? ask.chatId : null })
  }
  for (const f of ctx.data.todayFixes.closed) {
    const card = ctx.data.problems.find(p => p.id === f.cardId)
    // Yesterday's stays only while it still covers a listed card, which would otherwise be on Today nowhere.
    if (!card && daysBefore(f.closedAt, now, d) !== 0) continue
    handled.push({ item: finishedCard(f, card), reason: 'done', state: 'closed', at: f.closedAt, by: f.by, chatId: f.taskId, result: f.result })
  }
  const all = [...listed, ...returned]
  return {
    live: returned.length === 0 ? listed : BAND_ORDER.flatMap(b => all.filter(p => bandOfCard(p) === b)),
    handled: handled.sort((a, b) => b.at.ms - a.at.ms),
  }
}
