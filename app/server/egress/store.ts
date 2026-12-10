// The session store route (p3-design 8.5): `POST /store/append|load|list-subkeys`, scoped to the grant. The key's
// `sessionId` must be the grant's; the chat is always the grant's. R2 keys (r2-keys.ts `sessionKey`):
// `sessions/<chatId>/<sessionId>/<sha256(projectKey)>/<sub>/<part>.json`, `<sub>` = `m` (main transcript) or
// `s/<encodeURIComponent(subpath)>` (a subagent's), disjoint. A load pages R2's list 1,000 at a time, stops at 64 MB,
// and streams its answer (`entriesStream`). A delta load (`StoreLoad.delta`) lists from after its part only.
import { StoreAppend, StoreListSubkeys, StoreLoad } from '../../shared/protocol/index.ts'
import type { StoreKey } from '../../shared/protocol/index.ts'
import { sessionKey, sessionPrefix } from '../db/r2-keys.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { SPEED_SWITCHES } from '../speed-switches.ts'
import type { EgressDeps } from './deps.ts'
import { jsonAnswer, parseJson, readCapped, scopeRefused, sha256Hex } from './http.ts'

type Listed = { key: string; size: number }

/** How far a load reads ahead of what it has written: parts, and their bytes (one part over it still goes alone). */
export type ReadAhead = { parts: number; bytes: number }
/** The `STORE_DELTA_CHECK` switch's read-ahead: R2 reads overlap, and memory holds at most 8 MiB read ahead. */
export const STORE_READ_AHEAD: ReadAhead = { parts: 16, bytes: 8 * 1024 * 1024 }
/** One part at a time (the switch off). */
export const STORE_READ_SERIAL: ReadAhead = { parts: 1, bytes: 0 }

/**
 * A load's answer, `{"entries":[...]}` (after `head`), streamed in part order: each part is the JSON array an append
 * wrote (its entries already parsed and checked then), so its inside is spliced in as it is, never parsed or
 * re-serialised. Reads run up to `ahead` in front of the part being written, so a long transcript costs a few R2 round
 * trips in a row, not one per part; memory holds what was read ahead (at most `ahead.bytes`, or one part over it: an
 * append is at most 16 MB), never the whole transcript, so the 64 MB stop fits a 128 MB isolate.
 */
function entriesStream(d: EgressDeps, parts: Listed[], head: string, ahead: ReadAhead): ReadableStream<Uint8Array> {
  const enc = new TextEncoder()
  const reads: (Promise<string | null> | undefined)[] = []
  let next = 0
  let i = 0
  let aheadBytes = 0
  let wrote = false
  const readAhead = () => {
    while (next < parts.length && (next === i || (next - i < ahead.parts && aheadBytes + parts[next]!.size <= ahead.bytes))) {
      const read = d.bucket.get(parts[next]!.key).then(o => (o ? o.text() : null))
      // Awaited in part order below, where a failure errors the stream; this only stops a read that fails before its
      // turn from being reported as unhandled meanwhile.
      read.catch(() => undefined)
      reads[next] = read
      aheadBytes += parts[next]!.size
      next++
    }
  }
  return new ReadableStream<Uint8Array>({
    start: c => c.enqueue(enc.encode(head)),
    // Each pull writes one part, or ends the answer. A part that adds nothing (gone since the listing, or `[]`) doesn't
    // end the pull: a pull that enqueues nothing isn't called again, and the answer would never finish.
    pull: async c => {
      for (;;) {
        if (i === parts.length) {
          c.enqueue(enc.encode(']}'))
          c.close()
          return
        }
        readAhead()
        const text = await reads[i]!
        reads[i] = undefined
        aheadBytes -= parts[i]!.size
        i++
        if (text === null) continue
        const trimmed = text.trim()
        if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
          c.error(new Error('a stored part is not a JSON array'))
          return
        }
        const inner = trimmed.slice(1, -1).trim()
        if (inner === '') continue
        c.enqueue(enc.encode(wrote ? `,${inner}` : inner))
        wrote = true
        return
      }
    },
  })
}

/** The most a store request body may be (an append's batch). */
export const STORE_BODY_MAX_BYTES = 16 * 1024 * 1024
/** A load past this many bytes stops with 413 (the store-size policy's, flagged to the orchestrator). */
export const STORE_LOAD_MAX_BYTES = 64 * 1024 * 1024


/** `m`, or `s/<encoded subpath>`. */
const subOf = (key: StoreKey) => (key.subpath === undefined ? 'm' : `s/${encodeURIComponent(key.subpath)}`)

/** `ahead`: how far a load reads ahead (the `STORE_DELTA_CHECK` switch's, or one part at a time with it off). */
export async function storeRoute(request: Request, path: string, grant: RunGrant, d: EgressDeps, ahead: ReadAhead = SPEED_SWITCHES.STORE_DELTA_CHECK ? STORE_READ_AHEAD : STORE_READ_SERIAL): Promise<Response> {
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
    // One object per part: a batch sent again carries the same part, so it overwrites rather than adds a copy.
    await d.bucket.put(key, JSON.stringify(body.data.entries), { httpMetadata: { contentType: 'application/json' } })
    return jsonAnswer({})
  }

  if (op === 'load') {
    const body = StoreLoad.safeParse(raw)
    if (!body.success) return jsonAnswer({ error: 'invalid' }, 400)
    if (body.data.key.sessionId !== grant.sessionId) return scopeRefused('store', d)
    const project = await sha256Hex(body.data.key.projectKey)
    const prefix = `${sessionPrefix(grant.chatId, grant.sessionId, project)}${subOf(body.data.key)}/`
    // A part id is digits and one dash (`StorePart`), so `startAfter` stays inside this sub's own prefix.
    const after = body.data.delta?.after ?? null
    const parts: Listed[] = []
    let total = 0
    let cursor: string | undefined
    do {
      const page = await d.bucket.list({ prefix, cursor, limit: 1000, ...(cursor === undefined && after !== null ? { startAfter: `${prefix}${after}.json` } : {}) })
      for (const o of page.objects) {
        // Only this sub's own parts (a deeper key can't exist under `m/`, and `s/<enc>/` has no `/` in `<enc>`).
        if (o.key.slice(prefix.length).includes('/')) continue
        total += o.size
        if (total > STORE_LOAD_MAX_BYTES) return jsonAnswer({ error: 'too_large' }, 413)
        parts.push({ key: o.key, size: o.size })
      }
      cursor = page.truncated ? page.cursor : undefined
    } while (cursor !== undefined)
    parts.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    if (body.data.delta === undefined) {
      if (parts.length === 0) return jsonAnswer({ entries: null })
      return new Response(entriesStream(d, parts, '{"entries":[', ahead), { headers: { 'content-type': 'application/json' } })
    }
    if (parts.length === 0) return jsonAnswer(after === null ? { entries: null, last: null } : { entries: [], last: after })
    const last = parts.at(-1)!.key.slice(prefix.length, -'.json'.length)
    return new Response(entriesStream(d, parts, `{"last":${JSON.stringify(last)},"entries":[`, ahead), { headers: { 'content-type': 'application/json' } })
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
