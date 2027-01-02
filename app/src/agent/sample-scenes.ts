// Today's scenes and New Task's picks as scenarios.json writes them, made into what the product serves on route 57
// (`TodayScene`): findings, the picks the server would build, receipt rows and check progress, checked as they load
// (bad sample data stops the app).
// Plain values only, so the demo's first load takes no zod.
import rulesRaw from '@sample/check-rules.json'
import type { LeadKind, Picks } from '../../shared/contract/picks'
import type { MorningCheckLead, TodayProgress, TodayReceiptRow, TodayScene, TodaySkippedTool } from '../../shared/contract/today'
import { AREAS, KIND_KEYS, PROBLEM_KEYS, PROBLEM_KINDS, SEVERITIES } from '../../shared/contract/today-kinds'
import { KIND_REASONS, type LeftOutCount } from '../../shared/contract/today-reasons'
import { dayPicks } from '../../shared/day-picks'
import { LEADS, STARTER_TOOLS, TOOL_NAMES, leadValueOf, type CustomTool, type StarterTool } from '../../shared/picks'
import type { AgentData, Problem, ToolsData } from './types'
import { bandOf, SKIP } from '../../shared/today-cards'
import { plusDays, problemFacts, reorderCard, reorderOf, type Supply } from '../../shared/reorder'
import { stockDaysOf } from '../../shared/stock-days'
import { headlineNumber, headlineOf } from '../../shared/today-headline'
import { cardWords, moneyOf } from '../lib/format'
import { CHECK_RUN, sampleAt } from './data'
import { demoDateOf } from './demo-clock'

/** A finding as scenarios.json writes it: its problem kind and the number the check counted (null: the kind leads with money), the card's words, its tool, its amount in dollars (null: none) and its rows. `skus`: the products a stock kind's card is about. `also`: the other tools it was found across. */
type RawFinding = {
  id: string; kind: string; number: number | null; sev: string; area: string; tool: string; amount: number | null; due: string; title: string; sub: string; next: string; question: string
  facts: readonly (readonly string[])[]; read: string; rule: string; found: readonly (readonly string[])[]; foundAt: string; skus?: readonly string[]; also?: readonly { tool: string; read: string }[]
}
const pair = (what: string, r: readonly string[]): [string, string] => {
  if (r.length !== 2) throw new Error(`Sample data: ${what} has a row that isn't a label and a value.`)
  return [r[0]!, r[1]!]
}

const toolOf = (what: string, t: string | undefined): StarterTool => {
  if (t === undefined || !Object.hasOwn(TOOL_NAMES, t)) throw new Error(`Sample data: ${what} names the tool "${String(t)}", which has no questions.`)
  return t as StarterTool
}

/** A scenario's own findings, as the server maps a check's items (server/today/problem.ts): a look card with no draft. */
export function findingsOf(what: string, raw: readonly RawFinding[]): Problem[] {
  return raw.map(f => {
    const w = `${what}'s finding "${f.id}"`
    if (f.facts.length < 1 || f.facts.length > 3) throw new Error(`Sample data: ${w} needs 1 to 3 facts.`)
    if (f.amount !== null && !(f.amount > 0)) throw new Error(`Sample data: ${w} has an amount that isn't one.`)
    if (!f.question?.trim()) throw new Error(`Sample data: ${w} has no question for Ask Inhouse.`)
    const kind = KIND_KEYS.find(k => k === f.kind)
    if (!kind) throw new Error(`Sample data: ${w} is of the kind "${f.kind}", which the check doesn't have.`)
    const headline = headlineOf(kind, f.number)
    if (!headline || headlineNumber(kind, f.number) !== f.number) throw new Error(`Sample data: ${w} has a number its kind can't show.`)
    if ((KIND_REASONS[kind].bySku === true) !== (f.skus !== undefined)) throw new Error(`Sample data: ${w} needs SKUs for a stock kind, and only for one.`)
    const reads = [{ tool: f.tool, read: f.read }, ...(f.also ?? [])]
    return {
      id: f.id, sev: f.sev, area: f.area, title: f.title, sub: f.sub, logos: reads.map(r => r.tool),
      cost: moneyOf(f.amount ?? 0, 'USD'), costNote: '', headline, band: bandOf(f), leaveOut: { kind, skus: [...(f.skus ?? [])] }, rule: f.rule, due: f.due, next: f.next, question: f.question, doneText: 'Nothing done yet',
      found: f.found.map(r => pair(w, r)), facts: f.facts.map(r => { const [label, value] = pair(w, r); return { label, value, note: '' } }),
      sources: reads.map(({ tool, read }, i) => {
        const [source, text] = read.split(': ')
        if (!source || !text) throw new Error(`Sample data: ${w} reads "${read}", not "<what>: <what was read>".`)
        return { n: String(i + 1), logo: tool, name: `${TOOL_NAMES[toolOf(w, tool)]} · ${source}`, text }
      }),
      // The morning check's own run: its report and its steps (traces.json).
      runChatId: CHECK_RUN, trace: 'morning',
      draft: { title: f.next, lines: [], cta: 'Approve' }, draftedAt: sampleAt(w, f.foundAt),
    }
  })
}

