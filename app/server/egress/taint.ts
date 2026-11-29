// Fetch and argument leak check store (M1-G, N8; extended in M4-L, N49):
//
// How it works:
//  - Capture: after `/hub/` and `/mcp/` respond, and when `/files/` serves a text-like file to a session, extract
//    every high-signal token of the result and store their keyed HMAC-SHA-256 digests (first 16 bytes, 32-char
//    lowercase hex, keyed with `AUDIT_HASH_KEY` over a domain-separated input) in `egress_taint` before returning. A
//    result with more than 5,000 tokens fails the read closed (`TaintOverflowError`, a plain reason to the agent), so
//    junk earlier in a result can't push the real tokens out. A JSON result is parsed and its string and number leaves
//    and object keys walked (a JSON string inside a string, such as the hub's `result.content[].text`, is unwrapped),
//    so JSON escapes never glue characters onto a token; anything that isn't JSON is read as raw text.
//  - Own-token record (N49): when a hub capture names a runtime connection (`source.accountId`, `mcp:<slug>`), the same
//    digests are also stored in `connection_tokens` under that connection id, with 7-day retention (`seen_at_ms`) and a
//    per-connection row cap (`CONNECTION_TOKENS_MAX_ROWS`). So a list-then-get on one untrusted connection still passes
//    `argGuard` (`egress/arg-guard.ts`), while any token from another tool is refused toward an untrusted connection.
//  - What counts as private (decision L2, 2026-11-26): customer and order data is captured (names, emails, phones,
//    addresses, order numbers and ids, customer ids). Product catalogue data is not, decided by source and path: only
//    the fixed-shape Shopify tools (the hub tool name read from the request, never a connected `mcp:<slug>` tool) and
//    only their catalogue paths (`CATALOG_SHAPES` in shared/taint/tokens.ts): the product tools' titles, skus and
//    product/variant ids, and the order tools' line-item skus (and `order_get`'s line titles).
//  - Check: before DNS and on every redirect hop in `WebEgress` (`checkUrl`), and before forwarding arguments toward an
//    untrusted connection (`argGuard` -> `ownTokens` + `anyTainted`). Any non-expired digest present in `egress_taint`
//    (or while `egress_taint` is full with a row under `TAINT_FULL_GUARD_MS` old) refuses (`leak`).
//  - Retention and cap: `egress_taint` expires after 7 days and is capped at 50,000 rows; `connection_tokens` expires
//    after 7 days and is capped per connection at 10,000 rows (`CONNECTION_TOKENS_MAX_ROWS`), evicting oldest rows
//    strictly within that connection.
//  - Fail closed: a capture failure fails the tool/file response; a check failure refuses the fetch/call; an argument set
//    or URL with more than 4,096 candidate tokens refuses as `leak`.
import { AuditKeyMissingError } from '../db/audit.ts'
import { extractUrlTokens, MAX_ARG_CANDIDATES, resultTokens, type TaintSource } from '../../shared/taint/index.ts'

export {
  decodePercentTwoRounds, extractArgCandidates, extractArgTokens, extractTokens, extractUrlTokens, isTextLikeContentType,
  MAX_ARG_CANDIDATES, resultTokens, TAINT_MAX_TOKENS_PER_RESULT, TaintOverflowError, type CaptureTaint, type TaintSource,
} from '../../shared/taint/index.ts'

export const TAINT_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const TAINT_MAX_ROWS = 50_000
/** Maximum digest rows kept per runtime connection in `connection_tokens` (N49). */
export const CONNECTION_TOKENS_MAX_ROWS = 10_000
/** Bounded eviction size per capture write so one request never scans or deletes the whole table. */
export const TAINT_EVICT_BATCH = 500
/**
 * While `egress_taint` is full, checks stay closed (for inputs with candidate tokens not owned by the connection)
 * until its oldest row was seen this long ago: what eviction took from a full table was never newer than that row.
 */
export const TAINT_FULL_GUARD_MS = 24 * 60 * 60 * 1000
/** More candidate tokens than this in one URL refuses it (fail closed) rather than hashing and looking up all of them. */
export const MAX_URL_CANDIDATES = MAX_ARG_CANDIDATES
/** The MAC input's domain separator, so a digest here can't be linked to the audit log's hashes under the same key. */
const DIGEST_DOMAIN = 'egress-taint/v1\0'
/** Chunk sizes stay under D1's 100 bind-parameter limit per statement. */
const INSERT_CHUNK_ROWS = 40
const CONN_INSERT_CHUNK_ROWS = 30
const SELECT_CHUNK_DIGESTS = 90
const CONN_SELECT_CHUNK_DIGESTS = 85

const CONNECTION_ACCOUNT_ID = /^mcp:[a-z][a-z0-9]{1,23}$/

const enc = new TextEncoder()
const hmacKeys = new Map<string, Promise<CryptoKey>>()

