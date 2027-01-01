// Whatever order answers arrive in, the app ends up showing what the server has. The real client runs against a small
// server that holds the truth (testing/model-server.ts); fast-check picks what people do here and elsewhere, and when
// each request reaches the server and each answer, notice and dropped socket reaches the tab. Ways it can go wrong:
//  1. an answer that left the server before a change lands after it, and the old value stays;
//  2. the same, only until the next read: a value goes back to an older revision in front of the person, or a read undoes
//     a change of theirs that is still on its way;
//  3. something deleted comes back, a chat this tab started included;
//  4. a change made between a read and its answer, or while the socket was down, is never read;
//  5. a refused or lost write stays shown as done, or one the server took stays shown as undone;
//  6. one record shows twice;
//  7. a list on screen goes back to loading, or gives way to an error.
// A failure prints the steps in words. One rule bends, on purpose: a re-read that fails leaves what is shown until the next
// notice or the next look at the window, so a round where one failed ends with that look.
import { fc } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { runs } from '../../../shared/testing/prop-runs'
import { HttpAgent } from './client'
import * as schemas from './schemas'
import { LISTS } from './testing/model-lists'
import { ModelServer } from './testing/model-server'
import type { Fate, List, Rec } from './testing/model-server'

/** The tab the store's own code talks to: the one of the run under way. */
let tab: HttpAgent
vi.mock('@client', () => ({ default: { agent: new Proxy({}, { get: (_t, key) => Reflect.get(tab, key) as unknown }), demo: null, now: () => 0, timeZone: () => 'UTC', connectionIconSrc: () => '' } }))

/** What the client itself reports as broken (an answer its schema refuses). Its warnings are the failed reads, told below. */
let errors: unknown[][]
beforeEach(() => {
  errors = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation((...a) => { errors.push(a) })
})
afterEach(() => { vi.restoreAllMocks() })

const fate: fc.Arbitrary<Fate> = fc.oneof({ weight: 12, arbitrary: fc.constant('answered' as const) }, fc.constantFrom<Fate>('fails', 'lost on the way there', 'lost on the way back'))
const nat = fc.nat({ max: 11 })
/** A record: half the time the one last touched, so changes meet. */
const record = fc.oneof(fc.constant('the same' as const), nat)
/** A list's write: half the time its first or second, a delete and its Undo where it has them. */
const write = fc.oneof(fc.constant(0), fc.constant(1), { weight: 2, arbitrary: nat })
const step = fc.oneof(
  { weight: 12, arbitrary: fc.record({ do: fc.constant('time passes' as const), pick: nat, fate }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('here' as const), write, record, n: nat, slow: fc.boolean(), fate }) },
  { weight: 4, arbitrary: fc.record({ do: fc.constant('elsewhere' as const), write, record, n: nat }) },
  { weight: 3, arbitrary: fc.record({ do: fc.constant('page' as const), page: fc.oneof(fc.constant(0), nat), record, slow: fc.boolean(), fate }) },
  { weight: 1, arbitrary: fc.constant({ do: 'drop' as const }) },
)
/** True in one story of `n`. */
const oneIn = (n: number) => fc.nat({ max: n - 1 }).map(k => k === n - 1)
// What lands later can heal what went wrong before anyone compares, so the story stops often: each round ends with
// everything arriving and a look at both sides. A failed read and a dropped socket have every list read again, which
// heals the most: most stories have neither.
const round = fc.record({ steps: fc.array(step, { minLength: 1, maxLength: 12, size: 'max' }), newestFirst: fc.boolean() })
const story = fc.record({ booting: oneIn(4), readsFail: oneIn(5), drops: oneIn(4), rounds: fc.array(round, { minLength: 4, maxLength: 12, size: 'max' }) })
type Story = typeof story extends fc.Arbitrary<infer S> ? S : never
/** A change this tab made: what the record showed before and after the press, the server's revision then, and the changes it leaves after. */
interface Press { id: string; words: string; was: string | undefined; now: string | undefined; rev: number; answered: boolean; behind: Press[] }

/** Node's, which this folder's types leave out. */
declare const setImmediate: (then: () => void) => void
/** Every promise that can settle now has settled. */
const settle = () => new Promise<void>(resolve => { setImmediate(resolve) })
const pickOf = <T,>(all: readonly T[], n: number): T => all[n % all.length]!

