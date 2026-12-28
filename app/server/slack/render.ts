// An answer as Slack messages. The agent's text goes in `markdown` blocks and its charts in `data_visualization` ones, or
// a table where Slack can't draw them. The text is the model's, so nothing in it may call people, and a link stays one only
// where the chat in Inhouse would draw it: one a connected tool gave (contract/chat.ts `toolLinks`). Docs read 2026-12-23:
// https://docs.slack.dev/reference/block-kit/blocks/markdown-block (12,000 characters a message) and
// https://docs.slack.dev/reference/block-kit/blocks/data-visualization-block (two a message, 20 points, 20-character names).
import { CHART_FENCE_WORDS } from '../../shared/chart-fence.ts'
import { readChartBlock } from '../../shared/chart-block.ts'
import type { ChartBlock } from '../../shared/chart-block.ts'
import type { MessagePart } from '../../shared/contract/chat.ts'
import { plain } from './messages.ts'
import type { SlackMessage } from './messages.ts'

export type TextPart = Extract<MessagePart, { type: 'text' }>
/** `tables`: the same message with every chart as a table, for a Slack that won't take the chart. */
export interface AnswerMessage extends SlackMessage { tables: unknown[] | null }

const TEXT_MAX = 11_000
const CHARTS_MAX = 2
const POINTS_MAX = 20
const NAME_MAX = 20
/** A longer title is cut off in Slack's thread pane, so the chart takes a short one and the words under it say it whole. */
const TITLE_MAX = 30
/** Past this many messages the rest is read in Inhouse. */
const MESSAGES_MAX = 5

