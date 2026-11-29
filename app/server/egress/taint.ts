// Fetch leak check (M1-G, N8) and connected-tool argument leak guard store (M4-L, N49):
// one defence-in-depth layer against data exfiltration through WebFetch URLs and untrusted tool arguments.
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
//    per-connection row cap (`CONNECTION_TOKENS_MAX_ROWS`, 10,000), evicting oldest rows strictly within that
//    connection. So a list-then-get on one untrusted connection still passes `argGuard` (`egress/arg-guard.ts`), while
//    any token from another tool is refused toward an untrusted connection.
//  - What counts as private (decision L2, 2026-11-26): customer and order data is captured (names, emails, phones,
//    addresses, order numbers and ids, customer ids). Product catalogue data is not, decided by source and path: only
//    the fixed-shape Shopify tools (the hub tool name read from the request, never a connected `mcp:<slug>` tool) and
//    only their catalogue paths (`CATALOG_SHAPES` in `app/shared/taint/tokens.ts`): the product tools' titles, skus and
//    product/variant ids, and the order tools' line-item skus (and `order_get`'s line titles). There a title or sku
//    gives up emails only, and an id path is skipped when the whole leaf is one bare product or variant id (no query).
//    So a storefront page, `?variant=<id>` or a sku stays fetchable after the agent read the product or an order that
//    sold it, while the order's own fields stay tainted. Every other tool (`shopify_script_run`, Slack, anything new,
//    and every connected `mcp:<slug>` tool), `/mcp/` and `/files/` are read in full.
//  - Check: before DNS and on every redirect hop in `WebEgress`, percent-decode URL parts (1 and 2 rounds), unwrap
//    URL-embedded JSON, tokenize host labels, the joined host, path segments, query names/values (also with `+` as a
//    space) and the fragment as they are, and base64url-/hex-decode runs (base64 at offsets 0-3 and with 0-3 trailing
//    characters dropped, hex at offsets 0-1 likewise) before lower-casing; decoded text is percent-decoded again. Before
//    forwarding arguments toward an untrusted connection (`argGuard` -> `ownTokens` + `anyTainted`), recursively scan
//    argument strings, keys, arrays, numbers, embedded URLs, percent-encoded strings/JSON, base64/base64url/hex runs,
//    and nested JSON using the same tokenizer. A URL/argument token also yields its sub-runs split on `-` and `_` (and
//    an email its local-part suffixes and domain prefixes), so a token with adjacent characters still matches. Any
//    non-expired digest present in `egress_taint` (within 7 days) not owned by the target connection refuses (`leak`).
//  - Brand-wide: the web intercept knows only the container (`EgressProps`), never the turn, so the store is brand-wide.
//  - Retention and cap: rows expire after 7 days and `egress_taint` is capped at 50,000 rows (oldest evicted in bounded
//    deletes; an exact count runs only when the cheap rowid span says the table may be over). Under heavy re-sighting
//    churn the span stays loose and that count (over at most 50,000 rows) can run on every capture: accepted.
//  - Junk can't evict a recent token unseen (#427, M3-F): eviction goes by age (expired rows first, then the least
//    recently seen); one result adds at most 5,000 rows (more fails the read); and while the table is full and its
//    oldest row was seen under a day ago (`TAINT_FULL_GUARD_MS`), every check carrying a candidate token not owned by the
//    connection is refused (`leak`). So a flood of junk reads closes egress rather than opening it: a row evicted while
//    it was under a day old leaves the table full of rows newer than it, which keeps egress closed until that row would
//    be a day old. A token is protected for its full 7 days unless junk fills the table, and then for at least a day.
//  - Fail closed: a capture failure fails the tool/file response; a check failure refuses the fetch/call, and so does a
//    URL or argument set with more than `MAX_URL_CANDIDATES` / `MAX_ARG_CANDIDATES` candidate tokens.
//
// Known gaps (N8 and the review of PR #427):
//  - paraphrased data (rewritten or summarised facts without the original token);
//  - short numbers (fewer than 8 digits, except `#` order names with 3+ digits), phone numbers written with separators,
//    names and street addresses (plain words);
//  - data older than 7 days (expired from `egress_taint`), and a replayed transcript older than 7 days;
//  - a result with more than 5,000 tokens isn't stored at all: the read fails instead (fail closed; a run's file
//    restore leaves such a file out of the work folder rather than failing the run);
//  - JSON embedded in non-JSON text is read as raw text, so its escapes can still glue a character onto a token
//    (`\nalice@...` as `nalice@...`): a tool answer like `Result: {...}`, and a file of JSON or NDJSON the agent or a
//    person saved as `text/plain` or `text/csv`, which `/files/` serves today;
//  - the 50,000-row cap: after many large reads (junk ones included) the oldest real digests can be evicted before
//    their 7 days, but never before a day (see "Junk can't evict" above); a brand that reads 50,000 distinct tokens
//    in a day has fetch refused for URLs with candidate tokens until its oldest row is a day old;
//  - binary files (office documents, PDFs, images) are not read, so nothing in them is captured;
//  - a token split across URL parts (half in the path, half in the query), or across a `/` of a standard-base64 run;
//  - adjacent letters or digits with no separator (`xalice@example.com`, `55500000010019`), and a token buried among
//    more than 24 `-`/`_`-joined parts; encodings other than percent, base64/base64url and hex, or nested encodings
//    beyond base64/hex then percent;
//  - a base64 or hex run with 4 or more characters glued on before or after it at an unaligned offset.
//
// Additional known gaps for connected-tool arguments (M4-L, N49):
//  - a value the model re-types by hand in a paraphrased or reformatted form;
//  - JSON embedded inside prose within a tool argument string (`Result: {"e":"\n<email>"}`);
//  - prose ahead of percent-encoded JSON within one argument string;
//  - JSON nested more than 4 levels deep (`MAX_NESTED_JSON = 4`);
//  - a URL inside a URL's query (3 rounds of encoding) and 3+ rounds of percent-encoding in general;
//  - `;` used as a query parameter separator, and non-HTTP schemes such as `ws://` or `ftp://` URLs;
//  - mixed-case base64 split across host labels (URL hostnames are lower-cased);
//  - `connection_tokens` is keyed by `accountId` without `generation`, so own tokens survive a connection rebinding
//    for up to 7 days;
//  - low-entropy enumeration: an untrusted server returning `#1000`–`#9999` makes every 4-digit order name "own" for
//    that connection;
//  - a narrow `toolConnectionStore.trusted` audit race if route 171 removes the connection between `this.get(accountId)`
//    and `runBatch`;
//  - 7+ nested or trailing closing wrappers (such as `)))))))`) around an embedded raw-JSON URL (past
//    `MAX_TRAILING_PEEL = 6`);
//  - two adjacent Markdown links with no whitespace between them (`[a](url1)[b](url2)`);
//  - benign arguments or URLs that exceed the ceilings fail closed (`leak` / `overflow`): URLs over about 100 KB
//    (measured: ~97 KB base64 query, ~126 KB plain query, ~177 KB path) trip `MAX_SCAN_BYTES` (1 MiB) and refuse in
//    `checkUrl` (logged separately as `egress_taint_url_overflow` with `code: 'overflow'`, no URL text); ~450+ UUIDs
//    in one string or base64 attachments over ~120 KB trip `MAX_ARG_CANDIDATES` (4,096), arguments scanning more than
//    `MAX_SCAN_BYTES` (1 MiB) trip the scanned-bytes budget, and benign Markdown/HTML arguments with embedded URLs
//    overflow at about half `main`'s size because each embedded URL is tried across the delimited and peeled passes.
import { AuditKeyMissingError } from '../db/audit.ts'
import { extractUrlTokens, MAX_ARG_CANDIDATES, resultTokens, TaintOverflowError, type TaintSource } from '../../shared/taint/index.ts'

