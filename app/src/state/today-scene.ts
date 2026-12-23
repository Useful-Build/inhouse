// Today with no finding cards: what the scenes list and the header's meter for each. Pure: the data, the clock and the
// page's kind come in. Which scene shows is state/today.ts `sceneOf`, from the page's own derive functions.
import type { PickCard } from '../../shared/contract/picks'
import { STARTERS, STARTER_TOOLS } from '../../shared/picks'
import type { TodayReceiptRow } from '../../shared/contract/today'
import { CHECK_TOOLS, PROBLEM_KINDS, unitOf, unitParts, type UnitKey } from '../../shared/contract/today-kinds'
import { daysBefore, fmtNearDay, type Display } from '../lib/format'
import type { Instant } from '../agent/types'
import type { Ctx } from './derive'
import { vendorTools } from './derive'
import { checkClock, toolName } from './today-day'
import { STORE } from './today'

// The scene names, `sceneOf`, the day's handled rows and the words helpers live in ./today.ts: the header reads them on Today's first load.
export { bandOfCard, chipText, handledToday, listWords, sceneOf, type HandledReason, type HandledRow, type SceneInput, type SceneName } from './today'

// ---------- the clear day ----------

/**
 * The clear day's "Worth a look": the check's own leads (a figure it read), never a starter question or a topic. The
 * sales change stays out while the figures beside it show the same change, so one page never words it twice.
 */
export const worthALook = (picks: { sets: readonly (readonly PickCard[])[] } | null, max = 2, salesShown = false): PickCard[] =>
  // Today's set first: it holds one question per tool, so the check's other leads wait in the sets after it.
  (picks?.sets ?? []).flat().filter(c => c.id.startsWith('lead:') && !(salesShown && c.id === 'lead:sales-change')).slice(0, max)

/** Days of stock at which the check makes a card of a product (the low stock kind's line). */
const LOW_STOCK_DAYS = 7
/**
 * A lead's line under it, and how close it is to that line when its fact says so in numbers: a product's days of stock.
 * The other leads' facts carry no one number to measure, so they get their line only.
 */
export function leadLine(c: Pick<PickCard, 'id' | 'fact' | 'question' | 'thresholdNote'>): { line: string; gauge: { share: number; text: string } | null } {
  const days = c.id === 'lead:sell-out-soon' ? Number(/\b(\d+) days of stock\b/.exec(c.fact)?.[1] ?? 0) : 0
  if (days > LOW_STOCK_DAYS) return { line: `I flag it at ${LOW_STOCK_DAYS} days.`, gauge: { share: LOW_STOCK_DAYS / days, text: `${days} days, at ${LOW_STOCK_DAYS}` } }
  return { line: c.thresholdNote ? `${c.thresholdNote}.` : c.question, gauge: null }
}

/** A receipt row, and whether the team's rules left out all the check found of its kind: the server says `notRead` of it, but it was read. */
export type ReceiptRow = TodayReceiptRow & { leftOut: boolean }
export const receiptRows = (receipt: readonly TodayReceiptRow[], leftOut: readonly { kind: string }[]): ReceiptRow[] =>
  receipt.map(r => ({ ...r, leftOut: r.state === 'notRead' && leftOut.some(l => l.kind === r.key) }))

/** One tool's part of the clear day's receipt. */
export interface ReceiptGroup { tool: string; rows: ReceiptRow[]; read: number; summary: string }
/** The receipt by tool, in the order the check's kinds list them. A tool none of whose checks were read is left to the skipped row. */
export function receiptGroups(receipt: readonly ReceiptRow[]): ReceiptGroup[] {
  const by = new Map<string, ReceiptRow[]>()
  for (const r of receipt) {
    const tool = PROBLEM_KINDS[r.key].tools[0]!
    by.set(tool, [...(by.get(tool) ?? []), r])
  }
  return [...by].flatMap(([tool, rows]) => {
    const count = (state: TodayReceiptRow['state']) => rows.filter(r => r.state === state && !r.leftOut).length
    const [clear, found, missed] = [count('clear'), count('found'), count('notRead')]
    const out = rows.filter(r => r.leftOut).length
    if (clear + found + out === 0) return []
    const parts = [clear > 0 ? `${clear} ${clear === 1 ? 'check' : 'checks'} passed` : '', found > 0 ? `${found} handled` : '', out > 0 ? `${out} left out by your rules` : '', missed > 0 ? `${missed} not read` : '']
    return [{ tool, rows, read: clear + found + out, summary: parts.filter(Boolean).join(', ') }]
  })
}

