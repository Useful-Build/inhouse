// Makes a run's pictures, then grades them. Every step is written down as it happens, so the same command in the same folder
// picks up a run that stopped: a picture that was paid for is never asked for again, and a graded one never judged again.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { photoOf } from './cases.ts'
import type { Judge } from './judge.ts'
import type { Maker } from './openrouter.ts'
import { usd, type Item } from './plan.ts'
import { readPhotos, type Reader } from './read.ts'
import { colourDrift, groundOf, readLines, type Graded } from './score.ts'

export interface Target {
  name: 'fake' | 'openrouter'
  make: Maker
  read: Reader
  judge: Judge
  /** Keeps a small copy of a picture for the repo. */
  small(from: string, to: string): Promise<void>
}

/** A picture's line in made.jsonl. `sent` goes in before the request, so one that was out when a run died still counts, at its most. */
export type MadeLine = { id: string; micro: number } & ({ sent: true } | { file: string; sha256: string; ms: number } | { why: string; ms: number })
export interface RunFiles { made: Map<string, MadeLine>; graded: Map<string, Graded> }

/** An arm is given up after this many failures in a row: a model that's refused here (no credits, not in this region) refuses them all. */
const GIVE_UP_AFTER = 3
const MAKE_LANES = 4
const JUDGE_LANES = 3

const linesOf = <T extends { id: string }>(path: string): Map<string, T> =>
  new Map(existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(l => l !== '').map(l => JSON.parse(l) as T).map(l => [l.id, l]) : [])
const append = (path: string, line: object): void => appendFileSync(path, `${JSON.stringify(line)}\n`)

export const spentMicro = (made: Iterable<MadeLine>): number => [...made].reduce((sum, l) => sum + l.micro, 0)

async function lanes<T>(n: number, items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: n }, async () => { while (next < items.length) await work(items[next++]!) }))
}

/** `budgetUsd`: what the pictures may cost in all, earlier starts of this run included. A plan that could pass it isn't started. */
export async function runLabels(o: { target: Target; plan: readonly Item[]; out: string; budgetUsd: number; log?: (line: string) => void }): Promise<RunFiles> {
  const { target, plan, out, log = () => {} } = o
  const at = (name: string) => join(out, name)
  if (existsSync(at('report.json'))) throw new Error(`${out} already holds a finished run; results are never overwritten`)
  const settings = JSON.stringify({ target: target.name, items: plan.map(i => ({ id: i.id, prompt: i.case.prompt, worstMicro: i.worstMicro })) }, null, 1)
  if (existsSync(at('run.json')) && readFileSync(at('run.json'), 'utf8') !== settings) throw new Error(`${out} holds a run of another plan; give this one its own --out`)

  const made = linesOf<MadeLine>(at('made.jsonl'))
  const todo = plan.filter(i => !made.has(i.id))
  let left = Math.round(o.budgetUsd * 1_000_000) - spentMicro(made.values())
  const most = todo.reduce((sum, i) => sum + i.worstMicro, 0)
  if (most > left) throw new Error(`refused: these ${todo.length} pictures could cost $${usd(most).toFixed(2)}, and the budget has $${usd(Math.max(0, left)).toFixed(2)} left`)

  const photos = await readPhotos(target.read, [...new Set(plan.flatMap(i => i.case.products))])
  mkdirSync(at('pictures'), { recursive: true })
  mkdirSync(at('small'), { recursive: true })
  writeFileSync(at('pictures/.gitignore'), '*\n')
  writeFileSync(at('run.json'), settings)

  const failures = new Map<string, number>()
  await lanes(MAKE_LANES, todo, async item => {
    // The second check is for an answer that billed more than its model's most.
    if ((failures.get(item.arm.id) ?? 0) >= GIVE_UP_AFTER || item.worstMicro > left) return
    left -= item.worstMicro
    append(at('made.jsonl'), { id: item.id, micro: item.worstMicro, sent: true } satisfies MadeLine)
    const m = await target.make(item)
    left += item.worstMicro - m.micro
    let line: MadeLine
    if (m.bytes === null) {
      line = { id: item.id, micro: m.micro, ms: m.ms, why: m.why ?? 'no picture' }
      failures.set(item.arm.id, (failures.get(item.arm.id) ?? 0) + 1)
    } else {
      const file = `${item.id}.${m.ending}`
      writeFileSync(at(`pictures/${file}`), m.bytes)
      line = { id: item.id, micro: m.micro, ms: m.ms, file, sha256: createHash('sha256').update(m.bytes).digest('hex') }
      failures.set(item.arm.id, 0)
    }
    append(at('made.jsonl'), line)
    made.set(item.id, line)
    log(`${item.id}: ${'why' in line ? `no picture (${line.why})` : 'made'}, $${usd(line.micro).toFixed(4)}`)
  })

  const graded = linesOf<Graded>(at('graded.jsonl'))
  const wrong: string[] = []
  const toGrade = plan.flatMap(item => {
    const line = made.get(item.id)
    return line && 'file' in line && !graded.has(item.id) ? [{ item, file: line.file }] : []
  })
  await lanes(JUDGE_LANES, toGrade, async ({ item, file }) => {
    // A seat out of its limit fails every session: stop asking.
    if (wrong.length >= GIVE_UP_AFTER) return
    const { products } = item.case
    const picture = at(`pictures/${file}`)
    try {
      await target.small(picture, at(`small/${item.id}.jpg`))
      const seen = await target.read(picture)
      const a = await target.judge(products.map(photoOf), picture, 'photos')
      const b = await target.judge(products.map(photoOf), picture, 'picture')
      const g: Graded = {
        id: item.id, lines: readLines(products.flatMap(p => p.lines), seen), verdicts: [a.verdict, b.verdict], judgeUsd: a.usd + b.usd,
        drift: products.map(p => {
          const [was, is] = [groundOf(p.lines[0]!, photos.get(p.id)!), groundOf(p.lines[0]!, seen)]
          return was && is ? Math.round(colourDrift(was, is) * 10) / 10 : null
        }),
      }
      append(at('graded.jsonl'), g)
      graded.set(item.id, g)
      log(`${item.id}: graded`)
    } catch (e) {
      wrong.push(`${item.id}: ${e instanceof Error ? e.message : String(e)}`)
    }
  })
  if (wrong.length > 0) throw new Error(`${toGrade.filter(t => !graded.has(t.item.id)).length} pictures aren't graded yet (${wrong.join('; ')}). Run the same command again: it pays for nothing twice`)
  return { made, graded }
}