/** What to reorder as today-scenes.json writes it: each product's sales, stock and supply facts, its unit cost in dollars. `before`: its stock on each day before today, oldest first. */
type RawReorder = { id: string; foundAt: string; readAt: string; items: readonly (Omit<Supply, 'unitCost'> & { sku: string; title: string; sold: number; available: number; incoming: number; unitCost: number | null; before?: readonly number[] })[] }

/** The demo stores words as the server does: US patterns, whatever the device. */
const WORDS = cardWords({ timeZone: 'UTC', locale: 'en-US' })

/** The low stock card, its sum and words made by the server's own code (server/stock/card.ts) from the sample facts. */
export function reorderCardOf(what: string, raw: RawReorder): Problem {
  const readAt = sampleAt(what, raw.readAt)
  const plan = reorderOf(demoDateOf(readAt), raw.items.map(({ sku, title, sold, available, incoming, unitCost, before: _before, ...supply }) => ({
    variantId: sku, sku, title, stock: { sold, available, incoming, ordered: 0 }, supply: { ...supply, unitCost: unitCost === null ? null : moneyOf(unitCost, 'USD') }, readAtMs: readAt.ms,
  })))
  if (plan === null) throw new Error(`Sample data: ${what} has nothing to reorder.`)
  const { reorder } = plan
  const { found, sources, title, sub, next, number } = reorderCard(reorder, WORDS)
  const { area, ask, rule } = PROBLEM_KINDS['low-stock']
  const sev = SEVERITIES[plan.late ? 1 : 0]
  const before = raw.items.find(i => i.sku === reorder.lines[0]!.variantId)?.before ?? []
  const stockDays = stockDaysOf(reorder, before.map((available, i) => ({ date: plusDays(reorder.today, i - before.length), available })))
  if (stockDays === undefined) throw new Error(`Sample data: ${what} has too few days of stock for its chart.`)
  return {
    id: raw.id, sev, area, title, sub, logos: ['shopify'], cost: moneyOf(0, 'USD'), costNote: '', headline: headlineOf('low-stock', number), band: bandOf({ sev, area, reorder }), leaveOut: { kind: 'low-stock', skus: raw.items.map(i => i.sku) }, rule, question: ask, due: null, next, doneText: 'Nothing done yet',
    found: found.map(r => pair(what, r)), facts: problemFacts(reorder, WORDS), reorder, stockDays, sources: sources.map(s => ({ ...s, logo: 'shopify', name: TOOL_NAMES.shopify })),
    runChatId: CHECK_RUN, trace: 'morning', draft: { title: next, lines: [], cta: 'Approve' }, draftedAt: sampleAt(what, raw.foundAt),
  }
}

/** A scenario's sample run as today-scenes.json writes it: the check's leads, strongest first. */
type RawPicks = { leads: readonly { kind: string; fact: string; value: string | null }[] }

/**
 * The tools a scenario's own tool data lets the agent read, by the server's rule (the morning check's result handler):
 * a built-in tool that is connected and not disconnected or paused, and a tool connected by address that is everyone's,
 * live and not paused, by the vendor its address earns. So the cards, the subtitle and the composer name the same tools.
 */
export function readableOf(tools: ToolsData): string[] {
  const builtIn = tools.connected.filter(k => tools.connection[k]?.status !== 'disconnected' && tools.details[k]?.paused !== true)
  const byAddress = Object.values(tools.details).flatMap(d => {
    const c = d.connection
    return c !== undefined && c.state === 'live' && c.personal !== true && d.paused !== true && c.logo !== undefined ? [c.logo] : []
  })
  return [...builtIn, ...byAddress]
}

/**
 * The readable connections no starter table names, as the server builds its custom tools: each keyed by its vendor logo
 * or account id, with its saved name and "What it's for" line. A paused, personal, signed-out or left-out connection has none.
 */
export function customToolsOf(tools: ToolsData): CustomTool[] {
  return Object.values(tools.details).flatMap(d => {
    const c = d.connection
    if (c === undefined || c.state !== 'live' || c.personal === true || d.paused === true || c.leftOut === true) return []
    if (c.logo !== undefined && (STARTER_TOOLS as readonly string[]).includes(c.logo)) return []
    const tool = c.logo ?? d.accountId ?? c.id
    return [{ tool, name: d.name, about: d.desc }]
  })
}

/**
 * A scenario's picks: exactly what the server builds from its sample run (shared/day-picks.ts), for the tools its own
 * data reads and against the areas of its own Today cards. A lead the check couldn't return (an unknown kind, no fact)
 * stops the app.
 */
