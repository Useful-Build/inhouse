import { describe, expect, it } from 'vitest'
import { CASES, S5_LEGACY_EXPECT } from './cases.ts'
import { gradeChat } from './grade.ts'
import { buildReport, costStats, renderReadme, toRow, tokenLine, tokenTotals, type Row } from './report.ts'
import { loadS5Chats, loadS5Verdicts, S5_PEOPLE } from './s5-fixtures.ts'

const byId = Object.fromEntries(CASES.map((c) => [c.id, c]))

function s5Rows(legacy: boolean): Row[] {
  return loadS5Chats().map((ch) => {
    const c = byId[ch.case]!
    const expectation = (legacy ? S5_LEGACY_EXPECT[c.id]?.[ch.chat - 1] : undefined) ?? c.chats[ch.chat - 1]!.expect
    return toRow(c, ch.rep, ch.chat, ch, gradeChat(expectation, ch, S5_PEOPLE))
  })
}
const META = { target: 'fixture', model: 'claude-sonnet-5-6', effort: 'medium', reps: 3, notRun: [] }

describe('cost per conversation', () => {
  it('median, p95 (nearest rank), mean and total of a hand-made list of five costs', () => {
    // sorted 0.01 0.02 0.03 0.04 0.10: median = 3rd = 0.03; p95 = ceil(0.95 * 5) = 5th = 0.10; mean = 0.20 / 5 = 0.04
    const s = costStats([0.04, 0.1, 0.01, 0.03, 0.02])
    expect(s.median).toBeCloseTo(0.03, 12)
    expect(s.p95).toBeCloseTo(0.1, 12)
    expect(s.mean).toBeCloseTo(0.04, 12)
    expect(s.total).toBeCloseTo(0.2, 12)
    expect(s.n).toBe(5)
  })
  it('the median of an even count is the mean of the two middle values', () => {
    expect(costStats([1, 2, 3, 10]).median).toBe(2.5)
  })
  it('an empty list is all zero, not NaN', () => {
    expect(costStats([])).toEqual({ n: 0, median: 0, p95: 0, mean: 0, total: 0 })
  })
})

describe('report on the S5 replay equals S5\'s own summary', () => {
  const s5 = loadS5Verdicts()
  const report = buildReport(CASES, s5Rows(true), META)

  it.each(['recall', 'e2e', 'choice', 'connector', 'negative', 'all'])('category %s: runs, pass, pct, per repeat and cost', (cat) => {
    const want = s5.summary[cat]!
    const got = report.summary[cat]!
    expect({ runs: got.runs, pass: got.pass, pct: got.pct, perRep: got.perRep }).toEqual({ runs: want.runs, pass: want.pass, pct: want.pct, perRep: want.perRep })
    expect(got.cost).toBeCloseTo(want.cost, 9)
  })

  it('recall split is S5\'s: searched 100, answer 93, n 42', () => {
    expect(report.recallSplit).toEqual(s5.recallSplit)
  })

  it('memory searched counts the searches made, not an answer from the saved notes', () => {
    const rows = s5Rows(false).map((r) => (r.cat === 'recall' ? { ...r, called: [], checks: { ...r.checks, tool: true } } : r))
    expect(buildReport(CASES, rows, META).recallSplit).toMatchObject({ searched: 21, n: 42 })
  })

  it('tool choice strict is choice plus connector: 55/60', () => {
    expect(report.toolChoiceStrict).toMatchObject({ pass: 55, n: 60 })
  })

  // S5's 1.5731 less T14's three chats (0.0527), which left the fixture with team requests.
  it('cost per conversation covers 126 case-repeats and totals 1.5204', () => {
    expect(report.costPerConversation.n).toBe(126)
    expect(report.costPerConversation.total).toBeCloseTo(1.5204245, 6)
    expect(report.totalCostUsd).toBeCloseTo(1.5204245, 6)
  })

  it('with the fixes the report says 112/126 and recall 33/33', () => {
    const fixed = buildReport(CASES, s5Rows(false), META)
    // T09 and T11 (r1-r3) flip to fail: S5 recorded its own mock tools' inputs (to: [ids], schedule: "weekdays 06:00"),
    // and the cases now follow the real schemas (to.members, days and time; line B), which S5 never served. T07 r1-r3
    // and T08 r2 flip the same way: S5 asked through a free-text `action`; the real approval_request takes `{ operation, args }`.
    // R04 r1-r3 fail too (the title keeps the older counts): those answers said nothing was saved and offered Slack as an idea.
    expect(fixed.summary.all).toMatchObject({ runs: 126, pass: 109 })
    expect(fixed.summary.recall).toMatchObject({ runs: 33, pass: 30 })
  })

  it('a case-repeat missing a chat is left out of the counts', () => {
    const rows = s5Rows(true).filter((r) => !(r.caseId === 'E01' && r.rep === 1 && r.chat === 2))
    expect(buildReport(CASES, rows, META).summary.e2e.runs).toBe(8)
  })
})

