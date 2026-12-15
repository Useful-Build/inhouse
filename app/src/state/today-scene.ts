// Today with no finding cards: what the scenes list and the header's meter for each. Pure: the data, the clock and the
// page's kind come in. Which scene shows is state/today.ts `sceneOf`, from the page's own derive functions.
import type { Problem } from '../agent/types'
import type { PickCard } from '../../shared/contract/picks'
import type { Band } from '../../shared/contract/problem'
import { STARTERS, STARTER_TOOLS } from '../../shared/picks'
import { bandOf } from '../../shared/today-cards'
import type { Ctx } from './derive'
import { vendorTools } from './derive'
import type { HandledReason } from './today'
import { STORE } from './today'

// The scene names, `sceneOf` and the day's handled rows live in ./today.ts: the header reads them on Today's first load.
export { handledToday, sceneOf, type HandledReason, type HandledRow, type SceneInput, type SceneName } from './today'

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
  | { scene: 'clear'; checks: number | null; next: string | null }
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
    case 'clear': return i.checks === null
      ? meter({ big: i.next ?? 'Not checked', small: i.next ? 'next check' : 'no recent check', share: 0, tone: 'brand', inside: { kind: 'text', text: '' } })
      : meter({ big: 'All clear', small: `${i.checks} ${i.checks === 1 ? 'check' : 'checks'}, nothing found`, share: 1, tone: 'success', inside: { kind: 'check' } })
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
