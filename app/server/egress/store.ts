// The session store route (p3-design 8.5): `POST /store/append|load|list-subkeys`, scoped to the grant. The key's
// `sessionId` must be the grant's; the chat is always the grant's. R2 keys (r2-keys.ts `sessionKey`):
// `sessions/<chatId>/<sessionId>/<sha256(projectKey)>/<sub>/<part>.json`, `<sub>` = `m` (main transcript) or
// `s/<encodeURIComponent(subpath)>` (a subagent's), disjoint, and chunks under `<sub>/c/` (below). A load pages R2's
// list 1,000 at a time, stops at 64 MB, and streams its answer (`entriesStream`). A delta load (`StoreLoad.delta`) lists the whole key (its size cap and the
// fingerprint of what it doesn't send need every part) but reads only the parts after its `after`. An append checks
// the run's token again once its body is read, just before the write: a requeue that revoked the token while the body
// came in (up to 16 MB) refuses the part, so an earlier attempt's batch can't land after the next attempt loaded the
// chat. The end-of-turn check catches one revoked between that check and the write.
//
// Chunks: a fresh start loads the whole transcript, and a Worker invocation has at most 6 R2 calls waiting at once, so a
// load of one part per object costs about parts / 6 R2 round trips. After a checkpoint's delta load answers (off the
// live path), the store copies a run of up to `STORE_CHUNK_PARTS` settled parts (at or before the load's `after`) into
// one chunk object, `<sub>/c/<first>.<last>.<cover>.<body>.json` (r2-keys.ts `sessionChunkKey`): `cover` digests the
// listed id and etag of every part it holds, `body` its own bytes. A chunk is written once and never rewritten, and no
// part is ever deleted, so the parts stay the truth: a load uses a chunk only while the listing's parts from `first`
// to `last` match its `cover` (a late append or a rewritten part there, and the load reads those parts instead), and
// a chunk whose bytes don't match `body` is logged and read as its parts. The size cap and the fingerprint count parts
// only. A chunk is a key one level deeper than the parts, which the part listing skips, so a Worker from before chunks
// reads the parts alone.
import { LAST_PART_HEADER, StoreAppend, StoreListSubkeys, StoreLoad } from '../../shared/protocol/index.ts'
import type { StoreKey } from '../../shared/protocol/index.ts'
import { sessionChunkKey, sessionKey, sessionPrefix } from '../db/r2-keys.ts'
import { SESSION_CHUNK_NAME } from '../db/session-chunk-key.ts'
import type { RunGrant, TokenRefusal } from '../do/brand-agent/tokens.ts'
import { safeError } from '../safe-error.ts'
import { SPEED_SWITCHES } from '../speed-switches.ts'
import type { EgressDeps } from './deps.ts'
import { jsonAnswer, parseJson, readCapped, scopeRefused, sha256Hex } from './http.ts'

type Listed = { key: string; size: number; etag: string }
/** A stored part, with its id (its key's last segment). */
type Part = Listed & { id: string }
/** A chunk as its key names it: the first and last part it holds, and its `cover` and `body` digests. */
type Chunk = { key: string; size: number; first: string; last: string; cover: string; body: string }
/** What a load reads: a part, or a chunk that stands for the run of parts `parts` (read in its place if it fails). */
type Item = { key: string; size: number; part?: Part; chunk?: { body: string; parts: Part[] } }

/** How many parts a chunk holds at most: a chat of 200 short turns (about 500 parts) loads in about 15 chunks and 31 parts. */
export const STORE_CHUNK_PARTS = 32
/** The most bytes a chunk holds (a load reads it whole, like a part). A part bigger than this is never chunked. */
export const STORE_CHUNK_MAX_BYTES = 4 * 1024 * 1024
/** The digests in a chunk's name: the first 32 hex characters of a SHA-256. */
const digest32 = async (s: string) => (await sha256Hex(s)).slice(0, 32)
/** Chats whose stale chunk is already logged in this object's lifetime: a late append leaves the same chunk stale on every load. */
const staleLogged = new Set<string>()
const STALE_LOGGED_MAX = 1024
/** The lines a part's id and etag add to a fingerprint (and to a chunk's `cover`). */
const lines = (parts: readonly Part[]) => parts.map(p => `${p.id} ${p.etag}\n`).join('')

