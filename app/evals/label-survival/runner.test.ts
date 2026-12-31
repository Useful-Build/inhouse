// The whole run on the fake target, so the paid path's request, bookkeeping, grading and report are proven for free.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { LABEL_CASES } from './cases.ts'
import { fakeTarget } from './fake.ts'
import type { Made } from './openrouter.ts'
import { ARMS, planOf, usd, worstOf, type Item } from './plan.ts'
import { buildReport, renderReadme, writeReport } from './report.ts'
import { runLabels, type MadeLine, type Target } from './runner.ts'

let out: string
beforeEach(() => { out = mkdtempSync(join(tmpdir(), 'label-survival-')) })
afterEach(() => { rmSync(out, { recursive: true }) })

const FACTS = { target: 'fake', date: '2026-12-31', commit: 'test' }
const whole = planOf(ARMS, LABEL_CASES, 1)
/** One arm on the six new backgrounds. */
const small = planOf(ARMS.slice(0, 1), LABEL_CASES.filter(c => c.job === 'background'), 1)
const enough = usd(worstOf(whole))
/** The fake target, counting what it's asked. */
const counted = (o: Partial<Target> = {}) => {
  const asked: string[] = []
  const target = { ...fakeTarget('keeps'), ...o }
  return { asked, target: { ...target, make: async (i: Item) => { asked.push(i.id); return target.make(i) } } }
}
const madeLines = (): MadeLine[] => readFileSync(join(out, 'made.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as MadeLine)

it('makes, grades and reports every picture of the full plan, and marks it a dry run', async () => {
  const files = await runLabels({ target: fakeTarget('keeps'), plan: whole, out, budgetUsd: enough })
  const report = buildReport(whole, files, FACTS)
  writeReport(out, report)
  expect(report.pictures).toMatchObject({ asked: whole.length, made: whole.length, survived: whole.length, wordsDisputed: 0, drift: 0 })
  expect(report.arms.map(a => a.id)).toEqual(ARMS.map(a => a.id))
  expect(readdirSync(out).sort()).toEqual(['README.md', 'graded.jsonl', 'made.jsonl', 'pictures', 'report.json', 'run.json', 'small'])
  const readme = readFileSync(join(out, 'README.md'), 'utf8')
  expect(readme).toContain('Dry run')
  for (const arm of ARMS) expect(readme).toContain(`| ${arm.name} |`)
})

it('fails every label that comes back misread or with another logo, and shows what was read', async () => {
  const files = await runLabels({ target: fakeTarget('breaks'), plan: small, out, budgetUsd: enough })
  const report = buildReport(small, files, FACTS)
  expect(report.pictures).toMatchObject({ made: small.length, survived: 0, words: 0, logo: 0, colours: small.length })
  expect(renderReadme(report)).toContain('"TOLVANNE" read as "TLVANNE"')
})

it('sends nothing when the plan could pass the budget', async () => {
  const { asked, target } = counted()
  await expect(runLabels({ target, plan: small, out, budgetUsd: usd(worstOf(small)) - 0.001 })).rejects.toThrow('refused')
  expect(asked).toEqual([])
})

it('stops before the budget is passed when pictures bill more than they should', async () => {
  const budgetUsd = usd(worstOf(small))
  const dear = async (i: Item): Promise<Made> => ({ bytes: null, ending: null, micro: i.worstMicro * 3, ms: 1, why: 'dear' })
  const { asked, target } = counted({ make: dear })
  await runLabels({ target, plan: small, out, budgetUsd })
  expect(asked.length).toBeLessThan(small.length)
})

it("sends nothing when the reader can't read a product's own photo", async () => {
  const { asked, target } = counted({ read: async () => [{ text: 'TOLVANNE', ground: [0, 0, 0] }] })
  await expect(runLabels({ target, plan: small, out, budgetUsd: enough })).rejects.toThrow('misreads')
  expect(asked).toEqual([])
})

it('gives up a model that keeps refusing, and still tries the others', async () => {
  const plan = planOf(ARMS.slice(0, 2), LABEL_CASES, 1)
  const [bad, good] = [ARMS[0]!, ARMS[1]!]
  const honest = fakeTarget('keeps')
  const { asked, target } = counted({ make: async i => (i.arm.id === bad.id ? { bytes: null, ending: null, micro: 0, ms: 1, why: '403: no' } : honest.make(i)) })
  const files = await runLabels({ target, plan, out, budgetUsd: enough })
  expect(asked.filter(id => id.startsWith(bad.id)).length).toBeLessThan(plan.filter(i => i.arm === bad).length)
  const report = buildReport(plan, files, FACTS)
  expect(report.arms.find(a => a.id === good.id)).toMatchObject({ survived: plan.filter(i => i.arm === good).length })
  expect(renderReadme(report)).toContain('403: no')
})

it('picks up a stopped run: no picture is paid for or judged twice, and one that was out counts at its most', async () => {
  const honest = fakeTarget('keeps')
  let sessions = 0
  const first = counted({ judge: async (...a) => { if (++sessions > 4) throw new Error('the seat is out of its limit'); return honest.judge(...a) } })
  await expect(runLabels({ target: first.target, plan: small, out, budgetUsd: enough })).rejects.toThrow('Run the same command again')
  const lost = small[0]!
  const kept = madeLines().filter(l => l.id !== lost.id)
  writeFileSync(join(out, 'made.jsonl'), [...kept, { id: lost.id, micro: lost.worstMicro, sent: true }].map(l => `${JSON.stringify(l)}\n`).join(''))

  const second = counted()
  const files = await runLabels({ target: second.target, plan: small, out, budgetUsd: enough })
  expect(second.asked).toEqual([])
  const report = buildReport(small, files, FACTS)
  expect(report.rows.find(r => r.id === lost.id)!.made).toEqual({ id: lost.id, micro: lost.worstMicro, sent: true })
  expect(files.graded.size).toBeGreaterThanOrEqual(small.length - 1)
})

it("refuses a folder that holds a finished run, or another plan's", async () => {
  const files = await runLabels({ target: fakeTarget('keeps'), plan: small, out, budgetUsd: enough })
  await expect(runLabels({ target: fakeTarget('keeps'), plan: small.slice(1), out, budgetUsd: enough })).rejects.toThrow('another plan')
  writeReport(out, buildReport(small, files, FACTS))
  await expect(runLabels({ target: fakeTarget('keeps'), plan: small, out, budgetUsd: enough })).rejects.toThrow('never overwritten')
})
