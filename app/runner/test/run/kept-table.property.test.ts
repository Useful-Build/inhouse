// The kept table (src/server/kept.ts) under any order of what a container sees: tasks opened, sent, finished, left to
// expire, displaced, short memory and a restart. Real table, fake clock, fake processes, and a ledger the test keeps for
// itself. Ways it could fail, written first: more than `KEEP_MAX` waiting, `SPARE_MAX` spares or a person's
// `SPARE_PER_PERSON`; a process running a turn, or being taken by one, is ended for somebody's place; a start gets
// another task's process, or another person's; a place is taken from somebody who holds fewer than another who could give
// one; a process ends without its user released once, or lives on outside the table and any turn; a new task finds no
// room while a waiting process could give it.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { createKeptTable, type KeptProcess, type KeptTable, type SpareProcess } from '../../src/server/kept.ts'
import type { RunConfig } from '../../src/protocol/local.ts'
import { KEEP_FREE_BYTES, KEEP_IDLE_MS, KEEP_MAX, KEEP_MAX_AGE_MS, KEEP_MEMORY_CHECK_MS, KEEP_SESSION_BYTES } from '../../src/session/keep.ts'
import { SPARE_LIFE_MS, SPARE_MAX, SPARE_PER_PERSON } from '../../../shared/protocol/spare.ts'
import { runStart } from './support/root-client.ts'
import { fakeClock, fakeProcess, fakeSpare } from './support/kept-fakes.ts'

const TASKS = 36
/** A brand's uneven team: one person with 1 task, one with 3, then 5, 7, 9 and 11. */
const personOf = (task: number) => `m_${Math.floor(Math.sqrt(task))}`
const CHECKPOINT = { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }
const BOTH = { kept: true, spare: true }

type Step =
  | { op: 'open' | 'ready' | 'admit' | 'start' | 'finish'; task: number }
  /** A spare asked for and up at once; a whole turn. */
  | { op: 'ahead' | 'turn'; task: number }
  /** A start on another model: nothing waiting may serve it. */
  | { op: 'startElse' | 'fail'; task: number }
  | { op: 'wait'; ms: number }
  | { op: 'memory'; shortBy: number }
  /** The session pool needs a user. */
  | { op: 'pool' }
  | { op: 'restart' }

type Fake = (KeptProcess | SpareProcess) & { killed: () => boolean }
/** `bornAt`: when the task's process was started, which a kept one carries from turn to turn. */
type Task = { answered: boolean; settingUp: boolean; process: Fake | null; running: boolean; bornAt: number }

class Container {
  readonly clock = fakeClock()
  readonly tasks: Task[] = Array.from({ length: TASKS }, () => ({ answered: false, settingUp: false, process: null, running: false, bornAt: 0 }))
  readonly all: Fake[] = []
  readonly released = new Map<number, number>()
  /** Chats with a run listed: from its start until it is over. */
  readonly listed = new Set<string>()
  /** Every `why` a process ended with. */
  readonly ends = new Set<string>()
  free = KEEP_FREE_BYTES
  #uid = 40_000
  /** The chat being parked: it may be ended itself, when no other can go. */
  #parking = ''
  table: KeptTable = this.#boot()

  #boot(): KeptTable {
    return createKeptTable({
      timers: this.clock.timers,
      release: async (_chat, user) => void this.released.set(user.uid, (this.released.get(user.uid) ?? 0) + 1),
      log: (e) => {
        if (typeof e.why !== 'string' || e.type === 'spare_refused_full') return
        this.ends.add(e.why)
        const chat = String(e.runId).replace(/^(run-|s_)/, '')
        if (['displaced', 'full', 'memory', 'pool'].includes(e.why)) expect(this.listed.has(chat) && chat !== this.#parking, `${chat} is being taken: ended ${e.why}`).toBe(false)
      },
      chatBusy: (chat) => this.listed.has(chat),
      freeBytes: () => this.free,
    })
  }

