// The whole run on the fake target, so the paid path's request, bookkeeping, grading and report are proven for free.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { LABEL_CASES } from './cases.ts'
import { fakeTarget } from './fake.ts'
import { ARMS, planOf, usd, worstOf, type Item } from './plan.ts'
import { buildReport, renderReadme, writeReport } from './report.ts'
import { runLabels as run, type MadeLine, type RunOptions, type Target } from './runner.ts'

let out: string
beforeEach(() => { out = mkdtempSync(join(tmpdir(), 'label-survival-')) })
afterEach(() => { rmSync(out, { recursive: true }) })

const runLabels = (o: Omit<RunOptions, 'pictures'>) => run({ ...o, pictures: join(out, 'pictures') })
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

it('stops asking when pictures bill more than they should, and is not finished', async () => {
  const budgetUsd = usd(worstOf(small))
  const honest = fakeTarget('keeps')
  const { asked, target } = counted({ make: async i => ({ ...await honest.make(i), micro: i.worstMicro * 3 }) })
  await expect(runLabels({ target, plan: small, out, budgetUsd })).rejects.toThrow(/NOT FINISHED.*budget ran out/)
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
  const shared = plan.filter(i => i.arm === good && i.case.job !== 'mask')
  expect(report.arms.find(a => a.id === good.id)!.shared).toMatchObject({ survived: shared.length })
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

it('compares models on the jobs they share: a mask earns its model nothing in the headline', async () => {
  const [flux, other] = [ARMS.find(a => a.model.takes.includes('mask'))!, ARMS.find(a => !a.model.takes.includes('mask'))!]
  const plan = planOf([flux, other], LABEL_CASES, 1)
  const [keeps, breaks] = [fakeTarget('keeps'), fakeTarget('breaks')]
  const masked = (path: string) => path.includes('_mask-')
  const target: Target = {
    ...keeps, read: p => (masked(p) ? keeps : breaks).read(p),
    judge: (photos, picture, first) => (masked(picture) ? keeps : breaks).judge(photos, picture, first),
  }
  const report = buildReport(plan, await runLabels({ target, plan, out, budgetUsd: enough }), FACTS)
  const row = report.arms.find(a => a.id === flux.id)!
  expect(row.shared).toMatchObject({ asked: 20, made: 20, survived: 0 })
  expect(row.shared.asked).toBe(report.arms.find(a => a.id === other.id)!.shared.asked)
  expect(row.jobs.mask).toMatchObject({ asked: 6, survived: 6 })
  const readme = renderReadme(report)
  const [headline, mask] = [readme.slice(readme.indexOf('## By model'), readme.indexOf('## Survived')), readme.slice(readme.indexOf('## New background, with a mask'))]
  expect(headline).toContain(`| ${flux.name} | 20/20 | 0/20 (0%) |`)
  expect(mask).toContain(`| ${flux.name} | 6/6 | 6/6 (100%) |`)
})

it('stops the whole run when the credits run out, says it is not finished, and goes on where it was', async () => {
  const plan = planOf(ARMS.slice(0, 2), LABEL_CASES, 1)
  const honest = fakeTarget('keeps')
  let left = 5
  const first = counted({ make: async i => (left-- > 0 ? honest.make(i) : { bytes: null, ending: null, micro: 0, ms: 1, why: '402: Insufficient credits', again: true, account: true }) })
  await expect(runLabels({ target: first.target, plan, out, budgetUsd: enough })).rejects.toThrow(/NOT FINISHED.*Insufficient credits/)
  // Only what was already out when the first refusal came.
  expect(first.asked.length).toBeLessThanOrEqual(5 + 4)
  expect(readdirSync(out)).not.toContain('report.json')
  expect(readFileSync(join(out, 'README.md'), 'utf8')).toContain('NOT FINISHED')

  const second = counted()
  const files = await runLabels({ target: second.target, plan, out, budgetUsd: enough })
  expect(second.asked).toHaveLength(plan.length - 5)
  expect(buildReport(plan, files, FACTS).pictures).toMatchObject({ asked: plan.length, made: plan.length })
})

it('is not finished while a refusal that can pass is open, unless it is told to finish without', async () => {
  const honest = fakeTarget('keeps')
  const lost = small[2]!.id
  const { target } = counted({ make: async i => (i.id === lost ? { bytes: null, ending: null, micro: 0, ms: 1, why: '429: Rate limited', again: true } : honest.make(i)) })
  await expect(runLabels({ target, plan: small, out, budgetUsd: enough })).rejects.toThrow(/NOT FINISHED: 1 of 6.*Rate limited/)
  const after = counted()
  const files = await runLabels({ target: after.target, plan: small, out, budgetUsd: enough, finish: true })
  expect(after.asked).toEqual([])
  const report = buildReport(small, files, FACTS)
  expect(report.pictures).toMatchObject({ asked: 6, made: 5 })
  expect(renderReadme(report)).toContain(`| ${lost} | 429: Rate limited |`)
})

it('judges every picture once with the photos first and once with the picture first', async () => {
  const honest = fakeTarget('keeps')
  const orders = new Map<string, string[]>()
  const { target } = counted({ judge: (photos, picture, first) => { orders.set(picture, [...orders.get(picture) ?? [], first]); return honest.judge(photos, picture, first) } })
  await runLabels({ target, plan: small, out, budgetUsd: enough })
  expect([...orders.values()]).toEqual(small.map(() => ['photos', 'picture']))
})

it("lists a disputed label with what the judge said, and never starts in another run's pictures", async () => {
  const honest = fakeTarget('keeps')
  const { target } = counted({ judge: async (photos, picture, first) => { const j = await honest.judge(photos, picture, first); return { ...j, verdict: { ...j.verdict, words: 'changed', why: 'A line of small print was added.' } } } })
  const report = buildReport(small, await runLabels({ target, plan: small, out, budgetUsd: enough }), FACTS)
  expect(report.pictures).toMatchObject({ linesExact: small.length, survived: 0, wordsDisputed: small.length })
  expect(renderReadme(report)).toContain(`| ${small[0]!.id} | lost | every line exact | none | changed, changed | A line of small print was added. |`)
  await expect(run({ target: honest, plan: small, out: join(out, 'another'), pictures: join(out, 'pictures'), budgetUsd: enough })).rejects.toThrow('another run')
})