/** A part's entries without the array's brackets (`''` for none); throws for anything but a JSON array. */
function innerOf(text: string): string {
  const trimmed = text.trim()
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) throw new Error('a stored part is not a JSON array')
  return trimmed.slice(1, -1).trim()
}
/** Parts' texts as one JSON array, in order: what streaming them would send, byte for byte. */
const joined = (texts: readonly string[]) => `[${texts.map(innerOf).filter(s => s !== '').join(',')}]`

/**
 * The chunks a load may use, each with the index range of the parts it holds: a chunk counts only when the listed
 * parts from its `first` to its `last` are the ones its `cover` names (same ids, same etags). `stale`: the others.
 */
async function usable(parts: readonly Part[], chunks: readonly Chunk[]): Promise<{ from: Map<number, { chunk: Chunk; to: number }>; stale: number }> {
  const at = new Map(parts.map((p, i) => [p.id, i]))
  const from = new Map<number, { chunk: Chunk; to: number }>()
  let stale = 0
  for (const chunk of chunks) {
    const a = at.get(chunk.first)
    const b = at.get(chunk.last)
    if (a === undefined || b === undefined || b < a || (await digest32(lines(parts.slice(a, b + 1)))) !== chunk.cover) {
      stale++
      continue
    }
    // Two usable chunks from one part (one written after the other went stale, and the stale one usable again): the longer.
    if ((from.get(a)?.to ?? -1) < b) from.set(a, { chunk, to: b })
  }
  return { from, stale }
}

/** What a load of `parts[start..end)` reads: each part, or a usable chunk in place of the run of parts it holds. */
function plan(parts: readonly Part[], start: number, end: number, from: Map<number, { chunk: Chunk; to: number }>): Item[] {
  const items: Item[] = []
  for (let i = start; i < end; ) {
    const c = from.get(i)
    if (c !== undefined && c.to < end) {
      items.push({ key: c.chunk.key, size: c.chunk.size, chunk: { body: c.chunk.body, parts: parts.slice(i, c.to + 1) } })
      i = c.to + 1
    } else {
      items.push({ key: parts[i]!.key, size: parts[i]!.size, part: parts[i]! })
      i++
    }
  }
  return items
}

/**
 * The next run of parts to chunk, from a plan of settled parts: the first run of `STORE_CHUNK_PARTS` parts in a row that
 * no chunk holds, or a shorter one (of two or more) that the next part would take past `STORE_CHUNK_MAX_BYTES`. The
 * same plan always gives the same run, so two writers write the same chunk. Null: none yet.
 */
function nextRun(items: readonly Item[]): Part[] | null {
  let run: Part[] = []
  let bytes = 0
  for (const item of items) {
    const p = item.part
    if (p === undefined || p.size > STORE_CHUNK_MAX_BYTES) {
      run = []
      bytes = 0
      continue
    }
    if (bytes + p.size > STORE_CHUNK_MAX_BYTES) {
      if (run.length >= 2) return run
      run = []
      bytes = 0
    }
    run.push(p)
    bytes += p.size
    if (run.length === STORE_CHUNK_PARTS) return run
  }
  return null
}

/** How far a load reads ahead of what it has written: parts, and their bytes (one part over it still goes alone). */
export type ReadAhead = { parts: number; bytes: number }
/**
 * The `STORE_DELTA_CHECK` switch's read-ahead: R2 reads overlap, and memory holds at most 2 MiB read ahead (several
 * chats' loads can share one isolate).
 */
export const STORE_READ_AHEAD: ReadAhead = { parts: 16, bytes: 2 * 1024 * 1024 }
/** One part at a time (the switch off). */
export const STORE_READ_SERIAL: ReadAhead = { parts: 1, bytes: 0 }