  /** Processes in the table, as the ledger knows them. */
  waiting() {
    return this.tasks.flatMap((t, i) => (t.process !== null && !t.running && !t.process.killed() ? [{ task: i, person: personOf(i), process: t.process, isNew: 'spare' in t.process && t.process.spare.expect === undefined, isSpare: 'spare' in t.process }] : []))
  }

  /** Runs `act`, which may take places for `person`, and checks whose went. */
  taking(person: string, pending: string[], act: () => void) {
    const before = this.waiting()
    act()
    const gone = before.filter((w) => w.process.killed())
    // The spare caps have their own narrower choice (spare-table.test.ts); here a place in the whole table.
    if (gone.length !== 1 || before.length + pending.length < KEEP_MAX || this.free < KEEP_FREE_BYTES) return
    const spares = [...before.filter((w) => w.isSpare).map((w) => w.person), ...pending]
    if (spares.length >= SPARE_MAX || spares.filter((p) => p === person).length >= SPARE_PER_PERSON) return
    const holds = (p: string) => before.filter((w) => w.person === p).length + [person, ...pending].filter((x) => x === p).length
    const could = before.filter((w) => !w.isNew && !this.listed.has(`c${w.task}`))
    const most = Math.max(...could.map((w) => holds(w.person)))
    expect(holds(gone[0]!.person), 'the place comes from whoever holds the most').toBe(most)
    if (could.some((w) => w.person === person) && holds(person) === most) expect(gone[0]!.person, "on a tie the asker's own goes").toBe(person)
  }

  pending = () => this.tasks.flatMap((t, i) => (t.settingUp ? [personOf(i)] : []))

  /** Past its age a process serves no further turn. */
  tooOld = (t: Task) => this.clock.timers.now() - t.bornAt >= KEEP_MAX_AGE_MS

