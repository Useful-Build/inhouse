// The store's chunks (store.ts): a run of settled parts copied into one object after a checkpoint's load, so a fresh
// start reads a handful of objects instead of every part. Ways it can fail, written first:
//  1. a load that uses a chunk answers other bytes than the same load from the parts alone: entries lost, doubled or
//     out of order, after appends, SDK retries (same or other content), late appends inside a chunk's run, a part gone,
//     two writers racing to write the same chunk, or a chunk's bytes not what was written;
//  2. a chunk changes what a delta load names: its fingerprint or last part, or the 64 MB cap counts it;
//  3. a long chat's fresh start still reads one object per part (the cost this exists to cut), or a checkpoint's answer
//     waits on the chunk's write;
//  4. a chunk is written over parts that aren't settled, more than once for the same run, or a Worker from before
//     chunks would read one as a part.
import { fc } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { runs } from '../../shared/testing/prop-runs.ts'
import { sessionKey, sessionPrefix } from '../db/r2-keys.ts'
import { STORE_CHUNK_MAX_BYTES, STORE_CHUNK_PARTS, STORE_LOAD_MAX_BYTES, STORE_READ_AHEAD, storeRoute } from './store.ts'
import { GRANT, harness } from './testing/harness.ts'
import { countingBucket, type Key } from './testing/store-session.ts'

const bucket = env.FILES
const KEY: Key = { projectKey: '/work/project', sessionId: GRANT.sessionId }
const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('')
/** Part ids leave room below each one (`counter` 500000) for a late append between two parts. */
const part = (n: number, counter = 500_000) => `${String(1_700_000_000_000 + n * 10).padStart(15, '0')}-${String(counter).padStart(6, '0')}`
let chats = 0

/**
 * R2 in memory, for the property's many runs: keys listed in order (pages of `limit`, 1,000 at most), an object's etag
 * the MD5 of its bytes (as R2's for a single upload), and a put's `sha256` checked as R2 checks it. Test code only.
 */