/**
 * A load's answer, `{"entries":[...]}` (after `head`), streamed in part order: each item is a JSON array (a part as an
 * append wrote it, its entries already parsed and checked then, or a chunk of such parts), so its inside is spliced in
 * as it is, never parsed or re-serialised. Reads run up to `ahead` in front of the item being written, so a long
 * transcript costs a few R2 round trips in a row, not one per item; memory holds what was read ahead (at most
 * `ahead.bytes`, or one item over it: an append is at most 16 MB, a chunk at most 4 MB), never the whole transcript, so
 * the 64 MB stop fits a 128 MB isolate. A chunk whose bytes don't match its name (gone, or not what was written) is
 * logged and read as its parts. `ended` is called once the answer is done (sent whole, failed or dropped).
 */
function entriesStream(d: EgressDeps, items: Item[], head: string, ahead: ReadAhead, ended: () => void): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  const reads: (Promise<string | null> | undefined)[] = []
  let next = 0
  let i = 0
  let aheadBytes = 0
  let wrote = false
  const text = (key: string) => d.bucket.get(key).then(o => (o ? o.text() : null))
  const read = async (item: Item): Promise<string | null> => {
    const got = await text(item.key)
    if (item.chunk === undefined) return got
    if (got !== null && (await digest32(got)) === item.chunk.body) return got
    d.log({ event: 'store_chunk_unreadable', why: got === null ? 'gone' : 'body', parts: item.chunk.parts.length, runner: d.runner })
    // Its parts were listed with the etags the chunk names; one gone since (the chat deleted) adds nothing, as above.
    return joined((await Promise.all(item.chunk.parts.map(p => text(p.key)))).filter((t): t is string => t !== null))
  }
  const readAhead = () => {
    while (next < items.length && (next === i || (next - i < ahead.parts && aheadBytes + items[next]!.size <= ahead.bytes))) {
      const r = read(items[next]!)
      // Awaited in item order below, where a failure errors the stream; this only stops a read that fails before its
      // turn from being reported as unhandled meanwhile.
      r.catch(() => undefined)
      reads[next] = r
      aheadBytes += items[next]!.size
      next++
    }
  }
  return new ReadableStream<Uint8Array>({
    start: c => c.enqueue(enc.encode(head)),
    // Each pull writes one item, or ends the answer. An item that adds nothing (gone since the listing, or `[]`) doesn't
    // end the pull: a pull that enqueues nothing isn't called again, and the answer would never finish.
    pull: async c => {
      try {
        for (;;) {
          if (i === items.length) {
            c.enqueue(enc.encode(']}'))
            c.close()
            ended()
            return
          }
          readAhead()
          const got = await reads[i]!
          reads[i] = undefined
          aheadBytes -= items[i]!.size
          i++
          if (got === null) continue
          const inner = innerOf(got)
          if (inner === '') continue
          c.enqueue(enc.encode(wrote ? `,${inner}` : inner))
          wrote = true
          return
        }
      } catch (e) {
        // A pull that throws errors the answer.
        ended()
        throw e
      }
    },
    cancel: () => ended(),
  })
}

/**
 * Copies the next run of settled parts (`parts[0..settled)`) into a chunk, if one is due (`nextRun`). Every part is
 * read back with the etag the listing gave it, or no chunk is written: what the chunk holds is exactly what its `cover`
 * names. Called after a load has answered, so it never holds a turn up.
 */
