// New Task's ideas: which card set the blank page deals (its label row and the line under its title), from the tools the
// agent reads now and the day's picks the morning check left on route 57. One answer for the card fan, the empty list of
// chats and anything else that offers the day's questions, so they never disagree. The cards themselves are built in
// new-task-sets.ts, which loads with the fan, not with Today: this file holds only what the page around them needs, and
// imports nothing from shared/picks.ts but its types, as its question tables would come into Today's first load with it.
import type { PickCard, Picks } from '../../shared/contract/picks'
import type { CustomTool } from '../../shared/picks'
import { fmtDay } from '../lib/format'
import { routineReadable } from '../../shared/routine-tools'
import { chatTools, emptyToolsNote, listState, vendorTools, workInLine, type Ctx, type StoppedTool } from './derive'
import { display } from './display'

/** Which of the board's six states the page is in, plus `loading` while the tool list is read (empty card slots). */
export type IdeasKind = 'loading' | 'picks' | 'starter' | 'shopify' | 'none' | 'unreadable'

/** Where the cards come from (new-task-sets.ts `setsOf` deals them). */
export type Deal =
  | { from: 'nothing' }
  | { from: 'no-tools' }
  | { from: 'unreadable'; fix: IdeasInput['fix'] }
  | { from: 'picks'; sets: readonly (readonly PickCard[])[] }
  /**
   * The starter questions of these tools; null for every tool that has them (nothing is known about the tools). `custom`:
   * the readable tools connected by address, each asked about from its saved name and about line.
   */
  | { from: 'starter'; tools: readonly string[] | null; custom: readonly CustomTool[] }

export interface Ideas {
  kind: IdeasKind
  deal: Deal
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
  /**
   * The tools the agent reads now, by vendor (derive.ts `vendorTools`: the key the picks and starter questions name, so a
   * Stripe connected by address is `stripe`), with their names, the store first.
   */
  readable: readonly { key: string; name: string }[]
  /** The readable tools connected by address, by the same key, with the about line an Admin saved for each. */
  custom: readonly CustomTool[]
  /** The no-readable-tools note (derive.ts `emptyToolsNote`): none connected, or connected and none readable. */
  empty: 'none' | 'unreadable' | null
  /** The first connected tool that can't be read, to fix first: its name, whether it is paused, and why. */
  fix: { tool: string; name: string; paused: boolean; fact: string } | null
  picks: Picks | null
}

const FOR_YOU = 'For you'
const NOTE_PICKS = 'Picked from your tools this week'
const NOTE_STORE = 'Picked from your store this week'
const NOTE_STORE_STARTER = 'Questions for your store'
const NOTE_STARTER = 'Your own picks come after the first check'

/**
 * The day's sets that still fit the tools: the picks were made at the morning check, and a tool paused, disconnected or
 * removed since must not keep its cards. Every card naming a tool needs that tool readable now, and a routine needs all
 * the tools it reads. A connect or fix card never sits beside readable tools, and with the store alone a set showing its
 * logo on two cards is the old shape (Shopify alone shows topics), so it is left out too.
 */
function fitting(picks: Picks | null, readable: readonly string[], storeOnly: boolean): readonly (readonly PickCard[])[] {
  return (picks?.sets ?? []).filter(set => set.length > 0
    && set.every(c => c.kind !== 'connect' && c.kind !== 'fix' && (c.tool === null || readable.includes(c.tool)) && (c.also === undefined || readable.includes(c.also))
      && (c.kind !== 'routine' || routineReadable(c.id, readable)))
    && (!storeOnly || set.filter(c => c.kind === 'lead').length < 2))
}

/** Whether a set is mostly the check's own finds: at least two cards from its leads, the rest starter questions. */
const fromLeads = (set: readonly PickCard[] | undefined): boolean => (set ?? []).filter(c => c.id.startsWith('lead:')).length >= 2

