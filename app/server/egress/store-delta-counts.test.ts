// What a turn's start and end cost the store as a chat grows: stored sessions of 10, 50, 100 and 200 turns, each driven
// for one more turn by the runner's real adapter over the real store route and R2, with the delta check (the
// `STORE_DELTA_CHECK` switch on: delta load, parts read ahead) and without it (today's: whole loads, one part at a time).
// Ways it can fail, written first:
//  - the delta turn's end reads more than the parts the turn wrote, or more as the chat grows;
//  - the delta start's R2 reads still run one after another (a chain as long as the transcript);
//  - either check's checkpoint isn't the whole transcript's state, or the switch-off numbers aren't today's;
//  - the chunk a delta checkpoint leaves for after its answer reads more than one run of parts, or runs inside it.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { countGuard } from '../../shared/testing/count-guard.ts'
import { sessionKey } from '../db/r2-keys.ts'
import { STORE_CHUNK_PARTS, STORE_READ_AHEAD, STORE_READ_SERIAL } from './store.ts'
import { GRANT } from './testing/harness.ts'
import {
  adapterModule, countingBucket, PROXY_URL, sdkAppend, stateOf, storeFetch, type Entry, type Key, type ProxyCounts, type R2Counts,
} from './testing/store-session.ts'

const FILE = 'server/egress/store-delta-counts.test.ts'
const END = 'at the end of a turn'
const START = 'at the start of a turn'
const KEY: Key = { projectKey: '/work/project', sessionId: GRANT.sessionId }
const SIZES = [10, 50, 100, 200]
/** A turn as the SDK mirrors it: the person's message, a tool call, its result, the answer; one stored part each. */
const PARTS_PER_TURN = 4
const turnBatches = (t: number): Entry[][] =>
  ['user', 'assistant', 'user', 'assistant'].map((type, i) => [{ type, uuid: `t${t}-${i}`, text: `turn ${t} line ${i} `.padEnd(300, '.') }])
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('')

type Cost = { r2: R2Counts; proxy: ProxyCounts }
type Measured = { start: Cost; end: Cost; writes: Cost; later: Cost & { jobs: number } }
let chats = 0

/** A stored session of `turns` turns (written straight to R2, as earlier runs left it), then one more turn measured. */
async function measure(turns: number, delta: boolean): Promise<Measured> {
  const { createStoreAdapter, partId } = await adapterModule()
  const grant = { ...GRANT, chatId: `counts-${delta ? 'd' : 'f'}-${turns}-${++chats}` }
  const project = await sha(KEY.projectKey)
  const history: Entry[] = []
  const T0 = 1_700_000_000_000
  // In part order (turn, then line), as a load returns them.
  await Promise.all(Array.from({ length: turns }, (_, t) => turnBatches(t)).flatMap((batches, t) => batches.map((b, i) => {
    history.push(...b)
    return env.FILES.put(sessionKey(grant.chatId, grant.sessionId, project, 'm', partId(T0 + t * 10 + i, 1)), JSON.stringify(b))
  })))
  const r2 = countingBucket(env.FILES)
  const proxy = await storeFetch(r2.bucket, grant, delta ? STORE_READ_AHEAD : STORE_READ_SERIAL)
  const snap = (): Cost => ({ r2: { ...r2.counts }, proxy: { ...proxy.counts } })
  const reset = () => (r2.reset(), proxy.reset())
  let tick = 0
  const a = createStoreAdapter({ fetch: proxy.fetch, proxyUrl: PROXY_URL, now: () => T0 + 1e9 + tick++, expect: stateOf(history), delta })

  reset()
  const loaded = await a.store.load(KEY)
  const start = snap()
  expect(loaded).toHaveLength(turns * PARTS_PER_TURN)
  expect(a.resumeCheck()).toEqual({ state: 'ok' })

  reset()
  const mine = turnBatches(turns)
  for (const b of mine) expect(await sdkAppend(a, KEY, b)).toBe(true)
  const writes = snap()

  reset()
  const cp = await a.checkpoint()
  const end = snap()
  reset()
  const jobs = await proxy.later()
  const later = { ...snap(), jobs }
  expect(cp).toEqual({ ok: true, entries: PARTS_PER_TURN, repaired: 0, main: stateOf([...(loaded ?? []), ...mine.flat()]) })
  return { start, end, writes, later }
}

