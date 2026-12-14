// New Task's ideas: which card set the blank page deals (its label row and the line under its title), from the tools the
// agent reads now and the day's picks the morning check left on route 57. One answer for the card fan, the empty list of
// chats and anything else that offers the day's questions, so they never disagree. The cards themselves are built in
// new-task-sets.ts, which loads with the fan, not with Today: this file holds only what the page around them needs, and
// imports nothing from shared/picks.ts, whose question tables would come into Today's first load with it.
import type { PickCard, Picks } from '../../shared/contract/picks'
import { fmtDay } from '../lib/format'
import { chatTools, emptyToolsNote, listState, toolDetail, toolState, workInLine, type Ctx } from './derive'
import { display } from './display'

/** Which of the board's six states the page is in, plus `loading` while the tool list is read (empty card slots). */
export type IdeasKind = 'loading' | 'picks' | 'starter' | 'shopify' | 'none' | 'unreadable'

/** Where the cards come from (new-task-sets.ts `setsOf` deals them). */
export type Deal =
  | { from: 'nothing' }
  | { from: 'no-tools' }
  | { from: 'unreadable'; fix: IdeasInput['fix'] }
  | { from: 'picks'; sets: readonly (readonly PickCard[])[] }
  /** The starter questions of these tools; null for every tool that has them (nothing is known about the tools). */
  | { from: 'starter'; tools: readonly string[] | null }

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
  /** The tools the agent reads now, as the composer lists them (keys and names, the store first). */
  readable: readonly { key: string; name: string }[]
  /** The connected tools the agent can't read now: paused or disconnected since the morning check, maybe. */
  stopped: readonly string[]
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

/**
 * The day's sets that still fit the tools: the picks were made at the morning check, and a tool paused or disconnected
 * since must not keep its cards. A connect or fix card never sits beside readable tools, and with the store alone a set
 * showing its logo on two cards is the old shape (Shopify alone shows topics), so it is left out too.
 */
function fitting(picks: Picks | null, stopped: readonly string[], storeOnly: boolean): readonly (readonly PickCard[])[] {
  return (picks?.sets ?? []).filter(set => set.length > 0
    && set.every(c => c.kind !== 'connect' && c.kind !== 'fix' && (c.kind !== 'lead' || c.tool === null || !stopped.includes(c.tool)))
    && (!storeOnly || set.filter(c => c.kind === 'lead').length < 2))
}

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
    const deal: Deal = held.length > 0 ? { from: 'picks', sets: held } : { from: 'starter', tools: null }
    return { kind: 'starter', deal, label: FOR_YOU, note: held.length > 0 ? NOTE_PICKS : NOTE_STARTER, sub: null, tools: 'all' }
  }
  const w = workInLine(input.readable.map(t => t.name))
  const sub = { lead: w.lead, link: w.more, tail: w.tail }
  const storeOnly = keys.length === 1 && keys[0] === 'shopify'
  const sets = fitting(input.picks, input.stopped, storeOnly)
  if (sets.length > 0) return { kind: storeOnly ? 'shopify' : 'picks', deal: { from: 'picks', sets }, label: FOR_YOU, note: storeOnly ? NOTE_STORE : NOTE_PICKS, sub, tools: storeOnly ? 'shopify' : 'all' }
  return { kind: storeOnly ? 'shopify' : 'starter', deal: { from: 'starter', tools: keys }, label: FOR_YOU, note: NOTE_STARTER, sub, tools: storeOnly ? 'shopify' : 'all' }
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
  const stopped = ctx.data.tools.connected.filter(key => !tools.keys.includes(key))
  return { list: list === 'loading' ? 'loading' : list === 'error' ? 'error' : 'ready', readable, stopped, empty: note?.kind ?? null, fix, picks: ctx.data.todayScene.picks }
}

export const newTaskIdeas = (ctx: Ctx): Ideas => ideasOf(ideasInput(ctx))

