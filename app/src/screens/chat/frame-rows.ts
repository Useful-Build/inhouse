// What an approval card says on Approvals, where every card is one height: its rows in the order the server wrote them, the
// one fact it may show large, its risk, and whether an approval may be given while some of it is out of sight. Pure:
// CardFrame.tsx draws it.
import type { ActionCard, ActionStep, Guardrail } from '../../agent/types'
import { factsOf, GUARDRAIL_TEXT, logoKeyOf, riskLine } from './ask-card'
import { stepCard, stepsRisk } from './fix-steps'
import { changeView, detailRows, plainLines } from './item-detail'
import type { RowView } from './item-detail'
import { moneyLabels, saysAmount, spendRows } from './spend-words'
import { argRows, inputsOf, isUnknown, isUnreviewed, shortLabels, sumOf } from './unreviewed'

/** The most rows a card shows: the rest is behind Show all, in the panel. */
export const FRAME_ROWS = 3

/**
 * One row: a record with its facts, an input beside its name, or a line of the server's words. `short`: the input's plain
 * name, for the card; the panel says `label`, every name that leads to it. `rawLabel`, `rawValue`: shown as the tool wrote them.
 * `wide`: a label that is a product's name, not a field's.
 */
export type FrameRow =
  | { kind: 'record'; view: RowView }
  | { kind: 'input'; label: string; short: string; value: string; rawLabel?: boolean; rawValue?: boolean; spend?: true; wide?: true }
  | { kind: 'line'; text: string }

/** How early a payment's or an unreviewed tool's input stands: what it comes to, its other amounts, a list's, any other sum, the rest. */
function amountPlace(line: string): 0 | 1 | 2 | 3 | 4 {
  const sum = sumOf(line)
  if (sum === null) return 4
  if (!saysAmount(line)) return 3
  return sum === 'listed' ? 2 : /(?<!sub)(?:amount|total)/i.test(line.slice(0, line.indexOf(': '))) ? 0 : 1
}

/**
 * A connected tool's call with how much first: only the first row is sure to fit a card of one height, and nobody at Inhouse
 * ordered these. `lead`: how many of them say how much. A call that spends at a price has it in its title, so its inputs stay as they came.
 */
function callLines(card: ActionCard): { lines: readonly string[]; lead: number } {
  const { lines } = inputsOf(card).card
  if (!card.movesMoney && !isUnknown(card)) return { lines, lead: 0 }
  const placed = lines.map(line => ({ line, at: amountPlace(line) })).sort((a, b) => a.at - b.at)
  return { lines: placed.map(p => p.line), lead: placed.filter(p => p.at < 3).length }
}

/** Every row of a single action, in the server's order: a spend's own, the store's facts, then the card's inputs or lines. A connected tool's amounts lead. */
export function frameRows(card: ActionCard): FrameRow[] {
  const call = isUnreviewed(card) ? callLines(card) : null
  const args = call === null ? null : argRows(call.lines)
  const short = args === null ? [] : card.movesMoney || isUnknown(card) ? moneyLabels(args) : shortLabels(args)
  // Only a price's own line is drawn as a change: any other, such as a post's text, is shown as it goes out.
  const prices = card.lines.some(l => /^Variant \d+: /.test(l))
  const inputs = args?.map((a, i): FrameRow => ({ kind: 'input', ...a, short: short[i]! }))
  const lead = inputs === undefined ? 0 : call!.lead
  return [
    ...(inputs?.slice(0, lead) ?? []),
    ...spendRows(card).filter(r => !r.warn).map((r): FrameRow => ({ kind: 'input', label: r.label, short: r.label, value: r.value, spend: true })),
    ...(card.detail ? detailRows(card.detail, card) : []).map((view): FrameRow => ({ kind: 'record', view })),
    ...(inputs?.slice(lead) ?? plainLines(card).map((text): FrameRow => { const view = prices ? changeView(text) : null; return view ? { kind: 'record', view } : { kind: 'line', text } })),
  ]
}

/** "Amount: 500": how much a connected tool's call says it is for, for a fix's step that has one line. Null when it doesn't say. */
export function amountText(card: ActionCard): string | null {
  const first = isUnreviewed(card) && callLines(card).lead > 0 ? frameRows(card)[0] : undefined
  return first?.kind === 'input' ? `${first.short}: ${first.value}` : null
}