export {
  decodePercentTwoRounds, extractArgCandidates, extractTokens, extractUrlTokens, isTextLikeContentType,
  MAX_ARG_CANDIDATES, MAX_SCAN_BYTES, resultTokens, TAINT_MAX_TOKENS_PER_RESULT, TaintOverflowError,
  type CaptureTaint, type TaintSource,
} from '../../shared/taint/index.ts'

export const TAINT_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const TAINT_MAX_ROWS = 50_000
/** Maximum digest rows kept per runtime connection in `connection_tokens` (N49). */
export const CONNECTION_TOKENS_MAX_ROWS = 10_000
/** Bounded eviction size per capture write so one request never scans or deletes the whole table. */
export const TAINT_EVICT_BATCH = 500
/**
 * While `egress_taint` is full, fetch and untrusted argument checks stay closed (for inputs with candidate tokens not
 * owned by the connection) until its oldest row was seen this long ago: what eviction took from a full table was never
 * newer than that row.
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
  log?: (entry: Record<string, unknown>) => void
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
  const log = opts.log ?? (entry => console.log(entry))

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

  /**
   * The row cap without a full count on every capture. `INSERT OR REPLACE` gives a re-sighted digest a new rowid, so
   * the rowid span (two b-tree edge reads) bounds the row count from above; only when it passes the cap does the
   * eviction run, as one statement that counts the table inside itself and deletes the oldest rows, by age (expired ones
   * are the oldest), down to exactly `maxRows`. Counting inside the delete keeps overlapping captures from each deleting
   * the same excess: the table never drops under the cap, so the full-table guard can't be switched off by two reads at
   * once (M3-F review). Each delete is bounded by what its capture inserted (at most 5,000) or `evictBatch`.
   */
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
    const unique = [...new Set(tokens.map(t => t.toLowerCase()))]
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
      let tokens: string[]
      try {
        tokens = extractUrlTokens(url)
      } catch (err) {
        if (err instanceof TaintOverflowError) {
          log({ event: 'egress_taint_url_overflow', code: 'overflow' })
          return Promise.resolve(true)
        }
        throw err
      }
      if (tokens.length > MAX_URL_CANDIDATES) {
        log({ event: 'egress_taint_url_overflow', code: 'overflow' })
        return Promise.resolve(true)
      }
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