  spareFor(task: number): Fake {
    const s = fakeSpare(`c${task}`, ++this.#uid)
    const spare = { ...s, person: personOf(task), spare: { ...s.spare, ...(this.tasks[task]!.answered ? { expect: CHECKPOINT } : {}) } }
    this.tasks[task]!.bornAt = this.clock.timers.now()
    this.all.push(spare)
    return spare
  }

  start(task: number, over: Record<string, unknown> = {}) {
    const t = this.tasks[task]!
    if (t.running || t.settingUp) return
    const chatId = `c${task}`
    const mine = t.process !== null && !t.process.killed() ? t.process : null
    this.listed.add(chatId)
    // The launch a spare and a kept process of these fakes were started on.
    const base = mine !== null && !('spare' in mine) ? { resume: true, expect: CHECKPOINT, keepSession: true as const } : t.answered ? { resume: true, expect: CHECKPOINT } : {}
    const got = this.table.take(runStart({ chatId, ...base, ...over }) as RunConfig, 11, false, BOTH)
    if (Object.keys(over).length > 0) expect(got, 'a start on other settings takes nothing').toBeNull()
    else expect(got?.handle, "a start gets its own task's waiting process, or none").toBe(mine !== null && !('spare' in mine) && this.tooOld(t) ? undefined : mine?.handle)
    if (got !== null) expect([got.chatId, got.person]).toEqual([chatId, personOf(task)])
    if (got === null) {
      if (mine !== null) expect(mine.killed()).toBe(true)
      t.process = { ...fakeProcess(chatId, ++this.#uid), person: personOf(task) }
      t.bornAt = this.clock.timers.now()
      this.all.push(t.process)
    }
    t.running = true
  }

  /** The turn's end: its process waits (a clean one, not too old), or ends. */
  finish(task: number, clean: boolean) {
    const t = this.tasks[task]!
    if (!t.running) return
    const p = t.process!
    if (clean) t.answered = true
    if (clean && !this.tooOld(t)) {
      const fresh = fakeProcess(p.chatId, p.user.uid)
      const kept: Fake = { ...fresh, state: { ...fresh.state, bornAt: t.bornAt }, person: p.person, handle: p.handle, killed: p.killed }
      // The same process under its kept state, still the ledger's one.
      this.all[this.all.indexOf(p)] = kept
      this.#parking = p.chatId
      this.taking(personOf(task), [], () => this.table.park(kept))
      this.#parking = ''
      t.process = kept
    } else {
      p.handle.kill()
      this.released.set(p.user.uid, 1)
      t.process = null
    }
    t.running = false
    this.listed.delete(`c${task}`)
  }

  async step(s: Step): Promise<void> {
    if (s.op === 'ahead' || s.op === 'turn') {
      for (const op of s.op === 'ahead' ? (['open', 'ready'] as const) : (['start', 'finish'] as const)) await this.step({ op, task: s.task })
      return
    }
    if (s.op === 'open') {
      const t = this.tasks[s.task]!
      if (!t.running && !t.settingUp) {
        const person = personOf(s.task)
        const pending = this.pending()
        const before = this.waiting()
        let room: null | string = null
        this.taking(person, pending, () => (room = this.table.roomForSpare(`c${s.task}`, person, pending)))
        t.settingUp = room === null
        const spares = [...before.filter((w) => w.isSpare).map((w) => w.person), ...pending]
        const roomy = this.free >= KEEP_FREE_BYTES && spares.length < SPARE_MAX && spares.filter((p) => p === person).length < SPARE_PER_PERSON
        if (roomy && !before.some((w) => w.task === s.task) && before.some((w) => !w.isNew && !this.listed.has(`c${w.task}`))) expect(room, 'a waiting process gives a new task its place').toBeNull()
      }
    } else if (s.op === 'ready') {
      const t = this.tasks[s.task]!
      if (t.settingUp) {
        t.settingUp = false
        const p = this.spareFor(s.task)
        this.taking(personOf(s.task), [], () => {
          if (this.table.addSpare(p as unknown as SpareProcess)) t.process = p
          else {
            p.handle.kill()
            this.released.set(p.user.uid, 1)
          }
        })
      }
    } else if (s.op === 'admit') {
      // A start admitted, not yet at its process: from here nothing may take that process's place, nor its spare's that
      // is still being set up when it comes.
      this.listed.add(`c${s.task}`)
    } else if (s.op === 'start') this.start(s.task)
    else if (s.op === 'startElse') this.start(s.task, { model: 'claude-other' })
    else if (s.op === 'finish') this.finish(s.task, true)
    else if (s.op === 'fail') this.finish(s.task, false)
    else if (s.op === 'wait') this.clock.advance(s.ms)
    else if (s.op === 'pool') {
      const could = this.waiting().some((w) => !this.listed.has(`c${w.task}`))
      expect(await this.table.dropOldest(), 'a waiting process gives its user, when one may').toBe(could)
    } else if (s.op === 'memory') this.free = KEEP_FREE_BYTES - s.shortBy
    else {
      for (const [i, t] of this.tasks.entries()) {
        if (t.running) this.finish(i, false)
        t.settingUp = false
      }
      this.listed.clear()
      await this.table.dropAll()
      expect(this.waiting()).toEqual([])
      this.table = this.#boot()
    }
    // Exits and releases settle.
    await new Promise((r) => setImmediate(r))
    this.check(s)
  }

  check(s: Step) {
    const waiting = this.waiting()
    const at = JSON.stringify(s)
    expect(this.table.size(), `${at}: the table holds what the ledger says waits`).toBe(waiting.length)
    expect(waiting.length, at).toBeLessThanOrEqual(KEEP_MAX)
    expect(this.table.spares(), at).toBeLessThanOrEqual(SPARE_MAX)
    for (const p of new Set(waiting.map((w) => w.person))) expect(waiting.filter((w) => w.isSpare && w.person === p).length, at).toBeLessThanOrEqual(SPARE_PER_PERSON)
    expect(this.tasks.filter((t) => t.running && t.process!.killed()).map((t) => t.process!.chatId), `${at}: no running process is ended`).toEqual([])
    expect(this.all.filter((p) => (this.released.get(p.user.uid) ?? 0) !== (p.killed() ? 1 : 0)).map((p) => p.chatId), `${at}: an ended process's user is released once, a live one's never`).toEqual([])
  }
}

/** Half the steps are the busiest person's, who alone can reach the caps. */
const task = fc.oneof(fc.nat(TASKS - 1), fc.integer({ min: 25, max: TASKS - 1 }))
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 50, arbitrary: fc.record({ op: fc.constantFrom('open' as const, 'ready' as const, 'admit' as const, 'start' as const, 'finish' as const), task }) },
  { weight: 25, arbitrary: fc.record({ op: fc.constant('admit' as const), task }) },
  { weight: 50, arbitrary: fc.record({ op: fc.constantFrom('ahead' as const, 'turn' as const), task }) },
  { weight: 10, arbitrary: fc.record({ op: fc.constantFrom('startElse' as const, 'fail' as const), task }) },
  { weight: 10, arbitrary: fc.record({ op: fc.constant('wait' as const), ms: fc.constantFrom(1_000, KEEP_MEMORY_CHECK_MS, SPARE_LIFE_MS, KEEP_IDLE_MS) }) },
  { weight: 2, arbitrary: fc.record({ op: fc.constant('memory' as const), shortBy: fc.constantFrom(0, 0, 1, 3 * KEEP_SESSION_BYTES) }) },
  { weight: 5, arbitrary: fc.record({ op: fc.constant('pool' as const) }) },
  { weight: 1, arbitrary: fc.record({ op: fc.constant('restart' as const) }) },
)
/** Tasks answered first, one after another, so a history starts near a full table. */
const warm = (n: number): Step[] => Array.from({ length: n }, (_, i) => ({ op: 'turn' as const, task: i }))

describe('the kept table, any order of opens, sends, ends, expiries, displacements and restarts', () => {
  test.prop([fc.integer({ min: 0, max: TASKS }), fc.array(step, { minLength: 1, maxLength: 120 })], { numRuns: 200 })(
    "never over a limit, never ends a busy process, never hands one to another task, and takes places from whoever holds most",
    async (answered, steps) => {
      const c = new Container()
      for (const s of [...warm(answered), ...steps]) await c.step(s)
    },
    30_000,
  )

  it("a process started late in the container's life is kept from turn to turn, until its own age", async () => {
    const c = new Container()
    const wait: Step = { op: 'wait', ms: KEEP_IDLE_MS }
    for (const s of [wait, wait, { op: 'turn', task: 35 }, { op: 'start', task: 35 }, wait, { op: 'finish', task: 35 }] as Step[]) await c.step(s)
    expect([c.all.length, c.table.size()]).toEqual([1, 1])
    for (const s of [{ op: 'start', task: 35 }, wait, { op: 'finish', task: 35 }] as Step[]) await c.step(s)
    expect([c.all.length, c.table.size()]).toEqual([1, 0])
  })

  it('the histories reach every way a waiting process ends', async () => {
    const c = new Container()
    const steps: Step[] = [
      ...warm(KEEP_MAX + 1),
      { op: 'ahead', task: 30 },
      { op: 'turn', task: 30 },
      { op: 'startElse', task: 30 }, { op: 'finish', task: 30 },
      { op: 'ahead', task: 31 },
      { op: 'wait', ms: SPARE_LIFE_MS },
      { op: 'memory', shortBy: 1 }, { op: 'wait', ms: KEEP_MEMORY_CHECK_MS },
      { op: 'memory', shortBy: 0 }, { op: 'wait', ms: KEEP_IDLE_MS },
      ...warm(2), { op: 'pool' }, { op: 'restart' },
    ]
    for (const s of steps) await c.step(s)
    expect([...c.ends].sort()).toEqual(['another launch', 'displaced', 'full', 'idle', 'memory', 'pool', 'stop', 'unused'])
  })
})