function memoryBucket(): R2Bucket {
  const objects = new Map<string, { text: string; etag: string; size: number }>()
  const md5 = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('MD5', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('')
  return {
    async put(key: string, text: string, o?: R2PutOptions) {
      if (typeof o?.sha256 === 'string' && o.sha256 !== (await sha(text))) throw new Error('put: sha256 mismatch')
      objects.set(key, { text, etag: await md5(text), size: new TextEncoder().encode(text).length })
      return null
    },
    async get(key: string) {
      const o = objects.get(key)
      return o === undefined ? null : { key, etag: o.etag, size: o.size, text: async () => o.text }
    },
    async delete(keys: string | string[]) {
      for (const k of typeof keys === 'string' ? [keys] : keys) objects.delete(k)
    },
    async list(o?: R2ListOptions) {
      const keys = [...objects.keys()].filter(k => k.startsWith(o?.prefix ?? '')).sort()
      const from = o?.cursor === undefined ? 0 : Number(o.cursor)
      const page = keys.slice(from, from + Math.min(o?.limit ?? 1000, 1000))
      const truncated = from + page.length < keys.length
      return { objects: page.map(key => ({ key, etag: objects.get(key)!.etag, size: objects.get(key)!.size })), truncated, cursor: truncated ? String(from + page.length) : undefined, delimitedPrefixes: [] }
    },
  } as unknown as R2Bucket
}

/**
 * One chat's main transcript, its store route over `r2` (work after an answer held until `later`), and its parts as
 * `raw` (the bucket under `r2`) holds them.
 */
async function chat(r2: R2Bucket = bucket, raw: R2Bucket = bucket, listOnly = false) {
  const g = { ...GRANT, chatId: `chunks-${++chats}`, ...(listOnly ? { listOnly: true as const } : {}) }
  const h = await harness({ bucket: r2 }, g)
  const project = await sha(KEY.projectKey)
  const prefix = `${sessionPrefix(g.chatId, g.sessionId, project)}m/`
  const jobs: (() => Promise<void>)[] = []
  const route = (body: unknown) =>
    storeRoute(new Request('http://egress.internal/store/load', { method: 'POST', body: JSON.stringify(body) }), '/store/load', g, h.deps, async () => g, STORE_READ_AHEAD, job => void jobs.push(job))
  /** A load's answer as text: the plain route, or a delta load after `after`. */
  const load = async (after?: string | null) => (await route(after === undefined ? { key: KEY } : { key: KEY, delta: { after } })).text()
  /** What `later` work the loads left, run now (in the order they were left). */
  const later = async () => {
    const due = jobs.splice(0)
    for (const job of due) await job()
    return due.length
  }
  const put = (id: string, entries: unknown[]) => raw.put(sessionKey(g.chatId, g.sessionId, project, 'm', id), JSON.stringify(entries))
  const listed = async () => {
    const out: R2Object[] = []
    let cursor: string | undefined
    do {
      const page = await raw.list({ prefix, cursor })
      out.push(...page.objects)
      cursor = page.truncated ? page.cursor : undefined
    } while (cursor !== undefined)
    return out
  }
  const partsOf = async () => (await listed()).filter(o => !o.key.slice(prefix.length).includes('/')).sort((a, b) => (a.key < b.key ? -1 : 1))
  const chunksOf = async () => (await listed()).filter(o => o.key.slice(prefix.length).startsWith('c/'))
  /**
   * The answers the parts alone give (what the route answered before chunks), built here from R2 without the route:
   * the plain load's text, and a delta load's after `after`.
   */
  const fromParts = async (after?: string | null) => {
    const ps = await partsOf()
    const ids = ps.map(o => o.key.slice(prefix.length, -'.json'.length))
    const texts = await Promise.all(ps.map(async o => (await raw.get(o.key))!.text()))
    const inner = (from: number) => texts.slice(from).map(t => t.trim().slice(1, -1).trim()).filter(t => t !== '').join(',')
    if (after === undefined) return ps.length === 0 ? '{"entries":null}' : `{"entries":[${inner(0)}]}`
    const firstNewer = after === null ? ps.length : ids.findIndex(id => id > after) === -1 ? ps.length : ids.findIndex(id => id > after)
    const fingerprint = { count: firstNewer, digest: await sha(ps.slice(0, firstNewer).map((o, i) => `${ids[i]} ${o.etag}\n`).join('')) }
    if (after === null) return ps.length === 0 ? JSON.stringify({ entries: null, last: null, fingerprint }) : `{"last":${JSON.stringify(ids.at(-1))},"fingerprint":${JSON.stringify(fingerprint)},"entries":[${inner(0)}]}`
    if (firstNewer === ps.length) return JSON.stringify({ entries: [], last: after, fingerprint })
    return `{"last":${JSON.stringify(ids.at(-1))},"fingerprint":${JSON.stringify(fingerprint)},"entries":[${inner(firstNewer)}]}`
  }
  return { g, h, prefix, raw, load, later, put, partsOf, chunksOf, fromParts }
}

/** A run of `n` parts from `from`, each one entry (`u<n>`) or none. */
const writeParts = (c: Awaited<ReturnType<typeof chat>>, from: number, n: number) =>
  Promise.all(Array.from({ length: n }, (_, i) => c.put(part(from + i), (from + i) % 7 === 3 ? [] : [{ type: 'line', uuid: `u${from + i}` }])))

describe('a load with chunks is the load from the parts (failures 1, 2, 4)', () => {
  type Op =
    | { kind: 'append'; n: number }
    | { kind: 'retry'; at: number; same: boolean }
    | { kind: 'late'; at: number }
    | { kind: 'gone'; at: number }
    | { kind: 'checkpoint'; at: number | null; writers: 1 | 2 }
    | { kind: 'corrupt'; at: number; how: 'truncate' | 'other' }
  const op: fc.Arbitrary<Op> = fc.oneof(
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('append' as const), n: fc.integer({ min: 1, max: 40 }) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('retry' as const), at: fc.nat(), same: fc.boolean() }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('late' as const), at: fc.nat() }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('gone' as const), at: fc.nat() }) },
    { weight: 4, arbitrary: fc.record({ kind: fc.constant('checkpoint' as const), at: fc.option(fc.nat(), { nil: null }), writers: fc.constantFrom<1 | 2>(1, 2) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('corrupt' as const), at: fc.nat(), how: fc.constantFrom<'truncate' | 'other'>('truncate', 'other') }) },
  )

  it('for any appends, retries, late appends, lost parts, chunk writes (racing too) and corrupt chunks, every load answers the same bytes', async () => {
    let withChunks = 0
    await fc.assert(fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 12 }), async ops => {
      const mem = memoryBucket()
      const c = await chat(mem, mem)
      let next = 0
      let late = 0
      const ids = async () => (await c.partsOf()).map(o => o.key.slice(c.prefix.length, -'.json'.length))
      for (const o of ops) {
        const have = await ids()
        if (o.kind === 'append') {
          await writeParts(c, next, o.n)
          next += o.n
        } else if (o.kind === 'retry' && have.length > 0) {
          // The SDK's retry of a batch: the same part again, with the same bytes (the same etag) or, after a repair, others.
          const id = have[o.at % have.length]!
          const now = await (await c.raw.get(`${c.prefix}${id}.json`))!.text()
          await c.raw.put(`${c.prefix}${id}.json`, o.same ? now : JSON.stringify([{ type: 'retried', uuid: `r${id}` }]))
        } else if (o.kind === 'late' && have.length > 0) {
          // An earlier attempt's batch landing late, between two parts a chunk may already hold.
          const id = have[o.at % have.length]!
          await c.raw.put(`${c.prefix}${id.slice(0, 15)}-${String(++late).padStart(6, '0')}.json`, JSON.stringify([{ type: 'late', uuid: `l${late}` }]))
        } else if (o.kind === 'gone' && have.length > 0) {
          await c.raw.delete(`${c.prefix}${have[o.at % have.length]!}.json`)
        } else if (o.kind === 'checkpoint' && have.length > 0) {
          const after = o.at === null ? have.at(-1)! : have[o.at % have.length]!
          // Each answer is read whole before the work it left runs, as the Worker's `waitUntil` runs it after the answer.
          for (let w = 0; w < o.writers; w++) expect(await c.load(after)).toBe(await c.fromParts(after))
          await c.later()
        } else if (o.kind === 'corrupt') {
          const chunks = await c.chunksOf()
          if (chunks.length > 0) {
            const k = chunks[o.at % chunks.length]!.key
            const text = await (await c.raw.get(k))!.text()
            await c.raw.put(k, o.how === 'truncate' ? text.slice(0, Math.max(1, Math.floor(text.length / 2))) + ']' : '[{"type":"not-what-was-written"}]')
          }
        }
        // Every load: the plain one, a fresh start's (after null) and a checkpoint's after the middle part.
        const now = await ids()
        for (const after of [undefined, null, ...(now.length > 0 ? [now[Math.floor(now.length / 2)]!] : [])]) expect(await c.load(after)).toBe(await c.fromParts(after))
        // A load leaves work only when it names a part, and the work is run before the next op: none is left behind.
        await c.later()
      }
      if ((await c.chunksOf()).length > 0) withChunks++
    }), { numRuns: runs('default') })
    // Not vacuous: a share of the runs had chunks for the loads to use or skip.
    expect(withChunks).toBeGreaterThan(0)
  })

  it('a chunk is used only while every part it holds is listed with the etag it names; otherwise the parts are read', async () => {
    const r2 = countingBucket(bucket)
    const c = await chat(r2.bucket)
    await writeParts(c, 0, STORE_CHUNK_PARTS + 4)
    const last = part(STORE_CHUNK_PARTS + 3)
    await c.load(last)
    expect(await c.later()).toBe(1)
    expect(await c.chunksOf()).toHaveLength(1)
    const used = async () => {
      r2.reset()
      expect(await c.load(null)).toBe(await c.fromParts(null))
      const gets = r2.counts.get
      r2.reset()
      return gets
    }
    // In use: one get for the chunk, one for each part after it.
    expect(await used()).toBe(1 + 4)
    // A late append inside its run: the chunk no longer matches the listing, so every part is read (the late one too).
    await c.put(`${part(5).slice(0, 15)}-000001`, [{ type: 'late', uuid: 'late' }])
    expect(await used()).toBe(STORE_CHUNK_PARTS + 4 + 1)
    expect(c.h.logs).toContainEqual(expect.objectContaining({ event: 'store_chunks_stale', chunks: 1 }))
    // A part it holds gone from the listing: still ignored.
    const c2 = await chat(r2.bucket)
    await writeParts(c2, 0, STORE_CHUNK_PARTS)
    await c2.load(part(STORE_CHUNK_PARTS - 1))
    expect(await c2.later()).toBe(1)
    expect(await c2.chunksOf()).toHaveLength(1)
    await bucket.delete(`${c2.prefix}${part(9)}.json`)
    r2.reset()
    expect(await c2.load(null)).toBe(await c2.fromParts(null))
    expect(r2.counts.get).toBe(STORE_CHUNK_PARTS - 1)
  })

  it('a corrupt or truncated chunk is logged and read as its parts', async () => {
    const r2 = countingBucket(bucket)
    const c = await chat(r2.bucket)
    await writeParts(c, 0, STORE_CHUNK_PARTS)
    await c.load(part(STORE_CHUNK_PARTS - 1))
    await c.later()
    const [chunk] = await c.chunksOf()
    const text = await (await bucket.get(chunk!.key))!.text()
    // Cut to its first entry: still a JSON array, so a shape check alone would take it.
    await bucket.put(chunk!.key, text.slice(0, text.indexOf('},{') + 1) + ']')
    r2.reset()
    expect(await c.load(null)).toBe(await c.fromParts(null))
    expect(r2.counts.get).toBe(1 + STORE_CHUNK_PARTS)
    expect(c.h.logs).toContainEqual(expect.objectContaining({ event: 'store_chunk_unreadable', why: 'body', parts: STORE_CHUNK_PARTS }))
    expect(await c.load()).toBe(await c.fromParts())
  })

  it('a chunk is written once per run, only from settled parts, and two writers write the same object', async () => {
    const c = await chat()
    await writeParts(c, 0, 2 * STORE_CHUNK_PARTS - 1)
    // A fresh start's load names no part it held: nothing is settled, nothing written.
    await c.load(null)
    await c.load()
    expect(await c.later()).toBe(0)
    // A checkpoint after the 31st part: not a full run yet.
    await c.load(part(STORE_CHUNK_PARTS - 2))
    await c.later()
    expect(await c.chunksOf()).toHaveLength(0)
    // After the 32nd part, twice, both answered before either writes: one object, the first run.
    await c.load(part(STORE_CHUNK_PARTS - 1))
    await c.load(part(STORE_CHUNK_PARTS - 1))
    expect(await c.later()).toBe(2)
    const one = await c.chunksOf()
    expect(one.map(o => o.key.slice(c.prefix.length + 2).split('.').slice(0, 2))).toEqual([[part(0), part(STORE_CHUNK_PARTS - 1)]])
    // Again at the same point: that run has its chunk, so nothing new (never rewritten: same etag, same upload).
    await c.load(part(2 * STORE_CHUNK_PARTS - 2))
    await c.later()
    const again = await c.chunksOf()
    expect(again.map(o => [o.key, o.etag, o.uploaded.getTime()])).toEqual(one.map(o => [o.key, o.etag, o.uploaded.getTime()]))
    expect(c.h.logs.filter(l => l.event === 'store_chunk_written')).toHaveLength(2)
  })

  it("a prestart token's load reads the parts and writes no chunk", async () => {
    const c = await chat(bucket, bucket, true)
    await writeParts(c, 0, STORE_CHUNK_PARTS)
    expect(await c.load(part(STORE_CHUNK_PARTS - 1))).toBe(await c.fromParts(part(STORE_CHUNK_PARTS - 1)))
    expect(await c.later()).toBe(0)
    expect(await c.chunksOf()).toHaveLength(0)
  })

  it('a part whose etag changed since the listing gets no chunk, and its unread body is cancelled (it would hold a connection)', async () => {
    let changed = ''
    let cancelled = 0
    // As R2 answers a part rewritten after the listing: another etag, its body not read yet.
    const rewriting = {
      list: (o?: R2ListOptions) => bucket.list(o),
      put: (k: string, v: string, o?: R2PutOptions) => bucket.put(k, v, o),
      get: async (k: string) => {
        const o = await bucket.get(k)
        if (o === null || k !== changed) return o
        await o.body.cancel()
        return { etag: 'rewritten', size: o.size, body: new ReadableStream({ cancel: () => void cancelled++ }), text: async () => '[]' }
      },
    } as unknown as R2Bucket
    const c = await chat(rewriting)
    await writeParts(c, 0, STORE_CHUNK_PARTS)
    changed = `${c.prefix}${part(7)}.json`
    expect(await c.load(part(STORE_CHUNK_PARTS - 1))).toBe(await c.fromParts(part(STORE_CHUNK_PARTS - 1)))
    expect(await c.later()).toBe(1)
    expect(await c.chunksOf()).toEqual([])
    expect(cancelled).toBe(1)
    expect(c.h.logs).toContainEqual(expect.objectContaining({ event: 'store_chunk_skipped', why: 'part_changed' }))
  })

  it('a chunk holds no more than its byte cap, and a part over it stays alone', async () => {
    const c = await chat()
    const big = 'x'.repeat(Math.floor(STORE_CHUNK_MAX_BYTES / 3) - 100)
    // Parts 0..3 just under a third of the cap each (three fit, four don't), part 4 over it, then small ones.
    await Promise.all([0, 1, 2, 3].map(i => c.put(part(i), [{ type: 'big', uuid: `b${i}`, big }])))
    await c.put(part(4), [{ type: 'huge', uuid: 'h', big: 'y'.repeat(STORE_CHUNK_MAX_BYTES) }])
    await writeParts(c, 5, STORE_CHUNK_PARTS)
    for (let i = 0; i < 4; i++) {
      await c.load(part(4 + STORE_CHUNK_PARTS))
      await c.later()
    }
    const runs = (await c.chunksOf()).map(o => ({ range: o.key.slice(c.prefix.length + 2).split('.').slice(0, 2), size: o.size }))
    expect(runs.map(r => r.range)).toEqual([[part(0), part(2)], [part(5), part(4 + STORE_CHUNK_PARTS)]])
    for (const r of runs) expect(r.size).toBeLessThanOrEqual(STORE_CHUNK_MAX_BYTES)
    expect(await c.load(null)).toBe(await c.fromParts(null))
  })

  it('the 64 MB cap counts parts only, and a chunk sits where the part listing never takes it for a part', async () => {
    const c = await chat()
    await writeParts(c, 0, STORE_CHUNK_PARTS)
    await c.load(part(STORE_CHUNK_PARTS - 1))
    await c.later()
    const [chunk] = await c.chunksOf()
    // One level below the parts: the part listing (here and in a Worker from before chunks) skips any key with a `/`.
    expect(chunk!.key.slice(c.prefix.length)).toMatch(/^c\/[^/]+$/)
    // Listed sizes: the parts sum to the cap exactly, and the chunk, the cap again, would cross it if it counted.
    const parts = await c.partsOf()
    const sizes = new Map(parts.map((p, i) => [p.key, i === 0 ? STORE_LOAD_MAX_BYTES - (parts.length - 1) * 10 : 10]))
    const sized = {
      list: async (o?: R2ListOptions) => {
        const page = await bucket.list(o)
        return { ...page, objects: page.objects.map(x => ({ key: x.key, etag: x.etag, size: sizes.get(x.key) ?? STORE_LOAD_MAX_BYTES })) }
      },
      get: (k: string) => bucket.get(k),
    } as unknown as R2Bucket
    const h = await harness({ bucket: sized }, c.g)
    const res = await storeRoute(new Request('http://egress.internal/store/load', { method: 'POST', body: JSON.stringify({ key: KEY, delta: { after: null } }) }), '/store/load', c.g, h.deps, async () => c.g, STORE_READ_AHEAD, () => undefined)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(await c.fromParts(null))
  })
})