/** First 16 bytes of HMAC-SHA-256(hashKey, `egress-taint/v1\0` + token) as 32-char lowercase hex. */
export async function digestToken(hashKey: string, token: string): Promise<string> {
  if (!hashKey) throw new AuditKeyMissingError()
  let key = hmacKeys.get(hashKey)
  if (!key) {
    key = crypto.subtle.importKey('raw', enc.encode(hashKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    hmacKeys.set(hashKey, key)
  }
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await key, enc.encode(`${DIGEST_DOMAIN}${token}`)))
  return [...mac.subarray(0, 16)].map(b => b.toString(16).padStart(2, '0')).join('')
}

export interface TaintStoreOptions {
  ttlMs?: number
  maxRows?: number
  maxConnectionRows?: number
  evictBatch?: number
}

export interface TaintStore {
  /**
   * Stores the digests of every high-signal token of a result (throws `TaintOverflowError` past 5,000). When `source`
   * names a runtime connection (`source.route === 'hub'` and `source.accountId`), also records them in `connection_tokens`.
   * Returns the token count.
   */
  capture(body: string, source: TaintSource): Promise<number>
  /**
   * Returns true if any candidate token in `url` matches a non-expired digest in `egress_taint`, if `url` has too many,
   * or if it has any while the table is full and its oldest row is under `TAINT_FULL_GUARD_MS` old.
   */
  checkUrl(url: URL): Promise<boolean>
  /**
   * Returns the subset of `tokens` that `accountId` previously returned within the retention window (`connection_tokens`).
   */
  ownTokens(accountId: string, tokens: readonly string[]): Promise<ReadonlySet<string>>
  /**
   * Returns true if any token in `tokens` matches a non-expired digest in `egress_taint`, if `tokens` has more than
   * `MAX_URL_CANDIDATES`, or if `tokens` is non-empty while `egress_taint` is full and its oldest row is under
   * `TAINT_FULL_GUARD_MS` old.
   */
  anyTainted(tokens: readonly string[]): Promise<boolean>
}

