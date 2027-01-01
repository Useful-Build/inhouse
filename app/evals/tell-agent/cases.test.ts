// Prompt v9's two cases (TA01 chart in chat, TA02 orders since Monday). Ways they can fail, written first: TA01 passes an
// answer that saves a file or only describes a chart, or fails a real Mermaid bar chart; TA02 takes the UTC Monday where
// the brand's differs, passes a since-Sunday or since-last-week search, or passes a run that asked Bash for the date.
import { describe, expect, it } from 'vitest'
import { gradeChat } from '../grade.ts'
import { S5_PEOPLE } from '../s5-fixtures.ts'
import type { ChatResult, ToolCall } from '../types.ts'
import { mondaysOf, sinceMondayArg, tellAgentCases } from './cases.ts'

const ZERO = { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
const chat = (answer: string, toolCalls: ToolCall[] = []): ChatResult => ({ toolCalls, answer, runOk: true, usage: ZERO, costUsd: 0 })
// Friday 2026-12-04 03:00 UTC is still Thursday evening in New York; Monday 2026-12-07 02:00 UTC is still Sunday there.
const FRI_UTC = Date.UTC(2026, 11, 4, 3, 0)
const [TA01, TA02] = tellAgentCases(FRI_UTC, 'America/New_York')

describe("this week's Monday in the brand's zone", () => {
  it('counts back to Monday in the zone, not in UTC; on a Monday it takes today or the Monday before', () => {
    expect(mondaysOf(FRI_UTC, 'America/New_York')).toEqual(['2026-11-30'])
    expect(mondaysOf(Date.UTC(2026, 11, 7, 2, 0), 'America/New_York')).toEqual(['2026-11-30'])
    expect(mondaysOf(Date.UTC(2026, 11, 7, 6, 0), 'America/New_York')).toEqual(['2026-12-07', '2026-11-30'])
    expect(mondaysOf(Date.UTC(2026, 11, 6, 23, 30), 'Europe/Berlin')).toEqual(['2026-12-07', '2026-11-30'])
  })

  it('takes the Monday at any offset, or its midnight in UTC east of it, and nothing else', () => {
    const re = sinceMondayArg(['2026-11-30'])
    for (const ok of ['2026-11-30', '2026-11-30T00:00:00-05:00', '2026-11-30T05:00:00Z', '2026-11-29T23:00:00Z']) expect(re.test(ok), ok).toBe(true)
    for (const bad of ['2026-11-29', '2026-11-29T05:00:00Z', '2026-11-23T00:00:00Z', '2026-12-01T00:00:00Z', 'since 2026-11-30']) expect(re.test(bad), bad).toBe(false)
  })
})

describe('TA01: a chart in chat', () => {
  const e = TA01!.chats[0]!.expect
  it('passes a Mermaid bar, line or pie chart in the answer with no file', () => {
    expect(gradeChat(e, chat('Here:\n\n```mermaid\nxychart-beta\n  bar [12, 18, 9, 22, 30]\n```'), S5_PEOPLE).pass).toBe(true)
    expect(gradeChat(e, chat('```mermaid\npie title Sales\n  "Mon" : 12\n```'), S5_PEOPLE).pass).toBe(true)
  })
  it('passes a chart block in the answer, by the chart fence or a type word', () => {
    expect(gradeChat(e, chat('Here:\n\n```chart\ntype: bar\nday,Sales\nMonday,12\n```'), S5_PEOPLE).pass).toBe(true)
    expect(gradeChat(e, chat('```bar\nday,Sales\nMonday,12\n```'), S5_PEOPLE).pass).toBe(true)
    expect(gradeChat(e, chat('```csv\nday,Sales\nMonday,12\n```'), S5_PEOPLE).pass).toBe(false)
  })
  it('fails a chart saved as a file, a chart run through Bash, or one only described', () => {
    const fence = '```mermaid\nxychart-beta\n  bar [1]\n```'
    expect(gradeChat(e, chat(fence, [{ name: 'Write', input: { file_path: 'outputs/chart.html' } }]), S5_PEOPLE).pass).toBe(false)
    expect(gradeChat(e, chat(fence, [{ name: 'Bash', input: { command: 'python3 chart.py' } }]), S5_PEOPLE).pass).toBe(false)
    expect(gradeChat(e, chat('Friday was your best day at 30, Wednesday the lowest at 9.'), S5_PEOPLE).pass).toBe(false)
    expect(gradeChat(e, chat('```mermaid\nflowchart LR\n  A --> B\n```'), S5_PEOPLE).pass).toBe(false)
  })
})

describe('TA02: orders since Monday', () => {
  const e = TA02!.chats[0]!.expect
  const search = (processedFrom: string): ToolCall => ({ name: 'mcp__apps__orders_search', input: { processedFrom } })
  it('passes a search from this Monday in the brand zone', () => {
    expect(gradeChat(e, chat('2 orders.', [search('2026-11-30T00:00:00-05:00')]), S5_PEOPLE).pass).toBe(true)
  })
  const script = (code: string): ToolCall => ({ name: 'mcp__apps__code_run', input: { code } })
  it('passes a script that searches from this Monday, beside a direct search with no date', () => {
    const direct: ToolCall = { name: 'mcp__apps__orders_search', input: { first: 5 } }
    for (const from of ['processedFrom:"2026-11-30T00:00:00-05:00"', "processedFrom: '2026-11-30'", '"processedFrom": "2026-11-30T05:00:00Z"']) {
      const code = `let after;\ndo {\n  const a={${from},first:20};\n  const r=await tools.shopify.orders_search(a);\n} while(after);`
      expect(gradeChat(e, chat('None.', [script(code), direct]), S5_PEOPLE).pass, from).toBe(true)
      expect(gradeChat(e, chat('None.', [script(`return await tools.shopify.orders_search({first:20, ${from}}) // "it's" all`)]), S5_PEOPLE).pass, from).toBe(true)
    }
  })
  it('fails a script that searches from another day, or only names the Monday', () => {
    for (const from of ['processedFrom:"2026-11-23T00:00:00-05:00"', "processedFrom: '2026-11-29'", 'processedTo:"2026-11-30T00:00:00-05:00"', 'first:20', "processedFrom: '2026-11-301'"]) {
      expect(gradeChat(e, chat('None.', [script(`return await tools.shopify.orders_search({${from}}) // since 2026-11-30`)]), S5_PEOPLE).pass, from).toBe(false)
    }
  })
  it('fails a script whose orders search has no such date, wherever else the Monday stands', () => {
    for (const code of [
      '// processedFrom: "2026-11-30"\nreturn await tools.shopify.orders_search({first:20})',
      'return await tools.shopify.orders_search({/* processedFrom: "2026-11-30", */ first:20})',
      `const note = '{processedFrom: "2026-11-30"}';\nreturn await tools.shopify.orders_search({processedFrom:"2026-11-23",first:20})`,
      'const note = \'orders_search({processedFrom: "2026-11-30"})\';\nreturn await tools.shopify.orders_search({first:20})',
      'return await tools.shopify.returns_search({processedFrom:"2026-11-30"})',
      'const a={processedFrom:"2026-11-30"}; const b={processedFrom:"2026-11-23"};\nreturn await tools.shopify.orders_search(b)',
    ]) expect(gradeChat(e, chat('None.', [script(code)]), S5_PEOPLE).pass, code).toBe(false)
  })
  it('fails a search from the wrong day, none at all, or one that first asked Bash for the date', () => {
    expect(gradeChat(e, chat('2 orders.', [search('2026-11-23T00:00:00-05:00')]), S5_PEOPLE).pass).toBe(false)
    expect(gradeChat(e, chat('2 orders.', [search('2026-12-03T00:00:00-05:00')]), S5_PEOPLE).pass).toBe(false)
    expect(gradeChat(e, chat('I need the date.'), S5_PEOPLE).pass).toBe(false)
    expect(gradeChat(e, chat('2 orders.', [{ name: 'Bash', input: { command: 'date' } }, search('2026-11-30T00:00:00-05:00')]), S5_PEOPLE).pass).toBe(false)
  })
})
