// The session store route (p3-design 8.5): `POST /store/append|load|list-subkeys`, scoped to the grant. The key's
// `sessionId` must be the grant's; the chat is always the grant's. R2 keys (r2-keys.ts `sessionKey`):
// `sessions/<chatId>/<sessionId>/<sha256(projectKey)>/<sub>/<part>.json`, `<sub>` = `m` (main transcript) or
// `s/<encodeURIComponent(subpath)>` (a subagent's), disjoint. A load pages R2's list 1,000 at a time, stops at 64 MB,
// and streams its answer (`entriesStream`). A delta load (`StoreLoad.delta`) lists the whole key (its size cap and the
// fingerprint of what it doesn't send need every part) but reads only the parts after its `after`. An append checks
// the run's token again once its body is read, just before the write: a requeue that revoked the token while the body
// came in (up to 16 MB) refuses the part, so an earlier attempt's batch can't land after the next attempt loaded the
// chat. The end-of-turn check catches one revoked between that check and the write.
import { StoreAppend, StoreListSubkeys, StoreLoad } from '../../shared/protocol/index.ts'
import type { StoreKey } from '../../shared/protocol/index.ts'
import { sessionKey, sessionPrefix } from '../db/r2-keys.ts'
import type { RunGrant, TokenRefusal } from '../do/brand-agent/tokens.ts'
import { SPEED_SWITCHES } from '../speed-switches.ts'
import type { EgressDeps } from './deps.ts'
import { jsonAnswer, parseJson, readCapped, scopeRefused, sha256Hex } from './http.ts'

type Listed = { key: string; size: number; etag: string }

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

/**
 * `recheck`: the run's token checked again (the egress's `checkRunToken` on the same token), just before an append
 * writes. `ahead`: how far a load reads ahead (the `STORE_DELTA_CHECK` switch's, or one part at a time with it off).
 */
export async function storeRoute(
  request: Request, path: string, grant: RunGrant, d: EgressDeps, recheck: () => Promise<RunGrant | { refused: TokenRefusal }>,
  ahead: ReadAhead = SPEED_SWITCHES.STORE_DELTA_CHECK ? STORE_READ_AHEAD : STORE_READ_SERIAL,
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
    const prefix = `${sessionPrefix(grant.chatId, grant.sessionId, project)}${subOf(body.data.key)}/`
    const parts: Listed[] = []
    let total = 0
    let cursor: string | undefined
    do {
      const page = await d.bucket.list({ prefix, cursor, limit: 1000 })
      for (const o of page.objects) {
        // Only this sub's own parts (a deeper key can't exist under `m/`, and `s/<enc>/` has no `/` in `<enc>`).
        if (o.key.slice(prefix.length).includes('/')) continue
        // The whole key's size, for a delta load too: the turn that takes it past the cap is refused, not the next load.
        total += o.size
        if (total > STORE_LOAD_MAX_BYTES) return jsonAnswer({ error: 'too_large' }, 413)
        parts.push({ key: o.key, size: o.size, etag: o.etag })
      }
      cursor = page.truncated ? page.cursor : undefined
    } while (cursor !== undefined)
    parts.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    const delta = body.data.delta
    if (delta === undefined) {
      if (parts.length === 0) return jsonAnswer({ entries: null })
      return new Response(entriesStream(d, parts, '{"entries":[', ahead), { headers: { 'content-type': 'application/json' } })
    }
    const idOf = (p: Listed) => p.key.slice(prefix.length, -'.json'.length)
    const after = delta.after
    const held = after === null ? parts : parts.filter(p => idOf(p) <= after)
    const newer = after === null ? parts : parts.filter(p => idOf(p) > after)
    const fingerprint = { count: held.length, digest: await sha256Hex(held.map(p => `${idOf(p)} ${p.etag}\n`).join('')) }
    if (newer.length === 0) return jsonAnswer(after === null ? { entries: null, last: null, fingerprint } : { entries: [], last: after, fingerprint })
    const head = `{"last":${JSON.stringify(idOf(newer.at(-1)!))},"fingerprint":${JSON.stringify(fingerprint)},"entries":[`
    return new Response(entriesStream(d, newer, head, ahead), { headers: { 'content-type': 'application/json' } })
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