export function taintStore(
  db: D1Database,
  hashKey: string,
  now: () => number = () => Date.now(),
  opts: TaintStoreOptions = {},
): TaintStore {
  const ttlMs = opts.ttlMs ?? TAINT_TTL_MS
  const maxRows = opts.maxRows ?? TAINT_MAX_ROWS
  const maxConnectionRows = opts.maxConnectionRows ?? CONNECTION_TOKENS_MAX_ROWS
  const evictBatch = opts.evictBatch ?? TAINT_EVICT_BATCH

  /**
   * Whether `egress_taint` is full with its oldest row seen under `TAINT_FULL_GUARD_MS` ago. The oldest time is an
   * index edge read; the count runs only when that row is recent and the rowid span reaches the cap.
   */
  async function fullOfRecent(atMs: number): Promise<boolean> {
    const edge = await db
      .prepare('SELECT (SELECT min(seen_at_ms) FROM egress_taint) AS oldest, (SELECT max(rowid) FROM egress_taint) - (SELECT min(rowid) FROM egress_taint) + 1 AS span')
      .first<{ oldest: number | null; span: number | null }>()
    if (!edge || edge.oldest === null || edge.oldest <= atMs - TAINT_FULL_GUARD_MS || (edge.span ?? 0) < maxRows) return false
    const count = (await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<{ n: number }>())?.n ?? 0
    return count >= maxRows
  }

  /** Evicts oldest `egress_taint` rows down to `maxRows`, bounded per capture. */
  async function enforceCap(inserted: number): Promise<void> {
    const span = await db
      .prepare('SELECT (SELECT max(rowid) FROM egress_taint) - (SELECT min(rowid) FROM egress_taint) + 1 AS n')
      .first<{ n: number | null }>()
    if ((span?.n ?? 0) <= maxRows) return
    await db
      .prepare(
        'DELETE FROM egress_taint WHERE rowid IN (SELECT rowid FROM egress_taint ORDER BY seen_at_ms ASC, rowid ASC LIMIT max(0, min((SELECT COUNT(*) FROM egress_taint) - ?, ?)))',
      )
      .bind(maxRows, Math.max(evictBatch, inserted))
      .run()
  }

  /** Evicts oldest `connection_tokens` rows strictly for `accountId` down to `maxConnectionRows`. */
  async function enforceConnectionCap(accountId: string, inserted: number): Promise<void> {
    const count = (await db.prepare('SELECT COUNT(*) AS n FROM connection_tokens WHERE account_id = ?').bind(accountId).first<{ n: number }>())?.n ?? 0
    if (count <= maxConnectionRows) return
    await db
      .prepare(
        'DELETE FROM connection_tokens WHERE n IN (SELECT n FROM connection_tokens WHERE account_id = ? ORDER BY seen_at_ms ASC, n ASC LIMIT max(0, min((SELECT COUNT(*) FROM connection_tokens WHERE account_id = ?) - ?, ?)))',
      )
      .bind(accountId, accountId, maxConnectionRows, Math.max(evictBatch, inserted))
      .run()
  }

  async function anyTainted(tokens: readonly string[]): Promise<boolean> {
    const unique = [...new Set(tokens)]
    if (unique.length === 0) return false
    if (unique.length > MAX_URL_CANDIDATES) return true
    const digests = await Promise.all(unique.map(t => digestToken(hashKey, t)))
    const at = now()
    const cutoff = at - ttlMs
    const stmts: D1PreparedStatement[] = []
    for (let i = 0; i < digests.length; i += SELECT_CHUNK_DIGESTS) {
      const chunk = digests.slice(i, i + SELECT_CHUNK_DIGESTS)
      stmts.push(
        db
          .prepare(`SELECT 1 AS hit FROM egress_taint WHERE seen_at_ms >= ? AND digest IN (${chunk.map(() => '?').join(', ')}) LIMIT 1`)
          .bind(cutoff, ...chunk),
      )
    }
    const results = await db.batch<{ hit: number }>(stmts)
    if (results.some(r => r.results.length > 0)) return true
    return fullOfRecent(at)
  }

  return {
    async capture(body: string, source: TaintSource): Promise<number> {
      const accountId = source.route === 'hub' ? source.accountId : undefined
      if (accountId !== undefined && !CONNECTION_ACCOUNT_ID.test(accountId)) {
        throw new Error('invalid connection accountId')
      }
      const tokens = resultTokens(body, source)
      if (tokens.length === 0) return 0
      const digests = await Promise.all(tokens.map(t => digestToken(hashKey, t)))
      const at = now()
      const cutoff = at - ttlMs

      // Bounded expiry delete first, then the digests (a re-sighted one is replaced: fresh time, fresh rowid/n).
      const stmts: D1PreparedStatement[] = [
        db
          .prepare('DELETE FROM egress_taint WHERE rowid IN (SELECT rowid FROM egress_taint WHERE seen_at_ms < ? ORDER BY seen_at_ms ASC LIMIT ?)')
          .bind(cutoff, evictBatch),
      ]
      for (let i = 0; i < digests.length; i += INSERT_CHUNK_ROWS) {
        const chunk = digests.slice(i, i + INSERT_CHUNK_ROWS)
        const params: (string | number)[] = []
        for (const d of chunk) params.push(d, at)
        stmts.push(db.prepare(`INSERT OR REPLACE INTO egress_taint (digest, seen_at_ms) VALUES ${chunk.map(() => '(?, ?)').join(', ')}`).bind(...params))
      }
      if (accountId !== undefined) {
        stmts.push(
          db
            .prepare('DELETE FROM connection_tokens WHERE n IN (SELECT n FROM connection_tokens WHERE seen_at_ms < ? ORDER BY seen_at_ms ASC, n ASC LIMIT ?)')
            .bind(cutoff, evictBatch),
        )
        for (let i = 0; i < digests.length; i += CONN_INSERT_CHUNK_ROWS) {
          const chunk = digests.slice(i, i + CONN_INSERT_CHUNK_ROWS)
          const params: (string | number)[] = []
          for (const d of chunk) params.push(accountId, d, at)
          stmts.push(
            db.prepare(`INSERT OR REPLACE INTO connection_tokens (account_id, digest, seen_at_ms) VALUES ${chunk.map(() => '(?, ?, ?)').join(', ')}`).bind(...params),
          )
        }
      }
      await db.batch(stmts)
      await enforceCap(digests.length)
      if (accountId !== undefined) await enforceConnectionCap(accountId, digests.length)
      return digests.length
    },

    checkUrl(url: URL): Promise<boolean> {
      const tokens = extractUrlTokens(url)
      return anyTainted(tokens)
    },

    async ownTokens(accountId: string, tokens: readonly string[]): Promise<ReadonlySet<string>> {
      if (!CONNECTION_ACCOUNT_ID.test(accountId)) throw new Error('invalid connection accountId')
      const unique = [...new Set(tokens.map(t => t.toLowerCase()))]
      if (unique.length === 0) return new Set()
      if (unique.length > MAX_URL_CANDIDATES) throw new Error('too many candidate tokens')
      const pairs = await Promise.all(unique.map(async t => [t, await digestToken(hashKey, t)] as const))
      const byDigest = new Map<string, string[]>()
      for (const [token, digest] of pairs) {
        const list = byDigest.get(digest)
        if (list) list.push(token)
        else byDigest.set(digest, [token])
      }
      const digests = [...byDigest.keys()]
      const cutoff = now() - ttlMs
      const stmts: D1PreparedStatement[] = []
      for (let i = 0; i < digests.length; i += CONN_SELECT_CHUNK_DIGESTS) {
        const chunk = digests.slice(i, i + CONN_SELECT_CHUNK_DIGESTS)
        stmts.push(
          db
            .prepare(`SELECT digest FROM connection_tokens WHERE account_id = ? AND seen_at_ms >= ? AND digest IN (${chunk.map(() => '?').join(', ')})`)
            .bind(accountId, cutoff, ...chunk),
        )
      }
      const results = await db.batch<{ digest: string }>(stmts)
      const owned = new Set<string>()
      for (const r of results) {
        for (const row of r.results) {
          for (const t of byDigest.get(row.digest) ?? []) owned.add(t)
        }
      }
      return owned
    },

    anyTainted,
  }
}