async function writeChunk(d: EgressDeps, parts: Part[], settled: number, from: Map<number, { chunk: Chunk; to: number }>, keyOf: (first: string, last: string, cover: string, body: string) => string): Promise<void> {
  const run = nextRun(plan(parts, 0, settled, from))
  if (run === null) return
  const texts = await Promise.all(run.map(async p => {
    const o = await d.bucket.get(p.key)
    if (o === null) return null
    if (o.etag !== p.etag) {
      // An R2 body left unread holds one of the invocation's 6 connections until it's read or cancelled.
      await o.body.cancel()
      return null
    }
    return o.text()
  }))
  if (texts.some(t => t === null)) {
    d.log({ event: 'store_chunk_skipped', why: 'part_changed', parts: run.length, runner: d.runner })
    return
  }
  const body = joined(texts as string[])
  const sha = await sha256Hex(body)
  const key = keyOf(run[0]!.id, run.at(-1)!.id, await digest32(lines(run)), sha.slice(0, 32))
  // The same run always makes the same bytes and so the same key: a second writer's put is the same object again.
  await d.bucket.put(key, body, { httpMetadata: { contentType: 'application/json' }, sha256: sha })
  d.log({ event: 'store_chunk_written', parts: run.length, bytes: new TextEncoder().encode(body).length, runner: d.runner })
}

/** The most a store request body may be (an append's batch). */
export const STORE_BODY_MAX_BYTES = 16 * 1024 * 1024
/** A load past this many bytes stops with 413 (the store-size policy's, flagged to the orchestrator). */
export const STORE_LOAD_MAX_BYTES = 64 * 1024 * 1024


/** `m`, or `s/<encoded subpath>`. */
const subOf = (key: StoreKey) => (key.subpath === undefined ? 'm' : `s/${encodeURIComponent(key.subpath)}`)

/**
 * `recheck`: the run's token checked again (the egress's `checkRunToken` on the same token), just before an append
 * writes. `ahead`: how far a load reads ahead (the `STORE_DELTA_CHECK` switch's, or one part at a time with it off).
 * `later`: runs work after the answer (a chunk's write), outside the request (`waitUntil`).
 */