/** What a person can't count on (no price for a spend): a warning, so never one of the rows. */
export const frameWarnings = (card: ActionCard): string[] => spendRows(card).filter(r => r.warn).map(r => r.value)

/** The longest line shown large as a card's one fact; a longer one is a message, in its own box. */
const FACT_MAX = 40

/** A card's one fact, shown large: a price as it was and as it will be, or a few words. Null when it has more to say. */
export function oneFact(rows: readonly FrameRow[], total: number): { change: NonNullable<RowView['change']>; of: string } | { text: string } | null {
  const row = rows[0]
  if (total !== 1 || row === undefined) return null
  if (row.kind === 'record' && row.view.change) return { change: row.view.change, of: [row.view.ref, percentText(row.view.change)].filter(Boolean).join(', ') }
  return row.kind === 'line' && row.text.length <= FACT_MAX ? { text: row.text } : null
}

/** A card that says one longer thing, such as a post to Slack: it reads as a message, not a row. */
export const messageOf = (card: Pick<ActionCard, 'tool'>, rows: readonly FrameRow[]): string | null =>
  rows.length === 1 && rows[0]!.kind === 'line' && (rows[0]!.text.length > FACT_MAX || logoKeyOf(card.tool.accountId) === 'slack') ? rows[0]!.text : null

/** A money amount's number and what stands around it ("$1,200.00": 1200 and "$"), or null for anything else. */
function amountOf(text: string): { n: number; unit: string } | null {
  const digits = /\d[\d,]*(?:\.\d+)?/.exec(text)?.[0]
  return digits === undefined ? null : { n: Number(digits.replaceAll(',', '')), unit: text.replace(digits, '') }
}

/** "30% lower": how far a price moves, when both are amounts of one currency. */
function percentText({ from, to }: NonNullable<RowView['change']>): string | null {
  const a = amountOf(from), b = amountOf(to)
  if (a === null || b === null || a.unit !== b.unit || a.n === 0 || a.n === b.n) return null
  const percent = Math.round(Math.abs(b.n - a.n) * 100 / a.n)
  return `${percent === 0 ? 'less than 1' : percent}% ${b.n < a.n ? 'lower' : 'higher'}`
}

/** Guardrails about how many, not about what it does: a tag on 450 orders can be taken off again. */
const ABOUT_COUNT: ReadonlySet<Guardrail> = new Set<Guardrail>(['bulk', 'count'])
type Weighed = Pick<ActionCard, 'movesMoney' | 'billedToRun' | 'spend' | 'reachesCustomer' | 'reversible' | 'guardrail'>
const weighs = (c: Weighed): boolean =>
  c.movesMoney === true || c.billedToRun === true || c.spend !== undefined || c.reachesCustomer || !c.reversible || (c.guardrail !== undefined && !ABOUT_COUNT.has(c.guardrail))

/**
 * Whether a yes to this card needs every row in view: it moves money or spends, reaches a customer, can't be taken back,
 * changes who has access, or is a connected tool's call, whose lines nobody at Inhouse can rank. A whole fix is as risky as
 * any of its steps.
 */
export const isRisky = (card: ActionCard): boolean =>
  card.purchaseOrder !== undefined || (card.steps ? card.steps.items.some((s: ActionStep) => weighs(stepCard(card, s))) : weighs(card))

/** The risk beside Show all: as the card's own line says it, a batch's too. Null when there's none to say. */
export function frameRisk(card: ActionCard): string | null {
  if (card.steps) return stepsRisk(card)
  if (isUnreviewed(card) && (!card.reviewed || card.spend !== undefined || card.movesMoney === true)) return null
  if (!card.batch) return riskLine(card)?.replace(/\.$/, '') ?? null
  const facts = factsOf(card).slice(1).filter(f => !f.endsWith(' records') && f !== GUARDRAIL_TEXT.bulk && f !== GUARDRAIL_TEXT.count)
  return facts.length === 0 ? null : facts.map((f, i) => (i === 0 ? f : f.charAt(0).toLowerCase() + f.slice(1))).join(', ')
}
