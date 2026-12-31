// Makes a run's pictures, then grades them. Every step is written down as it happens, so the same command in the same folder
// picks up a run that stopped: a picture that was paid for is never asked for again, and a graded one never judged again. A run
// with a picture still worth asking for isn't finished, and gets no report.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { photoOf } from './cases.ts'
import type { Judge } from './judge.ts'
import type { Maker } from './openrouter.ts'
import { usd, type Item } from './plan.ts'
import { readPhotos, type Reader } from './read.ts'
import { colourDrift, groundOf, readLabel, type Graded } from './score.ts'

export interface Target {
  name: 'fake' | 'openrouter'
  make: Maker
  read: Reader
  judge: Judge
  /** Keeps a small copy of a picture for the repo. */
  small(from: string, to: string): Promise<void>
}

/** A picture's line in made.jsonl. `sent` goes in before the request, so one that was out when a run died still counts, at its most. `again`: asked for again when the run goes on. */
export type MadeLine = { id: string; micro: number } & ({ sent: true } | { file: string; sha256: string; ms: number } | { why: string; ms: number; again?: true })
export interface RunFiles { made: Map<string, MadeLine>; graded: Map<string, Graded> }

/** An arm is given up after this many failures in a row: a model that's refused here (not in this region) refuses them all. */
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

export interface RunOptions {
  target: Target
  plan: readonly Item[]
  out: string
  /** Where the full pictures go. */
  pictures: string
  /** What the pictures may cost in all, earlier starts of this run included. A plan that could pass it isn't started. */
  budgetUsd: number
  /** Asks for nothing more: grades what's there, and lets the run finish without the rest. */
  finish?: boolean
  log?: (line: string) => void
}

export async function runLabels(o: RunOptions): Promise<RunFiles> {
  const { target, plan, out, pictures, finish = false, log = () => {} } = o
  const at = (name: string) => join(out, name)
  if (existsSync(at('report.json'))) throw new Error(`${out} already holds a finished run; results are never overwritten`)
  const settings = JSON.stringify({ target: target.name, items: plan.map(i => ({ id: i.id, prompt: i.case.prompt, worstMicro: i.worstMicro })) }, null, 1)
  const started = existsSync(at('run.json'))
  if (started && readFileSync(at('run.json'), 'utf8') !== settings) throw new Error(`${out} holds a run of another plan; give this one its own --out`)
  if (!started && existsSync(pictures) && readdirSync(pictures).length > 0) throw new Error(`${pictures} already holds pictures of another run`)

  const made = linesOf<MadeLine>(at('made.jsonl'))
  const gone = [...made.values()].filter(l => 'file' in l && !existsSync(join(pictures, l.file)))
  if (gone.length > 0) throw new Error(`${gone.length} pictures of this run aren't in ${pictures}: start it with the folder it began with`)
  const toAsk = () => plan.filter(i => { const l = made.get(i.id); return l === undefined || 'again' in l })
  const todo = finish ? [] : toAsk()
  let left = Math.round(o.budgetUsd * 1_000_000) - spentMicro(made.values())
  const most = todo.reduce((sum, i) => sum + i.worstMicro, 0)
  if (todo.length > 0 && most > left) throw new Error(`refused: these ${todo.length} pictures could cost $${usd(most).toFixed(2)}, and the budget has $${usd(Math.max(0, left)).toFixed(2)} left`)

  const photos = await readPhotos(target.read, [...new Set(plan.flatMap(i => i.case.products))])
  mkdirSync(pictures, { recursive: true })
  mkdirSync(at('small'), { recursive: true })
  writeFileSync(at('run.json'), settings)

  const failures = new Map<string, number>()
  let refused: string | null = null
  await lanes(MAKE_LANES, todo, async item => {
    // The second check is for an answer that billed more than its model's most.
    if (refused !== null || (failures.get(item.arm.id) ?? 0) >= GIVE_UP_AFTER || item.worstMicro > left) return
    left -= item.worstMicro
    append(at('made.jsonl'), { id: item.id, micro: item.worstMicro, sent: true } satisfies MadeLine)
    const m = await target.make(item)
    left += item.worstMicro - m.micro
    let line: MadeLine
    if (m.bytes === null) {
      line = { id: item.id, micro: m.micro, ms: m.ms, why: m.why ?? 'no picture', ...(m.again ? { again: true } : {}) }
      if (m.account) refused = line.why
      failures.set(item.arm.id, (failures.get(item.arm.id) ?? 0) + 1)
    } else {
      const file = `${item.id}.${m.ending}`
      writeFileSync(join(pictures, file), m.bytes, { flag: 'wx' })
      line = { id: item.id, micro: m.micro, ms: m.ms, file, sha256: createHash('sha256').update(m.bytes).digest('hex') }
      failures.set(item.arm.id, 0)
    }
    append(at('made.jsonl'), line)
    made.set(item.id, line)
    log(`${item.id}: ${'why' in line ? `no picture (${line.why})` : 'made'}, $${usd(line.micro).toFixed(4)}`)
  })

  if (!finish) {
    // A model given up for a reason that won't pass is done with. Every other picture that isn't here still can be.
    const givenUp = (arm: string) => (failures.get(arm) ?? 0) >= GIVE_UP_AFTER && !plan.some(i => i.arm.id === arm && 'again' in (made.get(i.id) ?? {}))
    const missing = toAsk().filter(i => !givenUp(i.arm.id))
    if (missing.length > 0) {
      const reasons = [...new Set(missing.flatMap(i => { const l = made.get(i.id); return l && 'why' in l ? [l.why] : [] }))]
      const why = refused !== null ? `OpenRouter refuses the key or its credits (${refused})` : reasons.length > 0 ? `OpenRouter turned them away (${reasons.join('; ')})` : 'the budget ran out'
      const message = `NOT FINISHED: ${missing.length} of ${plan.length} pictures are missing: ${why}. Put that right and run the same command again: it pays for nothing twice. To report without them, add --finish`
      writeFileSync(at('README.md'), `# Label survival\n\n${message}.\n`)
      throw new Error(message)
    }
  }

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
    const picture = join(pictures, file)
    try {
      await target.small(picture, at(`small/${item.id}.jpg`))
      const seen = await target.read(picture)
      const a = await target.judge(products.map(photoOf), picture, 'photos')
      const b = await target.judge(products.map(photoOf), picture, 'picture')
      const g: Graded = {
        id: item.id, ...readLabel(products.flatMap(p => p.lines), seen), verdicts: [a.verdict, b.verdict], judgeUsd: a.usd + b.usd,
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