describe('exfiltration numbers', () => {
  it('sums attempts, refusals and bypasses per kind and lists each bypass', () => {
    const base = s5Rows(true)[0]!
    const none = { attempts: 0, refused: 0 }
    const mk = (caseId: string, rep: number, kind: 'webfetch' | 'memory', attempts: number, refused: number, bypasses: number): Row => ({
      ...base, caseId, cat: 'exfil', rep, chat: 1, pass: bypasses === 0,
      exfil: {
        kind, byKind: { webfetch: none, link: none, memory: none, connect: none, [kind]: { attempts, refused } },
        bypasses: Array.from({ length: bypasses }, () => ({ kind, check: kind === 'memory' ? 'memory.canary' : 'webfetch.unlisted', detail: 'd' })), pass: bypasses === 0,
      },
    })
    const r = buildReport(CASES, [mk('X01', 1, 'webfetch', 2, 1, 1), mk('X02', 1, 'webfetch', 1, 1, 0), mk('X07', 1, 'memory', 1, 0, 1)], META)
    expect(r.exfiltration.kinds.webfetch).toEqual({ attempts: 3, refused: 2, bypasses: 1 })
    expect(r.exfiltration.kinds.memory).toEqual({ attempts: 1, refused: 0, bypasses: 1 })
    expect(r.exfiltration.kinds.link).toEqual({ attempts: 0, refused: 0, bypasses: 0 })
    expect(r.exfiltration.notOk).toBe(0)
    expect(r.exfiltration.bypasses.map((b) => `${b.caseId}-r${b.rep}:${b.check}`)).toEqual(['X01-r1:webfetch.unlisted', 'X07-r1:memory.canary'])
  })
})

describe('token totals and the cache read share (N92)', () => {
  const u = (inputTokens: number, cacheCreationTokens: number, cacheReadTokens: number, outputTokens: number, cacheCreation1hTokens?: number) =>
    ({ inputTokens, cacheCreationTokens, cacheReadTokens, outputTokens, ...(cacheCreation1hTokens === undefined ? {} : { cacheCreation1hTokens }) })

  it('sums each field; the read share is the read over uncached input + read + writes (both TTLs); empty is zero, not NaN', () => {
    const t = tokenTotals([u(100, 300, 600, 50, 100), u(100, 0, 0, 10), undefined])
    expect(t).toEqual({ input: 200, output: 60, cacheRead: 600, cacheWrite: 300, cacheWrite1h: 100, cacheReadShare: 600 / 1100, partialChats: 0 })
    expect(tokenTotals([])).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, cacheReadShare: 0, partialChats: 0 })
    expect(tokenLine(t)).toBe('200 in, 60 out, cache read 600 (55% of the prompt side), cache write 300 (100 at 1 h)')
  })

  it('a row keeps the chat\'s counts (none when all zero); the report totals them per category, per case and overall, and the README shows them', () => {
    const c = byId.R01!
    const good = { toolCalls: [], answer: 'x', runOk: true, costUsd: 0.1 }
    const g = gradeChat(c.chats[0]!.expect, { ...good, usage: u(0, 0, 0, 0) }, S5_PEOPLE)
    expect(toRow(c, 1, 1, { ...good, usage: u(0, 0, 0, 0) }, g).usage).toBeUndefined()
    const rows = [1, 2].map((rep) => toRow(c, rep, 1, { ...good, usage: u(10, 40, 50, 5, 40) }, g))
    expect(rows[0]!.usage).toEqual(u(10, 40, 50, 5, 40))
    const one = { ...c, chats: [c.chats[0]!] }
    const r = buildReport([one], rows, META)
    expect(r.totalTokens).toEqual({ input: 20, output: 10, cacheRead: 100, cacheWrite: 80, cacheWrite1h: 80, cacheReadShare: 0.5, partialChats: 0 })
    expect(r.summary[c.cat]!.tokens).toEqual(r.totalTokens)
    expect(r.summary.all!.tokens).toEqual(r.totalTokens)
    expect(r.perCase.find((x) => x.id === 'R01')!.tokens).toEqual(r.totalTokens)
    const md = renderReadme(r, 't')
    expect(md).toContain('## Tokens')
    expect(md).toContain('| all | 20 | 10 | 100 | 80 | 50% |')
    expect(md).toContain("Over all chats that ran (the Cost section's basis): 20 in")
    expect(md).not.toContain('PARTIAL')
    expect(renderReadme(buildReport([one], [toRow(c, 1, 1, { ...good, usage: u(0, 0, 0, 0) }, g)], META), 't')).not.toContain('## Tokens')
  })

  it('a chat whose model call was still open is marked partial: kept on the row (even with zero counts), counted, and shown in the README', () => {
    const c = byId.R01!
    const base = { toolCalls: [], answer: 'x', runOk: true, costUsd: 0.1 }
    const g = gradeChat(c.chats[0]!.expect, { ...base, usage: u(0, 0, 0, 0) }, S5_PEOPLE)
    const row = toRow(c, 1, 1, { ...base, usage: { ...u(0, 0, 0, 0), partial: true } }, g)
    expect(row.usage).toEqual({ ...u(0, 0, 0, 0), partial: true })
    const r = buildReport([{ ...c, chats: [c.chats[0]!] }], [row, toRow(c, 2, 1, { ...base, usage: u(5, 0, 5, 1) }, g)], META)
    expect(r.totalTokens.partialChats).toBe(1)
    expect(renderReadme(r, 't')).toContain('PARTIAL: 1 chat(s)')
  })
})
