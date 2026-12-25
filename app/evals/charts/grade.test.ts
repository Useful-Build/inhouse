import { describe, expect, it } from 'vitest'
import { CHART_CASES, CHART_GROUPS, type ChartCase } from './cases.ts'
import { gradeAnswer, readFigures } from './grade.ts'

const byId = (id: string): ChartCase => {
  const c = CHART_CASES.find(x => x.id === id)
  if (!c) throw new Error(`no case ${id}`)
  return c
}
const fence = (word: string, body: string): string => `\`\`\`${word}\n${body}\n\`\`\``

describe('the charts set grader', () => {
  it('has unique case ids and runs every group', () => {
    expect(new Set(CHART_CASES.map(c => c.id)).size).toBe(CHART_CASES.length)
    expect(new Set(CHART_CASES.map(c => c.group))).toEqual(new Set(CHART_GROUPS))
  })

  it('reads chart blocks by any chart fence word, Mermaid by its first word, and tables only outside code', () => {
    const answer = [
      'Intro.', '',
      fence('chart', 'type: line\ntitle: Up\nday,Orders\n2026-12-01,3\n2026-12-02,4'), '',
      fence('donut', 'title: Split\nchannel,USD\nWeb,3\nApp,4'), '',
      fence('mermaid', '%% a comment\nflowchart LR\n  A --> B'), '',
      fence('text', '| a | b |\n|---|---|\n| 1 | 2 |'), '',
      '| SKU | Stock |', '| --- | ---: |', '| TB-1L | 84 |', '| MB-GRY | 212 |',
    ].join('\n')
    const f = readFigures(answer)
    expect(f.charts.map(c => [c.fence, 'error' in c.read ? c.read.error : c.read.type])).toEqual([['chart', 'line'], ['donut', 'pie']])
    expect(f.mermaid.map(m => m.type)).toEqual(['flowchart'])
    expect(f.tables).toBe(1)
  })

  it('passes a ranking drawn as a titled, sourced horizontal bar chart', () => {
    const g = gradeAnswer(byId('RK1'), fence('chart', 'type: bar\nhorizontal: true\ntitle: Canvas Tote outsold everything\nsource: Shopify, November\nproduct,Units\nCanvas Tote,1120\nWool Socks,960'))
    expect(g).toMatchObject({ choice: true, valid: true, type: true, titled: true, sourced: true, titles: ['Canvas Tote outsold everything'] })
    expect(g.reasons).toEqual([])
  })

  it('fails numbers drawn as Mermaid xychart-beta, a block the reader refuses, and a missing source', () => {
    expect(gradeAnswer(byId('TR1'), fence('mermaid', 'xychart-beta\n  x-axis [a, b]\n  line [1, 2]'))).toMatchObject({ choice: false, valid: null })
    const refused = gradeAnswer(byId('TR1'), fence('chart', 'type: line\nunit: units sold\nday,Orders\n2026-12-01,3'))
    expect(refused).toMatchObject({ choice: true, valid: false, type: false })
    expect(refused.reasons[0]).toMatch(/^chart block refused: bad_option/)
    expect(gradeAnswer(byId('TR1'), fence('chart', 'type: line\ntitle: Up\nday,Orders\n2026-12-01,3'))).toMatchObject({ type: true, sourced: false })
  })

  it('fails a ranking drawn upright, and orders and revenue on one chart', () => {
    expect(gradeAnswer(byId('RK1'), fence('chart', 'type: bar\ntitle: T\nsource: S\nproduct,Units\nA,1\nB,2'))).toMatchObject({ type: false })
    const one = fence('chart', 'type: bar\ntitle: T\nsource: S\nline: Revenue\nweek,Orders,Revenue\n2026-11-03,600,31200')
    expect(gradeAnswer(byId('CO2'), one)).toMatchObject({ type: false })
    const two = [fence('chart', 'type: bar\ntitle: T\nsource: S\nweek,Orders\n2026-11-03,600'), fence('chart', 'type: line\ntitle: T\nsource: S\nunit: USD\nweek,Revenue\n2026-11-03,31200')].join('\n\n')
    expect(gradeAnswer(byId('CO2'), two)).toMatchObject({ type: true })
  })

  it('passes bars with the average as a line, and two lines, for the combo case', () => {
    const bars = fence('chart', 'type: bar\nline: 7-day average\ntitle: T\nsource: S\nday,Orders,7-day average\n2026-12-07,96,119')
    const lines = fence('chart', 'type: line\ntitle: T\nsource: S\nday,Orders,7-day average\n2026-12-07,96,119')
    expect(gradeAnswer(byId('CO1'), bars).type).toBe(true)
    expect(gradeAnswer(byId('CO1'), lines).type).toBe(true)
  })

  it('wants a table for exact lookups, a sentence for one number, and Mermaid for a process', () => {
    const table = '| SKU | Stock |\n|---|---|\n| TB-1L | 84 |'
    expect(gradeAnswer(byId('TB1'), table).choice).toBe(true)
    expect(gradeAnswer(byId('TB1'), 'TB-1L has 84.').choice).toBe(false)
    expect(gradeAnswer(byId('TB2'), table).choice).toBe(true)
    expect(gradeAnswer(byId('TB2'), 'Up 16%.').choice).toBe(true)
    expect(gradeAnswer(byId('NO1'), 'You got 143 orders yesterday.').choice).toBe(true)
    expect(gradeAnswer(byId('NO1'), table).choice).toBe(false)
    expect(gradeAnswer(byId('DG1'), fence('mermaid', 'flowchart TD\n  A --> B')).choice).toBe(true)
    expect(gradeAnswer(byId('DG2'), fence('mermaid', 'gantt\n  title Plan')).choice).toBe(true)
    expect(gradeAnswer(byId('DG2'), fence('mermaid', 'flowchart TD\n  A --> B')).choice).toBe(false)
  })
})
