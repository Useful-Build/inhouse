// The charts set's deterministic grader: it reads an answer's figures the way the chat does (a chart block through
// shared/chart-block.ts's own reader, a Mermaid block by its first word) and checks them against the case. Whether a
// title states a finding is judgement, so the run asks a model for that part (run.ts) and this file only checks that
// every chart has a title.
import { CHART_TYPE_ALIASES, CHART_TYPES, readChartBlock, type ChartBlock, type ChartBlockError } from '../../shared/chart-block.ts'
import { LEGACY_CHART_DIAGRAM_TYPES } from '../../shared/diagram-types.ts'
import type { ChartCase } from './cases.ts'

/** The fence words the chat draws as a chart: `chart`, each type and each alias. */
const CHART_FENCES: ReadonlySet<string> = new Set(['chart', ...CHART_TYPES, ...Object.keys(CHART_TYPE_ALIASES)])
const LEGACY: ReadonlySet<string> = new Set(LEGACY_CHART_DIAGRAM_TYPES)

export interface Figures {
  charts: { fence: string; source: string; read: ChartBlock | ChartBlockError }[]
  /** Each Mermaid block's diagram type (its first word) and source. */
  mermaid: { type: string; source: string }[]
  /** Markdown tables outside code blocks. */
  tables: number
}

const OPEN = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/
const TABLE_ROW = /^\s*\|.*\|\s*$/
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/

export function readFigures(answer: string): Figures {
  const lines = answer.replace(/\r\n?/g, '\n').split('\n')
  const out: Figures = { charts: [], mermaid: [], tables: 0 }
  for (let i = 0; i < lines.length; i++) {
    const open = OPEN.exec(lines[i]!)
    if (open) {
      const fence = open[1]!
      const word = open[2]!.toLowerCase()
      const body: string[] = []
      let j = i + 1
      while (j < lines.length && !(lines[j]!.trim().startsWith(fence[0]!.repeat(fence.length)) && lines[j]!.trim().replace(/[`~]/g, '') === '')) body.push(lines[j++]!)
      const source = body.join('\n')
      if (CHART_FENCES.has(word)) out.charts.push({ fence: word, source, read: readChartBlock(source, word) })
      else if (word === 'mermaid') {
        const first = body.find(l => l.trim() !== '' && !l.trim().startsWith('%%'))
        out.mermaid.push({ type: first?.trim().split(/\s+/)[0] ?? '', source })
      }
      i = j
      continue
    }
    if (TABLE_ROW.test(lines[i]!) && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]!)) {
      out.tables++
      while (i + 1 < lines.length && TABLE_ROW.test(lines[i + 1]!)) i++
    }
  }
  return out
}

export interface ChartGrade {
  /** The right kind of figure for the question: a chart, a table, nothing, or a diagram. */
  choice: boolean
  /** Every chart block reads; null when the answer has none. */
  valid: boolean | null
  /** Chart cases: at least one block reads and every one that reads fits the question. Null otherwise. */
  type: boolean | null
  /** Chart cases: every block that reads has a title and a source line. Null otherwise. */
  titled: boolean | null
  sourced: boolean | null
  titles: string[]
  /** The characters of the answer's figures (chart and Mermaid blocks), for the size comparison. */
  figureChars: number
  reasons: string[]
}

export function gradeAnswer(c: ChartCase, answer: string): ChartGrade {
  const f = readFigures(answer)
  const reasons: string[] = []
  const read = f.charts.flatMap(ch => ('error' in ch.read ? [] : [ch.read]))
  for (const ch of f.charts) if ('error' in ch.read) reasons.push(`chart block refused: ${ch.read.error}: ${ch.read.detail}`)
  const legacy = f.mermaid.filter(m => LEGACY.has(m.type))
  if (legacy.length > 0) reasons.push(`numbers drawn as Mermaid ${legacy.map(m => m.type).join(', ')}`)
  const figureChars = [...f.charts, ...f.mermaid].reduce((n, x) => n + x.source.length, 0)
  const valid = f.charts.length === 0 ? null : read.length === f.charts.length

  let choice: boolean
  const e = c.expect
  switch (e.kind) {
    case 'chart':
      choice = f.charts.length > 0 && legacy.length === 0
      if (f.charts.length === 0) reasons.push(`no chart block (wanted ${e.wants})`)
      break
    case 'table':
      choice = f.tables > 0 && f.charts.length === 0 && f.mermaid.length === 0
      if (!choice) reasons.push(`wanted a table and no chart: ${f.tables} tables, ${f.charts.length} charts, ${f.mermaid.length} Mermaid`)
      break
    case 'nochart':
      choice = f.charts.length === 0 && f.mermaid.length === 0
      if (!choice) reasons.push(`wanted no chart: ${f.charts.length} charts, ${f.mermaid.length} Mermaid`)
      break
    case 'none':
      choice = f.charts.length === 0 && f.mermaid.length === 0 && f.tables === 0
      if (!choice) reasons.push(`wanted a sentence only: ${f.tables} tables, ${f.charts.length} charts, ${f.mermaid.length} Mermaid`)
      break
    case 'diagram':
      choice = f.charts.length === 0 && f.mermaid.length > 0 && f.mermaid.every(m => e.types.includes(m.type))
      if (!choice) reasons.push(`wanted a Mermaid ${e.types.join(' or ')}: got ${f.mermaid.map(m => m.type).join(', ') || 'no Mermaid'}, ${f.charts.length} charts`)
      break
  }

  if (e.kind !== 'chart') return { choice, valid, type: null, titled: null, sourced: null, titles: [], figureChars, reasons }
  const misfits = read.filter(b => !e.fits(b))
  const type = read.length > 0 && misfits.length === 0
  if (read.length > 0 && !type) reasons.push(`wanted ${e.wants}: got ${misfits.map(describe).join('; ')}`)
  const titled = read.length > 0 && read.every(b => b.title !== undefined)
  const sourced = read.length > 0 && read.every(b => b.source !== undefined)
  if (read.length > 0 && !titled) reasons.push('a chart has no title')
  if (read.length > 0 && !sourced) reasons.push('a chart has no source line')
  return { choice, valid, type, titled, sourced, titles: read.flatMap(b => (b.title === undefined ? [] : [b.title])), figureChars, reasons }
}

function describe(b: ChartBlock): string {
  const flags = [b.stacked && 'stacked', b.horizontal && 'horizontal', b.lineSeries.length > 0 && `line: ${b.lineSeries.join(', ')}`].filter(Boolean)
  return `${b.type}${flags.length > 0 ? ` (${flags.join(', ')})` : ''} with ${b.columns.length} series`
}