export function picksOf(what: string, raw: RawPicks, data: Pick<AgentData, 'tools' | 'problems'>): Picks {
  const leads: MorningCheckLead[] = raw.leads.map((l, i) => {
    // As the server keeps it (server/today/normalise.ts): a known kind, a fact, and a value only as the sales change's percent.
    if (!Object.hasOwn(LEADS, l.kind) || !l.fact.trim() || leadValueOf(l.kind as LeadKind, l.value) !== l.value) throw new Error(`Sample data: ${what}'s lead ${i + 1} isn't one the check keeps.`)
    return { kind: l.kind as LeadKind, tool: LEADS[l.kind as LeadKind].tool, fact: l.fact, value: l.value }
  })
  const skipAreas = AREAS.filter(a => data.problems.some(p => p.area === a))
  const picks = dayPicks({ leads, skipAreas, readable: readableOf(data.tools), custom: customToolsOf(data.tools), fromRun: 'sample' })
  if (picks === null) throw new Error(`Sample data: ${what} reads no tool with questions.`)
  return picks
}

/** What a scenario's check left out for the demo's own rules (check-rules.json). */
export function leftOutOf(what: string, raw: readonly { rule: string; kind: string; count: number; sev: string }[]): LeftOutCount[] {
  return raw.map(l => {
    const rule = rulesRaw.rules.find(r => r.id === l.rule && r.kind === l.kind)
    const [kind, sev] = [KIND_KEYS.find(k => k === l.kind), SEVERITIES.find(s => s === l.sev)]
    if (!rule || !kind || !sev || !(l.count >= 1)) throw new Error(`Sample data: ${what} left something out for "${l.rule}", which isn't one of its rules for "${l.kind}".`)
    return { rule: l.rule, kind, count: l.count, sev }
  })
}

/** The clear day's receipt: every one of the store's problem kinds and any of the other tools', in the kinds' order, with its label and where it stands. */
export function receiptOf(what: string, raw: Readonly<Record<string, readonly (string | null)[]>>): TodayReceiptRow[] {
  const states: readonly TodayReceiptRow['state'][] = ['clear', 'found', 'notRead']
  const keys = KIND_KEYS.filter(k => Object.hasOwn(raw, k))
  if (keys.length !== Object.keys(raw).length || !PROBLEM_KEYS.every(k => keys.includes(k))) throw new Error(`Sample data: ${what}'s receipt needs a row for each of the store's ${PROBLEM_KEYS.length} checks, and no unknown ones.`)
  return keys.map(key => {
    const { label } = PROBLEM_KINDS[key]
    const row = raw[key]
    const state = states.find(s => s === row?.[0])
    if (!row || !state) throw new Error(`Sample data: ${what}'s receipt has no clear, found or notRead row for "${key}".`)
    return { key, label, state, note: row[1] ?? null }
  })
}

/**
 * Today's data as the check would have left it with `off` switched off (the demo has no next run to wait for, so Today
 * shows it at once): no receipt row of a kind that needs one, no skipped tool or `incomplete` card among them, and each
 * one named as off. Only a tool on the sample Tools page counts (`connected`: what Today's `offTools` and the Reads list
 * go by), as the server's check leaves out only the connections the brand has (check.ts `offNamed`). `nameOf`: a
 * connected tool's name on the Tools page.
 */
export function checkWithout<T extends { todayScene: TodayScene; problems: Problem[] }>(data: T, off: readonly string[], connected: readonly string[], nameOf: (tool: string) => string | undefined): { todayScene: TodayScene; problems: Problem[] } {
  const { todayScene: scene } = data
  const gone = off.filter(t => connected.includes(t))
  const skipped = (scene.skippedTools ?? []).filter(t => !gone.includes(t.tool))
  return {
    todayScene: {
      ...scene,
      ...(gone.length === 0 ? {} : { offTools: gone.map(tool => ({ tool, name: nameOf(tool) ?? (Object.hasOwn(TOOL_NAMES, tool) ? TOOL_NAMES[tool as StarterTool] : tool) })) }),
      ...(scene.receipt ? { receipt: scene.receipt.filter(r => !PROBLEM_KINDS[r.key].tools.some(t => gone.includes(t))) } : {}),
      ...(scene.skippedTools ? { skippedTools: skipped, skippedTool: skipped[0]?.tool ?? null } : {}),
    },
    // The server's `incomplete` card names the tool it couldn't read: with that tool off, there is nothing to name.
    problems: data.problems.filter(p => !(p.id.includes('_incomplete_') && p.logos.some(l => gone.includes(l)))),
  }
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

/** A tool a scenario's check couldn't read at all. */
export function skippedOf(what: string, raw: { tool: string; reason: string; at: string }): TodaySkippedTool {
  const reason = Object.values(SKIP).find(r => r === raw.reason)
  if (!reason) throw new Error(`Sample data: ${what} skipped "${raw.tool}" for "${raw.reason}", which isn't a reason.`)
  return { tool: raw.tool, name: TOOL_NAMES[toolOf(what, raw.tool)], reason, areaNote: '', at: sampleAt(what, raw.at) }
}