/** The board's states (HANDOFF-newtask §6), from the facts above. */
export function ideasOf(input: IdeasInput): Ideas {
  if (input.list === 'loading') return { kind: 'loading', deal: { from: 'nothing' }, label: '', note: '', sub: null, tools: 'none' }
  if (input.empty === 'none') {
    return { kind: 'none', deal: { from: 'no-tools' }, label: 'To get started', note: 'No tools needed for these', sub: { lead: 'No tools are connected yet. ', link: 'Connect tools', tail: '' }, tools: 'none' }
  }
  if (input.empty === 'unreadable') {
    return { kind: 'unreadable', deal: { from: 'unreadable', fix: input.fix }, label: 'While your tools are off', note: 'These work without them', sub: { lead: "I can't read any of your tools right now. ", link: 'Manage tools', tail: '' }, tools: 'none' }
  }
  const keys = input.readable.map(t => t.key)
  // The list failed, or none reads and the list is still unknown (Today holds cards but no tool came back): the
  // starter questions with no line under the title, rather than a claim about the tools.
  if (input.list === 'error' || keys.length === 0) {
    const held = (input.picks?.sets ?? []).filter(set => set.length > 0)
    const deal: Deal = held.length > 0 ? { from: 'picks', sets: held } : { from: 'starter', tools: null, custom: [] }
    return { kind: 'starter', deal, label: FOR_YOU, note: held.length > 0 ? NOTE_PICKS : NOTE_STARTER, sub: null, tools: 'all' }
  }
  const w = workInLine(input.readable.map(t => t.name))
  const sub = { lead: w.lead, link: w.more, tail: w.tail }
  const storeOnly = keys.length === 1 && keys[0] === 'shopify'
  const sets = fitting(input.picks, keys, storeOnly)
  // The store's note claims its picks only when the check found them: a set the starter questions mostly fill says so.
  const note = storeOnly ? (fromLeads(sets[0]) ? NOTE_STORE : NOTE_STORE_STARTER) : NOTE_PICKS
  if (sets.length > 0) return { kind: storeOnly ? 'shopify' : 'picks', deal: { from: 'picks', sets }, label: FOR_YOU, note, sub, tools: storeOnly ? 'shopify' : 'all' }
  return { kind: storeOnly ? 'shopify' : 'starter', deal: { from: 'starter', tools: keys, custom: input.custom }, label: FOR_YOU, note: NOTE_STARTER, sub, tools: storeOnly ? 'shopify' : 'all' }
}

/** Why a stopped tool can't be read, for its fix card. */
function fixFact(ctx: Ctx, t: StoppedTool): string {
  if (t.paused) return 'An Admin paused it in Connectors.'
  const since = ctx.data.tools.connection[t.key]?.since
  if (since) return `The login expired on ${fmtDay(since, display())}.`
  return t.lost === 'key' ? 'Its key was refused.' : t.lost === 'down' ? "Its tools can't be read right now." : 'Its login ended.'
}

/** The facts `ideasOf` needs, read from the app's state. */
const NAMED_STARTERS = new Set(['shopify', 'stripe', 'klaviyo', 'gorgias', 'shipbob', 'loopreturns', 'triplewhale', 'slack'])

export function ideasInput(ctx: Ctx): IdeasInput {
  const tools = vendorTools(ctx)
  const readable = tools.readable.map(t => ({ key: t.vendor, name: t.name }))
  // A tool connected by address keeps its about line as its description (the server's picks read the same line), so its
  // starter question is there before the first check too. Tools with their own starter tables stay out of `custom`.
  const custom = tools.readable.flatMap(t => {
    const d = ctx.data.tools.details[t.key]
    return d?.connection === undefined || NAMED_STARTERS.has(t.vendor) ? [] : [{ tool: t.vendor, name: t.name, about: d.desc }]
  })
  const list = listState(ctx.data, 'tools')
  const note = readable.length === 0 ? emptyToolsNote(ctx.data, chatTools(ctx).connected) : null
  // The fix opens the tool's own page, so it keeps the tool's key (a connection's `mcp:<slug>`).
  const first = note?.kind === 'unreadable' ? tools.stopped[0] : undefined
  const fix: IdeasInput['fix'] = first ? { tool: first.key, name: first.name, paused: first.paused, fact: fixFact(ctx, first) } : null
  return { list: list === 'loading' ? 'loading' : list === 'error' ? 'error' : 'ready', readable, custom, empty: note?.kind ?? null, fix, picks: ctx.data.todayScene.picks }
}

export const newTaskIdeas = (ctx: Ctx): Ideas => ideasOf(ideasInput(ctx))