/** Why the figures' sales line says what it does: the same rounded change as the figure, and where it comes from. */
export function salesChange(total: number, previous: number): { up: boolean; percent: number; text: string; note: string } | null {
  if (previous <= 0) return null
  const percent = Math.round((Math.abs(total - previous) / previous) * 100)
  const up = total >= previous
  if (percent === 0) return { up, percent, text: 'Level with last week', note: 'Sales are level with last week, worked out from your Shopify orders.' }
  return { up, percent, text: `${up ? 'Up' : 'Down'} ${percent}% on last week`, note: `Sales are ${up ? 'up' : 'down'} ${percent}% on last week, worked out from your Shopify orders.` }
}

// ---------- a check running, or stopped ----------

/**
 * The tools a running or stopped check was made to leave out, as that run recorded them, never the setting as it is now.
 * Today's own `offTools` is the last finished run's; it stands in only when the server sends none with the run.
 */
const offFor = (ctx: Ctx, run: { offTools?: { tool: string }[] } | null | undefined): string[] => (run?.offTools ?? ctx.data.todayScene.offTools ?? []).map(t => t.tool)

/** The check an instant belongs to, as a short time: "11:30 AM" today, "yesterday", "Fri, Nov 13" further back. */
export const checkDay = (ctx: Ctx, at: Instant, now: number, d: Display): string => {
  const days = daysBefore(at, now, d)
  return days === 0 ? checkClock(ctx, at, d) : days === 1 ? 'yesterday' : fmtNearDay(at, now, d)
}

/** One tool of the running check: what it reads there and how far it is. */
export interface CheckingTool { tool: string; name: string; note: string; state: 'done' | 'reading' | 'waiting' | 'skipped' }
/**
 * The running check, a row per tool: the sources it reads, joined per tool, then the check's tools that can't be read
 * now. An admin reads why one is skipped; a member, who can fix it.
 */
export function checkingTools(ctx: Ctx, admin: boolean): CheckingTool[] {
  const sources = ctx.data.todayScene.progress?.sources ?? []
  const keys = [...new Set(sources.map(s => s.tool))]
  const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
  const read = keys.map((tool): CheckingTool => {
    const mine = sources.filter(s => s.tool === tool)
    const state = mine.every(s => s.state === 'done') ? 'done' : mine.every(s => s.state === 'waiting') ? 'waiting' : 'reading'
    const what = mine.map(s => lower(s.label)).join(', ')
    return { tool, name: toolName(ctx, tool), note: state === 'reading' ? `reading ${what}` : what, state }
  })
  // A tool switched off for this run isn't skipped: the run never meant to read it. Nor is a person's own connection:
  // the check reads the brand's only.
  const off = offFor(ctx, ctx.data.todayScene.progress)
  const skipped = vendorTools(ctx, 'brand').stopped.filter(t => (CHECK_TOOLS as readonly string[]).includes(t.vendor) && !keys.includes(t.vendor) && !off.includes(t.vendor)).map((t): CheckingTool => ({
    tool: t.vendor, name: t.name, state: 'skipped',
    note: t.paused ? 'Paused, skipped' : t.lost === 'down' ? "Isn't answering, skipped" : admin ? 'Sign-in expired, skipped' : 'Skipped, an admin needs to reconnect it',
  }))
  return [...read, ...skipped]
}

/** What a stopped check got to: the part that failed, the tools read in full or part before it, and those it never read. */
export interface StoppedAt { failed: { tool: string; text: string } | null; read: string[]; notRead: string[] }
/**
 * From the failed step and the areas read (`stoppedMeta`); null when the run recorded neither. The tools it never read
 * are the check's readable ones it didn't get to, the failed one included. One switched off for that run, or
 * a person's own connection, was never going to be read, so it isn't one of them.
 */
export function stoppedAt(ctx: Ctx): StoppedAt | null {
  const meta = ctx.data.todayScene.stoppedMeta
  if (!meta) return null
  // A key is a read unit (`shopify:orders` or another tool's unit), or a bare tool for a multi-area tool read as one.
  const stepOf = (g: string): { tool: string; area: string | null } | null => {
    const u = unitOf(g)
    if (u) return unitParts(u as UnitKey)
    return (CHECK_TOOLS as readonly string[]).includes(g) ? { tool: g, area: null } : null
  }
  const step = meta.failedStep === null ? null : stepOf(meta.failedStep)
  const read = [...new Set(meta.readAreas.flatMap(a => stepOf(a)?.tool ?? []))]
  if (step === null && read.length === 0) return null
  const off = offFor(ctx, meta)
  const readable = vendorTools(ctx, 'brand').readable.map(t => t.vendor).filter(v => !off.includes(v))
  const notRead = CHECK_TOOLS.filter(t => !read.includes(t) && (t === step?.tool || readable.includes(t)))
  return { failed: step && { tool: step.tool, text: step.area === null ? toolName(ctx, step.tool) : `${toolName(ctx, step.tool)}, while reading ${step.area}` }, read, notRead }
}

