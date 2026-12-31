// A finished run's report: report.json with every number, and README.md with the tables.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { JOB_NAMES, JOBS } from './cases.ts'
import { JUDGE } from './judge.ts'
import { usd, type Item } from './plan.ts'
import type { RunFiles } from './runner.ts'
import { agreed, survived, wordsKept, type Graded } from './score.ts'

const median = (xs: readonly number[]): number | null => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length === 0 ? null : (s[Math.floor((s.length - 1) / 2)]! + s[Math.ceil((s.length - 1) / 2)]!) / 2
}

/** What a set of a plan's pictures came to. `asked` counts the ones that were never sent too; every other count is of the graded pictures. */
export function tally(items: readonly Item[], { made, graded }: RunFiles) {
  const lines = items.flatMap(i => made.get(i.id) ?? [])
  const rows = items.flatMap(i => graded.get(i.id) ?? [])
  const count = (ok: (g: Graded) => boolean) => rows.filter(ok).length
  const read = rows.flatMap(g => g.lines)
  const cost = usd(lines.reduce((sum, l) => sum + l.micro, 0))
  const survivors = count(survived)
  return {
    asked: items.length, made: rows.length, survived: survivors,
    words: count(wordsKept), linesKept: read.filter(l => l.kept).length, lines: read.length,
    logo: count(g => agreed(g, 'logo')), colours: count(g => agreed(g, 'colours')), shape: count(g => agreed(g, 'shape')),
    /** The reader and the judge disagree on the words: a person should look. */
    wordsDisputed: count(g => wordsKept(g) !== agreed(g, 'words')),
    drift: median(rows.flatMap(g => g.drift.filter(d => d !== null))),
    seconds: median(lines.flatMap(l => ('file' in l ? [l.ms / 1000] : []))),
    costUsd: cost, usdEach: rows.length === 0 ? null : cost / rows.length, usdPerSurvivor: survivors === 0 ? null : cost / survivors,
  }
}

const of = (n: number, total: number): string => (total === 0 ? '-' : `${n}/${total} (${Math.round((100 * n) / total)}%)`)
const money = (n: number | null): string => (n === null ? '-' : `$${n.toFixed(3)}`)
const table = (head: readonly string[], rows: readonly (readonly string[])[]): string =>
  [head, head.map(() => '---'), ...rows].map(r => `| ${r.map(c => c.replaceAll('|', '\\|').replaceAll('\n', ' ')).join(' | ')} |`).join('\n')

export function buildReport(plan: readonly Item[], files: RunFiles, facts: { target: string; date: string; commit: string }) {
  const arms = [...new Map(plan.map(i => [i.arm.id, i.arm])).values()]
  return {
    ...facts, judge: JUDGE, pictures: tally(plan, files), judgeUsd: [...files.graded.values()].reduce((sum, g) => sum + g.judgeUsd, 0),
    arms: arms.map(arm => {
      const mine = plan.filter(i => i.arm.id === arm.id)
      return { id: arm.id, name: arm.name, ...tally(mine, files), jobs: Object.fromEntries(JOBS.map(job => [job, tally(mine.filter(i => i.case.job === job), files)])) }
    }),
    rows: plan.map(i => {
      const g = files.graded.get(i.id)
      return { id: i.id, arm: i.arm.id, case: i.case.id, rep: i.rep, made: files.made.get(i.id) ?? null, survived: g ? survived(g) : null, graded: g ?? null }
    }),
  }
}
export type Report = ReturnType<typeof buildReport>

export function renderReadme(r: Report): string {
  const lost = r.rows.flatMap(({ id, survived: ok, graded: g }) => (g === null || ok ? [] : [[
    id, g.lines.filter(l => !l.kept).map(l => `"${l.line}" read as ${l.nearest === null ? 'nothing like it' : `"${l.nearest}"`}`).join('; ') || 'all kept',
    [...new Set(g.verdicts.map(v => v.why))].join(' / '),
  ]]))
  const missing = r.rows.flatMap(row => ('file' in (row.made ?? {}) ? [] : [[row.id, row.made === null ? 'not sent' : 'why' in row.made ? row.made.why : 'the run stopped while it was out']]))
  return [
    `# Label survival, ${r.date}`,
    r.target === 'fake' ? '**Dry run: no model was called and nothing was spent. Every number below is made up.**' : `Commit ${r.commit}. ${r.pictures.made} of ${r.pictures.asked} pictures, $${r.pictures.costUsd.toFixed(2)} billed for them. The judge (${r.judge.model}, ${r.judge.effort} effort) ran on the seat: $${r.judgeUsd.toFixed(2)} at list price, not billed.`,
    'Survived: every line of the label read back exactly, and the judge saw the same logo, colours and shape in both orders. With this few pictures a model, a gap of a few pictures between two rows is chance.',
    '## By model',
    table(['Model', 'Made', 'Survived', 'Every line exact', 'Lines exact', 'Logo', 'Colours', 'Shape', 'Words disputed', 'Label colour drift (median ΔE)', 'Seconds (median)', 'Cost a picture', 'Cost a survivor'],
      r.arms.map(a => [a.name, `${a.made}/${a.asked}`, of(a.survived, a.made), of(a.words, a.made), of(a.linesKept, a.lines), of(a.logo, a.made), of(a.colours, a.made), of(a.shape, a.made), String(a.wordsDisputed), a.drift?.toFixed(1) ?? '-', a.seconds?.toFixed(0) ?? '-', money(a.usdEach), money(a.usdPerSurvivor)])),
    '## Survived, by job',
    table(['Model', ...JOBS.map(j => JOB_NAMES[j])], r.arms.map(a => [a.name, ...JOBS.map(j => of(a.jobs[j]!.survived, a.jobs[j]!.made))])),
    ...(lost.length > 0 ? ['## What changed', table(['Picture', 'Label lines', 'The judge'], lost)] : []),
    ...(missing.length > 0 ? ['## No picture', table(['Picture', 'Why'], missing)] : []),
    '## Files',
    '`run.json` holds every prompt, `made.jsonl` what each picture cost and its checksum, `graded.jsonl` each line read and both verdicts, `small/` a small copy of every picture. The full pictures are in `pictures/`, on the machine that ran it.',
  ].join('\n\n') + '\n'
}

export function writeReport(out: string, r: Report): void {
  writeFileSync(join(out, 'README.md'), renderReadme(r))
  writeFileSync(join(out, 'report.json'), `${JSON.stringify(r, null, 1)}\n`)
}