describe("a long chat's fresh start (failure 3)", () => {
  /** A turn as the SDK mirrors it, about 2.5 parts a turn: three on even turns, two on odd ones. */
  const turn = (t: number): unknown[][] =>
    (t % 2 === 0 ? ['user', 'assistant', 'user'] : ['user', 'assistant']).map((type, i) => [{ type, uuid: `t${t}-${i}`, text: `turn ${t} line ${i} `.padEnd(300, '.') }])

  /**
   * A chat of `turns` turns, each ended by its checkpoint's delta load after the turn before's last part (as the runner
   * makes it), whose `later` work runs once it has answered; then the R2 cost of one fresh start's load.
   */
  async function freshStart(turns: number, chunked: boolean) {
    const r2 = countingBucket(bucket)
    const c = await chat(r2.bucket)
    let n = 0
    let base: string | null = null
    let liveGets = 0
    let laterGets = 0
    for (let t = 0; t < turns; t++) {
      const batches = turn(t)
      await Promise.all(batches.map((b, i) => c.put(part(n + i), b)))
      n += batches.length
      if (!chunked) continue
      r2.reset()
      await c.load(base)
      liveGets = Math.max(liveGets, r2.counts.get)
      r2.reset()
      await c.later()
      laterGets = Math.max(laterGets, r2.counts.get)
      base = part(n - 1)
    }
    r2.reset()
    expect(await c.load(null)).toBe(await c.fromParts(null))
    return { gets: r2.counts.get, chain: r2.counts.chain, list: r2.counts.list, parts: n, chunks: (await c.chunksOf()).length, liveGets, laterGets }
  }

  it('a 180-turn chat loads in a bounded number of R2 gets, fewer than a 40-turn chat without chunks', async () => {
    const before40 = await freshStart(40, false)
    const at180 = await freshStart(180, true)
    console.log(`fresh start: 40 turns without chunks ${before40.gets} gets (chain ${before40.chain}); 180 turns with chunks ${at180.gets} gets (chain ${at180.chain}), ${at180.chunks} chunks for ${at180.parts} parts`)
    expect(before40.gets).toBe(before40.parts)
    // Each chunk holds a full run of the parts settled by the last checkpoint (all but the last turn's two); the rest
    // is under a run plus the last turn's.
    expect(at180.chunks).toBe(Math.floor((at180.parts - 2) / STORE_CHUNK_PARTS))
    expect(at180.gets).toBe(at180.chunks + (at180.parts - at180.chunks * STORE_CHUNK_PARTS))
    expect(at180.gets).toBeLessThanOrEqual(STORE_CHUNK_PARTS + 3 + Math.ceil(at180.parts / STORE_CHUNK_PARTS))
    expect(at180.gets).toBeLessThan(before40.gets)
    // In a row: one listing, then a step per 16 objects read ahead.
    expect(at180.chain).toBeLessThanOrEqual(at180.list + Math.ceil(at180.gets / STORE_READ_AHEAD.parts))
    // A checkpoint's own load reads only the turn's parts; the chunk's write comes after its answer and reads one run.
    expect(at180.liveGets).toBeLessThanOrEqual(3)
    expect(at180.laterGets).toBeLessThanOrEqual(STORE_CHUNK_PARTS)
  })
})
