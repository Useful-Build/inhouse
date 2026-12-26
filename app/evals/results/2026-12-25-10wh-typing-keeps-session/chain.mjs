// The page's own limit (src/state/prestart.ts), the server's allowance (spendSignal, PrestartNotes) and the runner's table
// of waiting sessions (createKeptTable), all real, joined by a simulated clock and network. "before" asks on the first key
// only, "after" on every key. Run in app/: OUT=<file> npx vitest run --config evals/results/2026-12-25-10wh-typing-keeps-session/vitest.config.mjs
import { appendFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test, vi } from 'vitest'
import { agent } from '../../../src/agent'
import { activeMode } from '../../../src/state/derive'
import { PREPARE_EVERY_MS, prepareChatAhead } from '../../../src/state/prestart'
import { createPrestartTables, spendSignal } from '../../../server/do/brand-agent/prestart-hold.ts'
import { PrestartNotes } from '../../../server/do/brand-agent/prestart.ts'
import { createKeptTable } from '../../../runner/src/server/kept.ts'
import { fakeClock, fakeSpare } from '../../../runner/test/run/support/kept-fakes.ts'
import { runStart } from '../../../runner/test/run/support/root-client.ts'

const say = o => { if (process.env.OUT) appendFileSync(process.env.OUT, `${JSON.stringify({ everyS: PREPARE_EVERY_MS / 1000, ...o })}\n`) }
const random = seed => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const SETUP_MS = 2_000 // a waiting session's start (a guess on the slow side: the root allows 3 s)
let epoch = 1_800_000_000_000
let uid = 40_000

/** `writers`: { who, from, secs, slow?, pauses? }. Each types 4 keys a second from `from` (`pauses`: 1 key in 40 is followed by a think of 5 to 25 s), then sends. Returns what each send found. */
async function run(kind, writers, seed) {
  const rnd = random(seed)
  const clock = fakeClock()
  epoch += 10 * 3_600_000
  const base = epoch
  const db = new DatabaseSync(':memory:')
  const sql = { exec: (q, ...a) => { const s = db.prepare(q); const rows = /^\s*select/i.test(q) ? s.all(...a) : (s.run(...a), []); return { toArray: () => rows } } }
  createPrestartTables(sql)
  const notes = new PrestartNotes()
  const table = createKeptTable({ timers: clock.timers, log: () => {}, release: async () => {} })
  const pending = new Map()
  const n = { signals: 0, limited: 0, full: 0, started: 0, refreshed: 0 }
  const q = []
  const at = (t, fn) => q.push({ t, fn, i: q.length })
  const out = []
  const arrive = (chat, who, gone) => {
    const now = base + clock.timers.now()
    if (notes.countedLately(who, chat, now) || !spendSignal(sql, who, now)) { n.limited++; return }
    notes.counted(who, chat, now)
    if (gone() || pending.has(chat)) return
    const spare = { ...fakeSpare(chat, ++uid), person: who }
    if (table.refreshSpare(chat, spare.spare) !== null) { n.refreshed++; return }
    if (table.roomForSpare(chat, who, [...pending.values()]) !== null) { n.full++; return }
    n.started++
    pending.set(chat, who)
    at(clock.timers.now() + SETUP_MS, () => { pending.delete(chat); if (!gone()) table.addSpare(spare) })
  }
  writers.forEach((w, k) => {
    const chat = `chat-${seed}-${kind}-${k}`
    let sent = false
    const lat = () => w.slow ? 200 + rnd() * 400 : 20 + rnd() * 80 // one way: slow 3G about 200 to 600 ms
    for (let t = w.from, first = true; t < w.from + w.secs * 1000; t += 150 + rnd() * 200 + (w.pauses && rnd() < 1 / 40 ? 5_000 + rnd() * 20_000 : 0)) {
      const asks = first || kind === 'after'
      first = false
      if (asks) at(t, () => {
        agent.prepareChat = () => { n.signals++; at(t + lat(), () => arrive(chat, w.who, () => sent)); return true }
        prepareChatAhead(chat, null, base + t)
      })
    }
    const go = w.from + w.secs * 1000
    at(go + lat(), () => {
      sent = true
      const settingUp = pending.has(chat)
      const got = table.take(runStart({ chatId: chat }), 11, false, { kept: true, spare: true })
      out[k] = got !== null ? 'waiting' : settingUp ? 'starting' : 'cold'
    })
  })
  while (q.length > 0) {
    let m = 0
    for (let i = 1; i < q.length; i++) if (q[i].t < q[m].t || (q[i].t === q[m].t && q[i].i < q[m].i)) m = i
    const [e] = q.splice(m, 1)
    clock.advance(Math.max(0, e.t - clock.timers.now()))
    for (let k = 0; k < 5; k++) await null // an ended session's exit and release settle
    e.fn()
  }
  await table.dropAll()
  db.close()
  return { out, n }
}
const share = (xs, of) => `${xs.filter(x => x === of).length}/${xs.length}`