describe('a turn\'s store cost against the chat\'s length', () => {
  it('the delta turn-end reads only what the turn wrote, flat from 10 to 200 turns; the start reads ahead', async () => {
    const rows: { turns: number; full: Measured; delta: Measured }[] = []
    for (const turns of SIZES) rows.push({ turns, full: await measure(turns, false), delta: await measure(turns, true) })

    const line = (turns: number, mode: string, m: Measured) =>
      `| ${turns} | ${mode} | ${m.start.r2.list} / ${m.start.r2.get} / ${m.start.r2.chain} | ${m.start.proxy.receivedBytes} | ` +
      `${m.end.proxy.requests} | ${m.end.r2.list} / ${m.end.r2.get} / ${m.end.r2.chain} | ${m.end.r2.getBytes} | ${m.end.proxy.receivedBytes} | ${m.writes.r2.put} |`
    console.log([
      '| Stored turns | Check | Start: R2 list / get / chain | Start: bytes to the session | End: proxy requests | End: R2 list / get / chain | End: R2 bytes read | End: bytes to the session | Turn: R2 puts |',
      '|---|---|---|---|---|---|---|---|---|',
      ...rows.flatMap(r => [line(r.turns, 'full (switch off)', r.full), line(r.turns, 'delta (switch on)', r.delta)]),
    ].join('\n'))

    for (const { turns, full, delta } of rows) {
      const parts = turns * PARTS_PER_TURN
      // Today's: the end reloads the whole transcript, one part after another.
      expect(full.end.r2.get).toBe(parts + PARTS_PER_TURN)
      expect(full.end.r2.chain).toBe(full.end.r2.list + parts + PARTS_PER_TURN)
      expect(full.start.r2.chain).toBe(full.start.r2.list + parts)
      // The delta end: one request, one listing, the turn's own parts read side by side.
      expect(delta.end.proxy.requests, countGuard(END, `store requests in a chat of ${turns} turns`, FILE)).toBe(1)
      expect(delta.end.r2, countGuard(END, `R2 reads (listings, gets, reads in a row) in a chat of ${turns} turns`, FILE)).toMatchObject({ list: 1, get: PARTS_PER_TURN, chain: 2 })
      // The start reads every part (the SDK needs the transcript), at most 16 in flight: the chain is the listing pages
      // plus one step per 16 parts.
      expect(delta.start.r2.get, countGuard(START, `R2 gets in a chat of ${turns} turns`, FILE)).toBe(parts)
      expect(delta.start.r2.chain, countGuard(START, `R2 reads in a row in a chat of ${turns} turns`, FILE)).toBeLessThanOrEqual(delta.start.r2.list + Math.ceil(parts / STORE_READ_AHEAD.parts))
      // The same bytes reach the session at the start either way, but for the delta load's last part id and fingerprint.
      const extra = `"last":"${'0'.repeat(22)}","fingerprint":{"count":${parts},"digest":"${'0'.repeat(64)}"},`
      expect(delta.start.proxy.receivedBytes - full.start.proxy.receivedBytes).toBe(extra.length)
      // Writes don't change.
      expect(delta.writes.r2.put, countGuard('during a turn', `R2 writes in a chat of ${turns} turns`, FILE)).toBe(PARTS_PER_TURN)
      expect(full.writes.r2.put).toBe(PARTS_PER_TURN)
      // After the delta end's answer: one chunk of the history's first run, never more; the full check leaves nothing.
      expect(delta.later.r2, countGuard('after a turn\'s end', `R2 reads and writes for a chunk in a chat of ${turns} turns`, FILE)).toMatchObject({ list: 0, get: STORE_CHUNK_PARTS, put: 1 })
      expect(full.later.jobs).toBe(0)
    }
    // Flat: the delta end reads back exactly the bytes the turn wrote, whatever the chat's length.
    for (const { delta } of rows) expect(delta.end.r2.getBytes, countGuard(END, 'bytes read back, which must equal the bytes the turn wrote, whatever the chat\'s length', FILE)).toBe(delta.writes.r2.putBytes)
  })
})
