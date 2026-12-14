// Today with no finding cards: which scene the page shows, and what the scenes list. Pure: the data, the clock and the
// page's kind come in. The page's own derive functions (state/today.ts `todayKind`, `checkStatus`, `storeDisconnected`)
// decide the kind; this only names the scene for it.
import type { Instant, Problem } from '../agent/types'
import type { PickCard } from '../../shared/contract/picks'
import type { Band } from '../../shared/contract/problem'
import type { TodayAsideReason } from '../../shared/contract/today'
import { STARTERS, STARTER_TOOLS } from '../../shared/picks'
import { bandOf } from '../../shared/today-cards'
import { daysBefore, type Display } from '../lib/format'
import type { Ctx } from './derive'
import { hasDraft, readingTools } from './derive'
import type { CheckCause, TodayKind } from './today'
import { statusOf, STORE } from './today'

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
}

/**
 * The scene for a Today with no finding cards; null when it has cards (the ring shows them). A list that failed is the
 * error whatever else is known. A running check comes before day one and a stopped check, since it is what will change
 * them. A check that read only part of the store and found nothing is a stopped check, never a clear day.
 */
export function sceneOf(i: SceneInput): SceneName | null {
  if (i.kind === 'cards') return null
  if (i.kind === 'error') return 'error'
  if (i.checking) return 'checking'
  if (i.kind === 'loading') return 'loading'
  if (i.kind === 'setup') return 'first'
  if (i.kind === 'check-failed') return i.cause === 'notConnected' || i.cause === 'off' || i.cause === null ? 'paused' : 'failed'
  return i.handled > 0 ? 'handled' : 'clear'
}

// ---------- all handled ----------

export type HandledReason = TodayAsideReason
export interface HandledRow { item: Problem; reason: HandledReason; at: Instant }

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
    if (isTodayReason(reason)) rows.push({ item, reason, at: mine?.at ?? aside.at })
  }
  for (const p of ctx.data.problems) {
    const rec = local[p.id]
    // Only Today's own cards, as todayFindings shows them: never an Approvals draft or a status card.
    if (seen.has(p.id) || hasDraft(p) || statusOf(p) !== null || !rec || !isTodayReason(rec.reason) || daysBefore(rec.at, now, d) !== 0) continue
    rows.push({ item: p, reason: rec.reason, at: rec.at })
  }
  return rows
}

/** How many of each: Done, Back tomorrow, Not a problem. */
export function tallies(reasons: readonly HandledReason[]): Record<HandledReason, number> {
  const out: Record<HandledReason, number> = { done: 0, snoozed: 0, dismissed: 0 }
  for (const r of reasons) out[r] += 1
  return out
}

// ---------- the clear day ----------

/** The clear day's "Worth a look": the check's own leads (a figure it read), never a starter question or a topic. */
export const worthALook = (picks: { sets: readonly (readonly PickCard[])[] } | null, max = 2): PickCard[] =>
  (picks?.sets[0] ?? []).filter(c => c.id.startsWith('lead:')).slice(0, max)

// ---------- checks paused ----------

/**
 * What still works while the store's checks are paused, one question per tool, at most three: the day's picks for the
 * tools other than the store (the check built them from the tools it could read), else each readable tool's first
 * starter question. The store itself only when it can still be read (the check is off, not the connection).
 */
export function stillAsk(ctx: Ctx, opts: { withStore: boolean; max?: number }): { tool: string; question: string }[] {
  const max = opts.max ?? 3
  const reading = readingTools(ctx)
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
  | { scene: 'clear'; checks: number }
  | { scene: 'handled'; handled: number; total: number }
  | { scene: 'first'; done: number; steps: number }
  | { scene: 'failed'; lastFull: string | null }
  | { scene: 'paused'; off: boolean; store: string }
  | { scene: 'error' | 'loading' }

export function sceneMeter(i: MeterInput): SceneMeter | null {
  const frac = (n: number, of: number) => (of > 0 ? Math.min(1, Math.max(0, n / of)) : 0)
  const meter = (m: Omit<SceneMeter, 'label'>): SceneMeter => ({ ...m, label: `${m.big}, ${m.small}` })
  switch (i.scene) {
    case 'checking': return meter({ big: `${i.read} of ${i.sources}`, small: 'sources read', share: frac(i.read, i.sources), tone: 'brand', inside: { kind: 'text', text: `${Math.round(frac(i.read, i.sources) * 100)}%` } })
    case 'clear': return meter({ big: 'All clear', small: `${i.checks} ${i.checks === 1 ? 'check' : 'checks'}, nothing found`, share: 1, tone: 'success', inside: { kind: 'check' } })
    case 'handled': return meter({ big: `${i.handled} of ${i.total}`, small: 'handled today', share: frac(i.handled, i.total), tone: 'brand', inside: { kind: 'text', text: `${i.handled}/${i.total}` } })
    case 'first': return meter({ big: `${i.done} of ${i.steps}`, small: 'steps done', share: frac(i.done, i.steps), tone: 'brand', inside: { kind: 'text', text: `${i.done}/${i.steps}` } })
    // A third of the ring: the last full check is a day or more old, so the ring is neither empty nor near full.
    case 'failed': return meter({ big: i.lastFull ?? 'Not today', small: i.lastFull ? 'last full check' : 'the check stopped', share: 1 / 3, tone: 'warning', inside: { kind: 'alert' } })
    case 'paused': return meter({ big: i.off ? 'Off' : 'Paused', small: i.off ? 'the store check' : `checks need ${i.store}`, share: 0, tone: 'warning', inside: { kind: 'alert' } })
    case 'error':
    case 'loading': return null
  }
}

/** A card's band, as served, or from its severity and area (Approvals' drafts and older items carry none). */
export const bandOfCard = (p: Pick<Problem, 'band' | 'sev' | 'area'>): Band => p.band ?? bandOf(p)

/** A list read in UI copy: "Stripe", "Stripe and Klaviyo", "Stripe, Klaviyo and Slack" (no Oxford comma). */
export function listWords(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? ''
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

/** A board-length chip: the question cut at a word under `max` characters, with an ellipsis. */
export function chipText(text: string, max = 46): string {
  if (text.length <= max) return text
  const cut = text.slice(0, max - 1)
  const at = cut.lastIndexOf(' ')
  return `${(at > max / 2 ? cut.slice(0, at) : cut).replace(/[\s,.;:]+$/, '')}…`
}