test('one person', async () => {
  for (const how of ['steady', 'slow 3G', 'with pauses']) for (const secs of [10, 55, 61, 90, 180, 300]) for (const kind of ['before', 'after']) {
    const got = []; const n = {}
    for (let seed = 1; seed <= 100; seed++) {
      const r = await run(kind, [{ who: 'm1', from: 0, secs, slow: how === 'slow 3G', pauses: how === 'with pauses' }], seed)
      got.push(...r.out)
      for (const k of Object.keys(r.n)) n[k] = (n[k] ?? 0) + r.n[k]
    }
    say({ case: 'one person', how, secs, kind, waiting: share(got, 'waiting'), cold: share(got, 'cold'), ...n })
  }
})

test('others at the same time', async () => {
  // `long` people write for 3 minutes; meanwhile 6 others, 25 s apart from 30 s on, write for 10 s each.
  for (const long of [1, 2, 3, 4, 5, 6]) for (const kind of ['before', 'after']) {
    const l = []; const s = []; let full = 0
    for (let seed = 1; seed <= 30; seed++) {
      const rnd = random(seed * 7)
      const w = [
        ...Array.from({ length: long }, (_, i) => ({ who: `long${i}`, from: rnd() * 10_000, secs: 180 })),
        ...Array.from({ length: 6 }, (_, i) => ({ who: `short${i}`, from: 30_000 + i * 25_000, secs: 10 })),
      ]
      const r = await run(kind, w, seed)
      l.push(...r.out.slice(0, long)); s.push(...r.out.slice(long)); full += r.n.full
    }
    say({ case: 'others', long, kind, longWaiting: share(l, 'waiting'), shortWaiting: share(s, 'waiting'), full })
  }
})

test('the same person in two tabs', async () => {
  // Writes for 5 minutes in one tab; in others opens a new task and writes for 10 s, `gap` apart.
  for (const gap of [60, 30, 15]) for (const kind of ['before', 'after']) {
    const l = []; const s = []; let limited = 0; let full = 0
    for (let seed = 1; seed <= 30; seed++) {
      const others = Array.from({ length: Math.floor(200 / gap) }, (_, i) => ({ who: 'm1', from: 40_000 + i * gap * 1000, secs: 10 }))
      const r = await run(kind, [{ who: 'm1', from: 0, secs: 300 }, ...others], seed)
      l.push(r.out[0]); s.push(...r.out.slice(1)); limited += r.n.limited; full += r.n.full
    }
    say({ case: 'two tabs', newTaskEveryS: gap, kind, longWaiting: share(l, 'waiting'), otherWaiting: share(s, 'waiting'), limited, full })
  }
})

test('one key', () => {
  const chats = Array.from({ length: 20 }, (_, i) => `c${i}`)
  agent.prepareChat = () => true
  let now = epoch += 3_600_000
  for (const c of chats) prepareChatAhead(c, null, now)
  const time = (fn) => { const N = 20_000; for (let i = 0; i < 2000; i++) fn(i); const t = performance.now(); for (let i = 0; i < N; i++) fn(i); return (performance.now() - t) / N * 1000 }
  const med = f => { const x = Array.from({ length: 7 }, f).sort((a, b) => a - b); return { median: +x[3].toFixed(2), max: +x[6].toFixed(2) } }
  say({ case: 'one key, microseconds', host: process.env.HOST ?? 'normal', held: med(() => time(() => prepareChatAhead('c1', null, now))), models: med(() => time(() => activeMode(agent.read(), agent.getSnapshot().settings, null))) })
  // 1,500 keys over 5 minutes: how often the model is looked up at all.
  let looked = 0
  const read = agent.read.bind(agent)
  const spy = vi.spyOn(agent, 'read').mockImplementation(() => { looked++; return read() })
  now += 3_600_000
  for (let i = 0; i < 1500; i++) prepareChatAhead('c-count', null, now + i * 200)
  spy.mockRestore()
  say({ case: 'keys', keys: 1500, modelLookups: looked })
})
