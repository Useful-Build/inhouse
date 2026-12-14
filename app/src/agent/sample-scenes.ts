// Today's scenes and New Task's picks as scenarios.json writes them, made into what the product serves on route 57
// (`TodayScene`): compact cards, receipt rows and check progress, checked as they load (bad sample data stops the app).
// Plain values only, so the demo's first load takes no zod.
import type { PickCard, PickIcon, Picks } from '../../shared/contract/picks'
import type { TodayProgress, TodayReceiptRow } from '../../shared/contract/today'
import { PROBLEM_KEYS, PROBLEM_KINDS } from '../../shared/contract/today-kinds'
import { TOOL_NAMES, routineCard, type StarterTool } from '../../shared/picks'
import type { Problem } from './types'
import { bandOf } from '../../shared/today-cards'
import { moneyOf } from '../lib/format'
import { sampleAt } from './data'

/** A finding as scenarios.json writes it: the card's words, its tool, its amount in dollars (null: not priced) and its rows. */
type RawFinding = {
  id: string; sev: string; area: string; tool: string; amount: number | null; due: string; title: string; sub: string; next: string
  facts: readonly (readonly string[])[]; read: string; rule: string; found: readonly (readonly string[])[]; foundAt: string
}
const pair = (what: string, r: readonly string[]): [string, string] => {
  if (r.length !== 2) throw new Error(`Sample data: ${what} has a row that isn't a label and a value.`)
  return [r[0]!, r[1]!]
}

/** A scenario's own findings, as the server maps a check's items (server/today/problem.ts): a look card with no draft. */
export function findingsOf(what: string, raw: readonly RawFinding[]): Problem[] {
  return raw.map(f => {
    const w = `${what}'s finding "${f.id}"`
    if (f.facts.length < 1 || f.facts.length > 3) throw new Error(`Sample data: ${w} needs 1 to 3 facts.`)
    if (f.amount !== null && !(f.amount > 0)) throw new Error(`Sample data: ${w} has an amount that isn't one.`)
    const [source, text] = f.read.split(': ')
    if (!source || !text) throw new Error(`Sample data: ${w} reads "${f.read}", not "<what>: <what was read>".`)
    return {
      id: f.id, sev: f.sev, area: f.area, title: f.title, sub: f.sub, logos: [f.tool],
      cost: moneyOf(f.amount ?? 0, 'USD'), costNote: '', band: bandOf(f), rule: f.rule, due: f.due, next: f.next, doneText: 'Nothing done yet',
      found: f.found.map(r => pair(w, r)), facts: f.facts.map(r => { const [label, value] = pair(w, r); return { label, value, note: '' } }),
      sources: [{ n: '1', logo: f.tool, name: `${TOOL_NAMES[toolOf(w, f.tool)]} · ${source}`, text }],
      draft: { title: f.next, lines: [], cta: 'Approve' }, draftedAt: sampleAt(w, f.foundAt),
    }
  })
}

/** A card as scenarios.json writes it: a tool's question, a topic's (with its glyph), or a routine (its schedule). */
type RawCard = { tool?: string; topic?: string; glyph?: string; routine?: string; question: string; fact?: string; minutes?: number }

const ICONS: readonly PickIcon[] = ['box', 'truck', 'trend', 'return', 'people', 'user', 'list', 'spark', 'pen']
const toolOf = (what: string, t: string | undefined): StarterTool => {
  if (t === undefined || !Object.hasOwn(TOOL_NAMES, t)) throw new Error(`Sample data: ${what} names the tool "${String(t)}", which has no questions.`)
  return t as StarterTool
}
const minutesOf = (what: string, m: number | undefined): number => {
  if (m === undefined || !Number.isInteger(m) || m < 0) throw new Error(`Sample data: ${what} has no whole minutes.`)
  return m
}

function cardOf(what: string, c: RawCard, id: string): PickCard {
  if (!c.question?.trim()) throw new Error(`Sample data: ${what} has no question.`)
  if (c.routine !== undefined) return routineCard({ id, tools: [], question: c.question, schedule: c.routine })
  const tool = toolOf(what, c.tool)
  if (c.fact === undefined) throw new Error(`Sample data: ${what} has no fact.`)
  if (c.topic === undefined) return { id: `lead:${id}`, kind: 'lead', tool, tag: TOOL_NAMES[tool], question: c.question, fact: c.fact, minutes: minutesOf(what, c.minutes), icon: null, schedule: null }
  const icon = ICONS.find(i => i === c.glyph)
  if (!icon) throw new Error(`Sample data: ${what} has the icon "${String(c.glyph)}", which isn't one.`)
  // A lead shown with its topic (shared/picks.ts `withTopics`) keeps its lead id, as the server's does.
  return { id: `lead:${id}`, kind: 'topic', tool, tag: c.topic, question: c.question, fact: c.fact, minutes: minutesOf(what, c.minutes), icon, schedule: null }
}

/** A scenario's picks: its sets of up to 5 cards, from a sample run. */
export function picksOf(what: string, sets: readonly (readonly RawCard[])[]): Picks {
  if (sets.length === 0 || sets.some(s => s.length === 0 || s.length > 5)) throw new Error(`Sample data: ${what}'s picks need sets of 1 to 5 cards.`)
  return { sets: sets.map((s, n) => s.map((c, i) => cardOf(`${what}'s card ${i + 1} of set ${n + 1}`, c, `sample-${n}-${i}`))), fromRun: 'sample' }
}

/** The clear day's receipt: every problem kind, in the kinds' order, with its label and where it stands. */
export function receiptOf(what: string, raw: Readonly<Record<string, readonly (string | null)[]>>): TodayReceiptRow[] {
  const states: readonly TodayReceiptRow['state'][] = ['clear', 'found', 'notRead']
  if (Object.keys(raw).length !== PROBLEM_KEYS.length) throw new Error(`Sample data: ${what}'s receipt needs a row for each of the ${PROBLEM_KEYS.length} checks.`)
  return PROBLEM_KEYS.map(key => {
    const { label } = PROBLEM_KINDS[key]
    const row = raw[key]
    const state = states.find(s => s === row?.[0])
    if (!row || !state) throw new Error(`Sample data: ${what}'s receipt has no clear, found or notRead row for "${key}".`)
    return { key, label, state, note: row[1] ?? null }
  })
}

/** The running check: its sources as `[tool, label, state, what was read]`, and what it found so far. */
export function progressOf(what: string, raw: { startedAt: string; found: number; sources: readonly (readonly (string | null)[])[] }): TodayProgress {
  const states: readonly TodayProgress['sources'][number]['state'][] = ['done', 'reading', 'waiting']
  if (!Number.isInteger(raw.found) || raw.found < 0) throw new Error(`Sample data: ${what} found a count that isn't one.`)
  return {
    startedAt: sampleAt(`${what}'s start`, raw.startedAt),
    found: raw.found,
    sources: raw.sources.map(([tool, label, state, reads], i) => {
      const s = states.find(x => x === state)
      if (!tool || !label || !s || (reads === null) === (s === 'done')) throw new Error(`Sample data: ${what}'s source ${i + 1} needs a tool, a label, a state and, once done, what it read.`)
      return { tool, label, state: s, reads: reads ?? null }
    }),
  }
}