async function play(list: List, { booting, readsFail, drops, rounds }: Story): Promise<void> {
  const server = new ModelServer(list, readsFail)
  const agent = tab = new HttpAgent({ fetch: server.fetch, now: () => server.clock, openSocket: server.openSocket, after: server.after, loadContract: async () => schemas })
  const wrong = (what: string) => new Error(`${what}\n${server.log.map((l, i) => `  ${i + 1}. ${l}`).join('\n')}`)

  /** The last change this tab made to each record. */
  const pressed = new Map<string, Press>()
  /** From a press until its request is out. */
  let pressing = false
  /** This tab's changes that aren't over: one is when its answer is in, and what it reads after that. */
  const going = new Set<Press>()
  const waits = (p: Press | undefined) => p !== undefined && !p.answered && going.has(p) && p.behind.some(b => going.has(b))
  const saysOf = (id: string) => list.shown(agent).find(s => s.id === id)?.says
  /** The revisions of a record that say this. */
  const revsOf = (id: string, says: string) => (server.versions.get(id) ?? []).filter(r => {
    if (!texts.has(r)) texts.set(r, list.truth([r], agent, server.heard).find(t => t.id === id)?.says)
    return texts.get(r) === says
  }).map(r => r.rev)
  const texts = new Map<Rec, string | undefined>()
  // What the person sees at each change: no older revision over a newer one, no list back to loading.
  let shown = new Map<string, number>()
  let was = 'loading'
  let broken: Error | null = null
  const look = () => {
    const { status } = agent.read().resources[list.resource]
    if (was === 'ready' && status !== 'ready' && !(list.tellsFailure && status === 'error')) broken ??= wrong(`The list was on screen and went to ${status}.`)
    was = status
    const now = new Map<string, number>()
    const all = list.shown(agent)
    const twice = all.find((s, i) => all.findIndex(x => x.id === s.id) !== i)
    if (twice) broken ??= wrong(`${server.name(twice.id)} shows twice.`)
    for (const s of all) {
      const { id, says } = s
      const before = shown.get(id) ?? 0
      const mine = pressing || server.out.some(o => o.id === id) || waits(pressed.get(id)) ? pressed.get(id) : undefined
      if (mine && !mine.answered && server.readArrived && !list.readsMayGoBack && says === mine.was && says !== mine.now && !revsOf(id, says).some(r => r > mine.rev)) broken ??= wrong(`A read put ${server.name(id)} back to ${says} while this tab's change is on its way.`)
      // A list that shows no revision: the first from `before` on that says this, or else the last one that did.
      const revs = s.rev === undefined && !mine ? revsOf(id, says) : []
      const rev = s.rev ?? revs.find(r => r >= before) ?? revs.at(-1) ?? before
      if (rev < before && !(list.readsMayGoBack && server.readArrived)) broken ??= wrong(`${server.name(id)} went back from revision ${before} to ${rev} (${says}).`)
      now.set(id, rev)
    }
    shown = now
  }
  const settled = async () => {
    await settle()
    pressing = false
    if (server.answered.length > 0) {
      for (const o of server.answered.splice(0)) {
        server.out.splice(server.out.indexOf(o), 1)
        const last = pressed.get(o.id)
        // A record whose start failed is on screen again, to be started once more, whatever else was asked for it before.
        if (last && (last.words === o.words || o.failedStart)) last.answered = true
      }
      look()
    }
    if (server.unknown.length > 0) throw wrong(`The model has no answer for ${server.unknown.join(', ')}.`)
    if (broken) throw broken
    if (errors.length > 0) throw wrong(`The client reported: ${errors.map(e => e.map(String).join(' ')).join('; ')}`)
  }
  const quiet = async (newestFirst = false) => { for (let n = 0; server.next(newestFirst ? -1 : 0, 'answered'); n++) { if (n > 500) throw wrong('It never goes quiet.'); await settled() } }
  const same = (side: (says: string) => boolean) => {
    const say = (all: { id: string; says: string }[]) => all.filter(s => side(s.says)).map(s => `${server.name(s.id)}: ${s.says}`).sort()
    try { expect(say(list.shown(agent))).toEqual(say(list.truth(server.recs, agent, server.heard, server.unsure))) } catch (e) { throw wrong(`At the end the tab doesn't show what the server has.\n${(e as Error).message}`) }
  }

  const stop = agent.subscribe(look)
  const stopLive = agent.live({ runStarted: () => {}, caughtUp: () => {}, filesMarked: () => {}, trouble: () => {} })
  // The list's own come first: the likeliest pick.
  const pages: Record<string, (id: string) => Promise<unknown> | void> = {
    ...Object.fromEntries(Object.entries(list.pages ?? {}).map(([k, f]) => [k, (id: string) => f(agent, id)])),
    'opens the page': () => agent.refresh(list.resource),
    // Offered on a list that failed, and by the Tools page on one that shows.
    'presses Retry': () => { const { status } = agent.read().resources[list.resource]; if (status === 'error' || (status === 'ready' && list.resource === 'tools')) return agent.retry(list.resource) },
    // Half a minute away is longer than a first read may take, so it doesn't happen during one.
    'comes back to the window': () => { if (agent.read().status === 'ready') { server.clock += 31_000; agent.catchUp() } },
  }
  let last = server.recs[0]!.id
  /** The record a step is about, one of `only` when it can't be any. */
  const about = (pick: number | 'the same', only: readonly string[] = server.recs.map(r => r.id)) => (last = pick === 'the same' ? (only.includes(last) ? last : only[0]!) : pickOf(only, pick))
  const playRound = async (steps: Story['rounds'][number]['steps']) => {
    for (const s of steps) {
      const { waiting } = server
      server.readArrived = false
      if (s.do === 'time passes') server.next(s.pick, s.fate)
      else if (s.do === 'drop') { if (drops) server.dropSocket() }
      else if (s.do === 'page') {
        const name = pickOf(Object.keys(pages), s.page)
        const id = about(s.record)
        server.log.push(`the person ${name}${pages[name]!.length > 0 ? ` (${server.name(id)})` : ''}`)
        void Promise.resolve(pages[name]!(id)).catch(() => undefined)
      } else {
        const w = pickOf(list.writes, s.write)
        // Nobody else starts a chat under an id this tab makes: theirs are past any number drawn here.
        const body = w.body(s.do === 'elsewhere' ? s.n + 12 : s.n)
        const id = w.makes ? (last = String(body.id)) : about(s.record, w.only)
        if (s.do === 'elsewhere') server.elsewhere(w, id, body)
        // Nothing on screen takes a press before the app knows who is signed in.
        else if (agent.read().resources.meta.status === 'ready') {
          server.log.push(`this tab: "${w.words(body)}" of ${server.name(id)}`)
          const was = saysOf(id)
          const last = pressed.get(id)
          const press: Press = { id, words: w.words(body), was, now: was, rev: server.versions.get(id)?.at(-1)?.rev ?? 0, answered: false, behind: [...going].filter(p => p.id === id || list.oneLane) }
          pressing = true
          pressed.set(id, press)
          going.add(press)
          const over = () => { going.delete(press) }
          w.tab(agent, id, body).then(over, over)
          press.now = saysOf(id)
          // One that changes nothing on screen leaves the one before it to be watched.
          if (press.now === was && last && going.has(last)) pressed.set(id, last)
        }
      }
      await settled()
      if ('slow' in s && s.slow) { server.stall(waiting, s.fate); await settled() }
    }
  }
  try {
    list.open?.(agent)
    await settled()
    if (!booting) { await quiet(); server.log.length = 0 }
    for (const { steps, newestFirst } of rounds) {
      await playRound(steps)
      server.log.push('--- everything still out arrives ---')
      list.open?.(agent)
      await settled()
      await quiet(newestFirst)
      if (server.readFailed) { server.readFailed = false; server.log.push('the person comes back to the window'); server.clock += 31_000; agent.catchUp() }
      if (agent.read().resources[list.resource].status === 'error') { server.log.push('the person presses Retry'); void agent.retry(list.resource) }
      await settled()
      await quiet()
      if (going.size > 0) throw wrong(`${going.size} of this tab's changes never finished.`)
      same(says => !list.trash || says !== 'deleted')
      if (list.trash) { void list.trash(agent).catch(() => undefined); await settled(); await quiet(); same(() => true) }
    }
  } finally { stopLive(); stop(); agent.disconnect() }
}