/** Nothing in it calls a person, a group or a channel. */
const calm = (s: string) => s.replace(/<(?=[@#!])/g, '‹')
const markdown = (text: string) => ({ type: 'markdown', text })

const LINK = /!?\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?[^)\n]*\)|<((?:https?:\/\/|mailto:)[^>\s]+)>|https?:\/\/[^\s<>`|)\]]+/gi
/** Text of the model's, safe to show: no one is called, and only a tool's own links work. */
export function safeText(part: TextPart): string {
  const kept = new Set(part.toolLinks ?? [])
  const shown = (url: string) => (part.linksChecked ? `\`${url.replaceAll('`', '')}\`` : '(link left out)')
  const linked = (s: string) => s.replace(LINK, (whole, label: string | undefined, target: string | undefined, auto: string | undefined) => {
    if (target !== undefined) return kept.has(target) ? `[${label}](${target})` : label === '' || label === target ? shown(target) : `${label} ${shown(target)}`
    const url = (auto ?? whole).replace(/[.,;:!?'"*_]+$/, '')
    const rest = (auto ?? whole).slice(url.length)
    return (kept.has(url) ? url : shown(url)) + rest
  })
  // Code keeps an address as written once it's checked. What is code is only a guess here, so nothing rests on it.
  const text = part.linksChecked ? part.text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((s, i) => (i % 2 === 1 ? s : linked(s))).join('') : linked(part.text)
  return calm(shownWhole(text, kept))
}

/**
 * Whatever Slack takes for a link in the end, it shows where it leads: words may stand for an address only where the link is
 * a tool's own. A space after the bracket ends a link and a reference's definition, in every reading of markdown.
 */
const shownWhole = (s: string, kept: ReadonlySet<string>) => s
  .replace(/\](?=([(:])\s*<?([^)\s>]*))/g, (bracket, mark: string, target: string) => (mark === '(' && kept.has(target) ? bracket : '] '))
  .replace(/<(?=[^>\s|]+\|)/g, '‹')

/** `part`: the text the chart was written in, whose links its own words may use. */
type Piece = { text: string } | { chart: ChartBlock; part: TextPart }
const FENCE = /^(`{3,}|~{3,})[ \t]*([a-z]+)[^\n]*\n([\s\S]*?)^\1[ \t]*$/gim
function piecesOf(part: TextPart): Piece[] {
  const out: Piece[] = []
  let from = 0
  const text = (to: number) => {
    const t = safeText({ ...part, text: part.text.slice(from, to) }).trim()
    if (t !== '') out.push(...cut(t).map(c => ({ text: c })))
  }
  for (const m of part.text.matchAll(FENCE)) {
    const word = m[2]!.toLowerCase()
    if (!CHART_FENCE_WORDS.has(word)) continue
    const chart = readChartBlock(m[3]!, word)
    if ('error' in chart) continue
    text(m.index)
    out.push({ chart, part })
    from = m.index + m[0].length
  }
  text(part.text.length)
  return out
}

/** Pieces of at most `TEXT_MAX`, cut between paragraphs where there is one. */
function cut(text: string): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > TEXT_MAX) {
    const at = Math.max(rest.lastIndexOf('\n\n', TEXT_MAX), 0) || Math.max(rest.lastIndexOf('\n', TEXT_MAX), 0) || TEXT_MAX
    out.push(rest.slice(0, at))
    rest = rest.slice(at).trimStart()
  }
  return [...out, rest]
}

const short = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`)
const unitOf = (c: ChartBlock) => (c.unit === undefined ? undefined : c.unit.kind === 'currency' ? c.unit.code : c.unit.kind === 'percent' ? '%' : c.unit.word)

/** The chart as Slack draws one, or null when it can't: too many points, a gap in the data, or names it would cut to the same. */
export function chartBlock(c: ChartBlock): unknown | null {
  const labels = c.rows.map(r => short(calm(r.x), NAME_MAX)), names = c.columns.map(n => short(calm(n), NAME_MAX))
  const values = c.rows.flatMap(r => r.values)
  if (c.rows.length > POINTS_MAX || new Set(labels).size < labels.length || new Set(names).size < names.length || [...labels, ...names].includes('') || values.includes(null)) return null
  const title = short(calm(c.title ?? (names.length === 1 ? names[0]! : 'Chart')), TITLE_MAX)
  if (c.type === 'pie') {
    if (c.rows.length > 12 || values.some(v => v! <= 0)) return null
    return { type: 'data_visualization', title, chart: { type: 'pie', segments: c.rows.map((r, i) => ({ label: labels[i], value: r.values[0] })) } }
  }
  const unit = unitOf(c)
  return {
    type: 'data_visualization', title,
    chart: {
      type: c.type === 'funnel' ? 'bar' : c.type,
      series: names.map((name, s) => ({ name, data: c.rows.map((r, i) => ({ label: labels[i], value: r.values[s] })) })),
      axis_config: { categories: labels, ...(c.xColumn === '' ? {} : { x_label: short(calm(c.xColumn), 50) }), ...(unit === undefined ? {} : { y_label: short(unit, 50) }) },
    },
  }
}

/** The words Slack's chart has no place for, as one line: `first`, the subtitle and where the numbers came from. */
function noteOf(c: ChartBlock, part: TextPart, first?: string): string {
  const said = [first, c.subtitle, c.source === undefined ? undefined : `Source: ${c.source}`].filter(s => s !== undefined)
  return safeText({ ...part, text: said.join(' · ') })
}
/** What a drawn pie doesn't say itself: what its slices measure (its title says it when it has no other) and in which unit. */
function pieMeasure(c: ChartBlock): string | undefined {
  const unit = unitOf(c)
  if (c.title === undefined) return unit
  return unit === undefined ? c.columns[0] : `${c.columns[0]} (${unit})`
}

/** The title as the agent wrote it, when the drawn chart had to cut it. */
const wholeTitle = (c: ChartBlock): string | undefined => (c.title !== undefined && calm(c.title).length > TITLE_MAX ? c.title : undefined)

/** The rows a table has room for: the first ones, or of days and months the latest, in the order they were written. */
function rowsShown(c: ChartBlock): ChartBlock['rows'] {
  if (c.xKind === 'category' || c.rows.length <= POINTS_MAX) return c.rows.slice(0, POINTS_MAX)
  // ISO days and months sort as text.
  const latest = new Set(c.rows.toSorted((a, b) => (a.x < b.x ? 1 : a.x > b.x ? -1 : 0)).slice(0, POINTS_MAX))
  return c.rows.filter(r => latest.has(r))
}

function chartTable(c: ChartBlock, note: string): string {
  const cell = (s: string) => safeText({ type: 'text', text: s }).replaceAll('|', '\\|').replaceAll('\n', ' ')
  const row = (cells: string[]) => `| ${cells.map(cell).join(' | ')} |`
  const unit = unitOf(c)
  const lines = [
    row([c.xColumn, ...c.columns]), `|${' --- |'.repeat(c.columns.length + 1)}`,
    ...rowsShown(c).map(r => row([r.x, ...r.values.map(v => (v === null ? '' : String(v)))])),
  ]
  const more = c.rows.length - POINTS_MAX
  return `**${cell(c.title ?? 'Chart')}**${unit === undefined ? '' : ` (${cell(unit)})`}\n\n${note === '' ? '' : `${note}\n\n`}${lines.join('\n')}${more > 0 ? `\n\nAnd ${more} ${c.xKind === 'category' ? 'more' : 'earlier'} ${more === 1 ? 'row' : 'rows'} in Inhouse.` : ''}`
}

/** A turn's last words are its answer, as in the app: what it wrote on the way is working notes, but a chart it drew there is kept. */
export function answerOf(texts: readonly TextPart[]): TextPart[] {
  const last = texts.at(-1)
  if (last === undefined) return []
  const drawn = texts.slice(0, -1).flatMap(p => (p.text.match(FENCE) ?? []).map(chart => ({ ...p, text: chart })))
    .filter(c => !last.text.includes(c.text.trim()) && piecesOf(c).some(x => 'chart' in x))
  return [...drawn, last]
}

/** A link to one of the app's own pages (`#/memory`) leads there from Slack too: the app's own address, kept as a tool's link is. */
function withAppLinks(part: TextPart, origin: string): TextPart {
  const pages: string[] = []
  const text = part.text.replace(/\]\((#\/[\w/%.~-]*)\)/g, (_link, page: string) => `](${pages[pages.push(`${origin}/${page}`) - 1]})`)
  return pages.length === 0 ? part : { ...part, text, toolLinks: [...(part.toolLinks ?? []), ...pages] }
}

/** `last` goes under the last message. `origin`: the app's own. */
export function answerMessages(answer: readonly TextPart[], last: unknown[], origin: string): AnswerMessage[] {
  const parts = answer.map(p => withAppLinks(p, origin))
  const messages: { blocks: unknown[]; tables: unknown[]; chars: number; charts: number }[] = []
  const room = (chars: number, chart: boolean) => {
    const at = messages.at(-1)
    if (at !== undefined && at.chars + chars <= TEXT_MAX && at.charts + Number(chart) <= CHARTS_MAX && at.blocks.length < 40) return at
    const next = { blocks: [], tables: [], chars: 0, charts: 0 }
    messages.push(next)
    return next
  }
  for (const p of parts.flatMap(piecesOf)) {
    const drawn = 'chart' in p ? chartBlock(p.chart) : null
    const text = 'chart' in p ? short(chartTable(p.chart, noteOf(p.chart, p.part)), TEXT_MAX) : p.text
    // The table's room is kept beside the chart, so the message fits either way.
    const m = room(text.length, drawn !== null)
    const note = 'chart' in p && drawn !== null ? noteOf(p.chart, p.part, [wholeTitle(p.chart), p.chart.type === 'pie' ? pieMeasure(p.chart) : undefined].filter(s => s !== undefined).join(' · ') || undefined) : ''
    m.blocks.push(drawn ?? markdown(text), ...(note === '' ? [] : [markdown(note)]))
    m.tables.push(markdown(text))
    m.chars += text.length
    m.charts += Number(drawn !== null)
  }
  const kept = messages.slice(0, MESSAGES_MAX)
  if (messages.length > MESSAGES_MAX) for (const list of [kept.at(-1)!.blocks, kept.at(-1)!.tables]) list.push(markdown('The rest is in Inhouse.'))
  if (kept.length === 0) kept.push({ blocks: [], tables: [], chars: 0, charts: 0 })
  kept.at(-1)!.blocks.push(...last)
  kept.at(-1)!.tables.push(...last)
  const said = parts.map(p => p.text).join(' ').replace(FENCE, '').replace(/[*_#`|]+/g, '').replace(/\s+/g, ' ').trim()
  return kept.map(m => ({ text: plain(short(said, 200)) || 'Inhouse answered.', blocks: m.blocks, tables: m.charts > 0 ? m.tables : null }))
}