// ---------- checks paused ----------

/**
 * What still works while the store's checks are paused, one question per tool, at most three: the day's picks for the
 * tools other than the store (the check built them from the tools it could read), else each readable tool's first
 * starter question. Tools are named by vendor (`vendorTools`), as the picks name them, so a Stripe connected by address
 * counts. The store itself only when it can still be read (the check is off, not the connection).
 */
export function stillAsk(ctx: Ctx, opts: { withStore: boolean; max?: number }): { tool: string; question: string }[] {
  const max = opts.max ?? 3
  const reading = vendorTools(ctx).readable.map(t => t.vendor)
  // A tool paused or disconnected since the picks were made can't answer now, whatever the picks say.
  const ok = (tool: string | null): tool is string => tool !== null && reading.includes(tool) && (opts.withStore || tool !== STORE)
  const out: { tool: string; question: string }[] = []
  for (const c of (ctx.data.todayScene.picks?.sets ?? []).flat()) {
    if ((c.kind === 'lead' || c.kind === 'topic') && ok(c.tool) && !out.some(q => q.tool === c.tool)) out.push({ tool: c.tool, question: c.question })
  }
  if (out.length > 0) return out.slice(0, max)
  return STARTER_TOOLS.filter(ok).slice(0, max).map(tool => ({ tool, question: STARTERS[tool][0]!.question }))
}

// ---------- the header's meter ----------

/**
 * The header's right side for a scene (the board's figure, its note and the 52px ring): a figure, what it counts, and
 * the ring's share (0 to 1), tone and what sits inside it. Null for the load error, which shows none.
 */
export interface SceneMeter {
  big: string
  small: string
  share: number
  tone: 'brand' | 'success' | 'warning'
  inside: { kind: 'text'; text: string } | { kind: 'check' } | { kind: 'alert' }
  /** The ring's label for a screen reader. */
  label: string
}
export type MeterInput =
  | { scene: 'checking'; read: number; sources: number }
  /** `checks` null: no run in the window Today shows, so nothing was checked; `next` says when the next one runs. */
  | { scene: 'clear'; checks: number | null; next: string | null; leftOut?: boolean }
  | { scene: 'first'; done: number; steps: number }
  /** `tools`: how many the stopped check was to read, when it recorded how far it got. */
  | { scene: 'failed'; lastFull: string | null; read?: number; tools?: number }
  | { scene: 'paused'; off: boolean; store: string }
  /** All handled keeps the cards' own side (the money, the progress, the band dots). */
  | { scene: 'error' | 'loading' | 'handled' }

export function sceneMeter(i: MeterInput): SceneMeter | null {
  const frac = (n: number, of: number) => (of > 0 ? Math.min(1, Math.max(0, n / of)) : 0)
  const meter = (m: Omit<SceneMeter, 'label'>): SceneMeter => ({ ...m, label: `${m.big}, ${m.small}` })
  switch (i.scene) {
    case 'checking': return meter({ big: `${i.read} of ${i.sources}`, small: 'tools read', share: frac(i.read, i.sources), tone: 'brand', inside: { kind: 'text', text: `${Math.round(frac(i.read, i.sources) * 100)}%` } })
    case 'clear': return i.checks === null
      ? meter({ big: i.next ?? 'Not checked', small: i.next ? 'next check' : 'no recent check', share: 0, tone: 'brand', inside: { kind: 'text', text: '' } })
      : meter({ big: i.leftOut ? 'Checked' : 'All clear', small: `${i.checks} ${i.checks === 1 ? 'check' : 'checks'}, ${i.leftOut ? 'some left out' : 'nothing found'}`, share: 1, tone: 'success', inside: { kind: 'check' } })
    case 'first': return meter({ big: `${i.done} of ${i.steps}`, small: 'steps done', share: frac(i.done, i.steps), tone: 'brand', inside: { kind: 'text', text: `${i.done}/${i.steps}` } })
    // A third of the ring: the last full check is a day or more old, so the ring is neither empty nor near full.
    case 'failed': return i.tools ? meter({ big: `${i.read ?? 0} of ${i.tools}`, small: 'tools read', share: frac(i.read ?? 0, i.tools), tone: 'warning', inside: { kind: 'alert' } }) : meter({ big: i.lastFull ?? 'Not today', small: i.lastFull ? 'last full check' : 'the check stopped', share: 1 / 3, tone: 'warning', inside: { kind: 'alert' } })
    case 'paused': return meter({ big: i.off ? 'Off' : 'Paused', small: i.off ? 'the store check' : `checks need ${i.store}`, share: 0, tone: 'warning', inside: { kind: 'alert' } })
    case 'handled':
    case 'error':
    case 'loading': return null
  }
}