const PASSES = { do: 'time passes', pick: 0, fate: 'answered' } as const
/** Stories that found a fault in the client, fixed since: always played, before the drawn ones. */
const FIXED: { [L in keyof typeof LISTS]?: Story[] } = {
  // The page's read failed and was asked again: a line forgotten behind another save came back until that forget was saved.
  memory: [{ booting: false, readsFail: true, drops: false, rounds: [{ newestFirst: false, steps: [
    { do: 'page', page: 0, record: 0, slow: false, fate: 'answered' }, { ...PASSES, fate: 'fails' }, PASSES,
    { do: 'page', page: 0, record: 0, slow: false, fate: 'answered' },
    { do: 'here', write: 1, record: 'the same', n: 0, slow: false, fate: 'answered' }, { do: 'here', write: 0, record: 'the same', n: 0, slow: false, fate: 'answered' },
  ] }] },
  // Retry while saves are queued falls back to a plain read; its answer landed after newer saves and put an older rev back.
  { booting: false, readsFail: true, drops: false, rounds: [{ newestFirst: true, steps: [
    { do: 'page', page: 0, record: 0, slow: false, fate: 'answered' }, { ...PASSES, fate: 'fails' }, PASSES,
    { do: 'here', write: 0, record: 0, n: 0, slow: false, fate: 'answered' },
    { do: 'here', write: 1, record: 0, n: 0, slow: false, fate: 'answered' },
    { do: 'here', write: 0, record: 0, n: 0, slow: false, fate: 'answered' },
    { do: 'here', write: 1, record: 0, n: 0, slow: false, fate: 'answered' },
    { do: 'page', page: 2, record: 0, slow: false, fate: 'answered' },
    PASSES, PASSES,
    { ...PASSES, pick: 1 }, PASSES,
    PASSES,
  ] }] }],
  // Someone else restored a deleted routine; Undo here got 404, and a queued Delete sent nothing so it stayed live on the server.
  routines: [{ booting: false, readsFail: false, drops: false, rounds: [{ newestFirst: false, steps: [
    { do: 'elsewhere', write: 1, record: 2, n: 0 },
    { do: 'here', write: 1, record: 2, n: 0, slow: false, fate: 'answered' },
    { do: 'here', write: 0, record: 2, n: 0, slow: false, fate: 'answered' },
    { do: 'here', write: 2, record: 0, n: 0, slow: false, fate: 'answered' },
    { do: 'here', write: 2, record: 1, n: 1, slow: false, fate: 'answered' },
    { ...PASSES, pick: 3 }, { ...PASSES, pick: 3 },
    { ...PASSES, pick: 1, fate: 'fails' }, { ...PASSES, pick: 3 },
    { ...PASSES, pick: 2 }, { ...PASSES, pick: 2 },
    { ...PASSES, pick: 1, fate: 'fails' }, { ...PASSES, pick: 2 },
    { ...PASSES, pick: 1 }, { ...PASSES, pick: 1 },
    { ...PASSES, pick: 0 }, { ...PASSES, pick: 1 },
    { ...PASSES, pick: 0 },
  ] }] }],
  // A read left before a save and landed after it. It was dropped, but the next change, refused, went back to what it said.
  settings: [{ booting: false, readsFail: false, drops: false, rounds: [{ newestFirst: false, steps: [
    { do: 'page', page: 0, record: 0, slow: true, fate: 'answered' }, { do: 'here', write: 0, record: 'the same', n: 0, slow: false, fate: 'answered' },
    PASSES, PASSES, PASSES, PASSES, PASSES,
    { do: 'here', write: 0, record: 'the same', n: 0, slow: true, fate: 'fails' },
  ] }] }],
}

describe('whatever order answers arrive in, the tab ends up showing what the server has', () => {
  // No bias: it favours short stories, and a crossing needs a few steps. The time limit ends a long search for the
  // shortest story, so a failure always prints one.
  test.each(Object.entries<List>(LISTS))('%s', async (name, list) => {
    const examples = (FIXED[name as keyof typeof LISTS] ?? []).map((s): [Story] => [s])
    await fc.assert(fc.asyncProperty(fc.noBias(story), s => play(list, s)), { numRuns: runs('default'), interruptAfterTimeLimit: 15_000, markInterruptAsFailure: true, examples })
  })
})