export async function storeRoute(
  request: Request, path: string, grant: RunGrant, d: EgressDeps, recheck: () => Promise<RunGrant | { refused: TokenRefusal }>,
  ahead: ReadAhead = SPEED_SWITCHES.STORE_DELTA_CHECK ? STORE_READ_AHEAD : STORE_READ_SERIAL,
  later: (job: () => Promise<void>) => void = job => d.waitUntil(job()),
): Promise<Response> {
  if (request.method !== 'POST') return jsonAnswer({ error: 'method' }, 405)
  const op = path.slice('/store/'.length)
  if (op !== 'append' && op !== 'load' && op !== 'list-subkeys') return jsonAnswer({ error: 'not_found' }, 404)
  const bytes = await readCapped(request, STORE_BODY_MAX_BYTES)
  if (bytes === null) return jsonAnswer({ error: 'too_large' }, 413)
  const raw = parseJson(bytes)

  if (op === 'append') {
    const body = StoreAppend.safeParse(raw)
    if (!body.success) return jsonAnswer({ error: 'invalid' }, 400)
    if (body.data.key.sessionId !== grant.sessionId) return scopeRefused('store', d)
    const project = await sha256Hex(body.data.key.projectKey)
    const key = sessionKey(grant.chatId, grant.sessionId, project, subOf(body.data.key), body.data.part)
    const still = await recheck()
    if ('refused' in still) {
      d.log({ event: 'egress_refused', route: 'store', why: still.refused, at: 'write', runner: d.runner })
      return jsonAnswer({ error: 'refused' }, 401)
    }
    // One object per part: a batch sent again carries the same part, so it overwrites rather than adds a copy.
    await d.bucket.put(key, JSON.stringify(body.data.entries), { httpMetadata: { contentType: 'application/json' } })
    return jsonAnswer({})
  }

  if (op === 'load') {
    const body = StoreLoad.safeParse(raw)
    if (!body.success) return jsonAnswer({ error: 'invalid' }, 400)
    if (body.data.key.sessionId !== grant.sessionId) return scopeRefused('store', d)
    const project = await sha256Hex(body.data.key.projectKey)
    const sub = subOf(body.data.key)
    const prefix = `${sessionPrefix(grant.chatId, grant.sessionId, project)}${sub}/`
    const parts: Part[] = []
    const chunks: Chunk[] = []
    let total = 0
    let cursor: string | undefined
    do {
      const page = await d.bucket.list({ prefix, cursor, limit: 1000 })
      for (const o of page.objects) {
        const rest = o.key.slice(prefix.length)
        // Only this sub's own parts and chunks (`s/<enc>/` has no `/` in `<enc>`, so a subagent's keys aren't under `m/`).
        if (rest.includes('/')) {
          const c = SESSION_CHUNK_NAME.exec(rest)
          if (c !== null) chunks.push({ key: o.key, size: o.size, first: c[1]!, last: c[2]!, cover: c[3]!, body: c[4]! })
          continue
        }
        // The whole key's size, for a delta load too: the turn that takes it past the cap is refused, not the next load.
        // Parts only: a chunk is a copy of parts.
        total += o.size
        if (total > STORE_LOAD_MAX_BYTES) return jsonAnswer({ error: 'too_large' }, 413)
        parts.push({ key: o.key, size: o.size, etag: o.etag, id: rest.slice(0, -'.json'.length) })
      }
      cursor = page.truncated ? page.cursor : undefined
    } while (cursor !== undefined)
    parts.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const { from, stale } = await usable(parts, chunks)
    if (stale > 0 && !staleLogged.has(grant.chatId)) {
      if (staleLogged.size >= STALE_LOGGED_MAX) staleLogged.delete(staleLogged.values().next().value!)
      staleLogged.add(grant.chatId)
      d.log({ event: 'store_chunks_stale', chunks: stale, runner: d.runner })
    }
    let ended!: () => void
    const answered = new Promise<void>(r => (ended = r))
    const stream = (start: number, head: string) =>
      new Response(entriesStream(d, plan(parts, start, parts.length, from), head, ahead, ended), { headers: { 'content-type': 'application/json' } })
    const delta = body.data.delta
    if (delta === undefined) {
      if (parts.length === 0) return jsonAnswer({ entries: null })
      const res = stream(0, '{"entries":[')
      res.headers.set(LAST_PART_HEADER, parts.at(-1)!.id)
      return res
    }
    const after = delta.after
    const firstNewer = after === null ? -1 : parts.findIndex(p => p.id > after)
    const settled = firstNewer === -1 ? parts.length : firstNewer
    const fingerprint = { count: settled, digest: await sha256Hex(lines(parts.slice(0, settled))) }
    // A checkpoint's load (one that names a part it already holds): once it has answered, the parts at or before
    // `after` are settled, and the next run of them may go into a chunk. A prestart token only reads.
    if (after !== null && settled >= 2 && grant.listOnly !== true) {
      later(async () => {
        await answered
        try {
          await writeChunk(d, parts, settled, from, (first, last, cover, digest) => sessionChunkKey(grant.chatId, grant.sessionId, project, sub, first, last, cover, digest))
        } catch (e) {
          // Nothing waits on a chunk (a load reads the parts without it), so a failed write is only logged.
          d.log({ event: 'store_chunk_failed', error: safeError(e), runner: d.runner })
        }
      })
    }
    const newer = after === null ? 0 : settled
    if (newer === parts.length) {
      ended()
      return jsonAnswer(after === null ? { entries: null, last: null, fingerprint } : { entries: [], last: after, fingerprint })
    }
    return stream(newer, `{"last":${JSON.stringify(parts.at(-1)!.id)},"fingerprint":${JSON.stringify(fingerprint)},"entries":[`)
  }

  const body = StoreListSubkeys.safeParse(raw)
  if (!body.success) return jsonAnswer({ error: 'invalid' }, 400)
  if (body.data.key.sessionId !== grant.sessionId) return scopeRefused('store', d)
  const project = await sha256Hex(body.data.key.projectKey)
  const prefix = `${sessionPrefix(grant.chatId, grant.sessionId, project)}s/`
  const subkeys = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await d.bucket.list({ prefix, cursor, delimiter: '/', limit: 1000 })
    for (const p of page.delimitedPrefixes) subkeys.add(decodeURIComponent(p.slice(prefix.length, -1)))
    cursor = page.truncated ? page.cursor : undefined
  } while (cursor !== undefined)
  return jsonAnswer({ subkeys: [...subkeys].sort() })
}
