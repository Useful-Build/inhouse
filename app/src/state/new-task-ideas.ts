// New Task's ideas: which card set the blank page deals (its label row and the line under its title), from the tools the
// agent reads now and the day's picks the morning check left on route 57. One answer for the card fan, the empty list of
// chats and anything else that offers the day's questions, so they never disagree. The texts are shared/picks.ts's.
import type { PickCard, Picks } from '../../shared/contract/picks'
import { STARTER_TOOLS, TOPICS, arrange, noToolsSet, starterSet, unreadableSet } from '../../shared/picks'
import { fmtDay } from '../lib/format'
import { chatTools, emptyToolsNote, listState, toolDetail, toolState, workInLine, type Ctx } from './derive'
import { display } from './display'

/** Which of the board's six states the page is in, plus `loading` while the tool list is read (empty card slots). */
export type IdeasKind = 'loading' | 'picks' | 'starter' | 'shopify' | 'none' | 'unreadable'

export interface Ideas {
  kind: IdeasKind
  /** The sets Shuffle deals in turn; the first is shown first. Empty while loading. */
  sets: PickCard[][]
  label: string
  note: string
  /** The line under the title: its words, a link to Tools, then the rest. Null makes no claim (loading, or the list is unknown). */
  sub: { lead: string; link: string; tail: string } | null
  /** Which tools' logos the open composer shows. */
  tools: 'all' | 'shopify' | 'none'
}

/** What the ideas are worked out from, so the rules can be tested without a store. */
export interface IdeasInput {
  /** The tool list's read: while loading nothing is known; when it failed, nothing is claimed. */
  list: 'loading' | 'ready' | 'error'
  /** The tools the agent reads now, as the composer lists them (keys and names, the store first). */
  readable: readonly { key: string; name: string }[]
  /** The no-readable-tools note (derive.ts `emptyToolsNote`): none connected, or connected and none readable. */
  empty: 'none' | 'unreadable' | null
  /** The first connected tool that can't be read, to fix first: its name, whether it is paused, and why. */
  fix: { tool: string; name: string; paused: boolean; fact: string } | null
  picks: Picks | null
}

const FOR_YOU = 'For you'
const NOTE_PICKS = 'Picked from your tools this week'
const NOTE_STORE = 'Picked from your store this week'
const NOTE_STARTER = 'Your own picks come after the first check'

/** What still works with no tool: for readable tools that have no starter questions, before their first check. */
const WITHOUT_TOOLS: readonly PickCard[] = arrange([TOPICS.brand, TOPICS.setup, TOPICS.returnsPolicy, TOPICS.description], null)

/** The board's states (HANDOFF-newtask §6), from the facts above. */
export function ideasOf(input: IdeasInput): Ideas {
  if (input.list === 'loading') return { kind: 'loading', sets: [], label: '', note: '', sub: null, tools: 'none' }
  if (input.empty === 'none') {
    return { kind: 'none', sets: [noToolsSet()], label: 'To get started', note: 'No tools needed for these', sub: { lead: 'No tools are connected yet. ', link: 'Connect tools', tail: '' }, tools: 'none' }
  }
  if (input.empty === 'unreadable') {
    const set = input.fix ? unreadableSet(input.fix) : [TOPICS.brand, TOPICS.returnsPolicy, TOPICS.description]
    return { kind: 'unreadable', sets: [set], label: 'While your tools are off', note: 'These work without them', sub: { lead: "I can't read any of your tools right now. ", link: 'Manage tools', tail: '' }, tools: 'none' }
  }
  const keys = input.readable.map(t => t.key)
  // The list failed, or none reads and the list is still unknown (Today holds cards but no tool came back): the
  // starter questions with no line under the title, rather than a claim about the tools.
  if (input.list === 'error' || keys.length === 0) {
    return { kind: 'starter', sets: input.picks?.sets ?? [starterSet(STARTER_TOOLS) ?? [...WITHOUT_TOOLS]], label: FOR_YOU, note: input.picks ? NOTE_PICKS : NOTE_STARTER, sub: null, tools: 'all' }
  }
  const w = workInLine(input.readable.map(t => t.name))
  const sub = { lead: w.lead, link: w.more, tail: w.tail }
  const storeOnly = keys.length === 1 && keys[0] === 'shopify'
  if (input.picks) return { kind: storeOnly ? 'shopify' : 'picks', sets: input.picks.sets, label: FOR_YOU, note: storeOnly ? NOTE_STORE : NOTE_PICKS, sub, tools: storeOnly ? 'shopify' : 'all' }
  return { kind: storeOnly ? 'shopify' : 'starter', sets: [starterSet(keys) ?? [...WITHOUT_TOOLS]], label: FOR_YOU, note: NOTE_STARTER, sub, tools: storeOnly ? 'shopify' : 'all' }
}

/** The facts `ideasOf` needs, read from the app's state. */
export function ideasInput(ctx: Ctx): IdeasInput {
  const tools = chatTools(ctx)
  const readable = tools.keys.map(key => ({ key, name: toolDetail(ctx.data, key).name }))
  const list = listState(ctx.data, 'tools')
  const note = readable.length === 0 ? emptyToolsNote(ctx.data, tools.connected) : null
  let fix: IdeasInput['fix'] = null
  if (note?.kind === 'unreadable') {
    for (const key of ctx.data.tools.connected) {
      const state = toolState(ctx, key)
      const since = ctx.data.tools.connection[key]?.since
      if (state === 'disconnected' && since) { fix = { tool: key, name: toolDetail(ctx.data, key).name, paused: false, fact: `The login expired on ${fmtDay(since, display())}.` }; break }
      if (state === 'paused') { fix = { tool: key, name: toolDetail(ctx.data, key).name, paused: true, fact: 'An Admin paused it in Tools.' }; break }
    }
  }
  return { list: list === 'loading' ? 'loading' : list === 'error' ? 'error' : 'ready', readable, empty: note?.kind ?? null, fix, picks: ctx.data.todayScene.picks }
}

export const newTaskIdeas = (ctx: Ctx): Ideas => ideasOf(ideasInput(ctx))

/**
 * A set's cards that ask a question (not a routine, a connect or a fix), strongest first: `arrange` read backwards
 * (the middle card, then leftward from it, then the rest to its right; a routine, last, is left out).
 */
export function questionsOf(set: readonly PickCard[]): PickCard[] {
  const n = set.at(-1)?.kind === 'routine' ? set.length - 1 : set.length
  const centre = Math.floor(n / 2)
  const order = [...Array.from({ length: centre + 1 }, (_, i) => centre - i), ...Array.from({ length: n - centre - 1 }, (_, i) => centre + 1 + i)]
  return order.map(i => set[i]!).filter(c => c.kind === 'lead' || c.kind === 'topic')
}
