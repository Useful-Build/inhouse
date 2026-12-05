// Property tests for the leak check's per-file filters (Stage 2 S-18) on the real taint store and real D1. A text file
// read through `/files/` with more tokens than one read keeps in `egress_taint` goes whole into a per-file filter.
// Ways it can fail, written down before the implementation:
//  1. a token of such a file (an email, an 8+ digit run, a `#` order name, a 12+ mixed id; anywhere in the file, as CSV
//     or JSON), placed in a URL raw, percent-encoded, base64url or hex, in the host, path, query or fragment, or in an
//     untrusted tool's arguments, is not refused while its file was read under 7 days ago;
//  2. the filter answers wrong for a token: one the file never held is refused (a false positive turns a fetch that
//     passed today into a refusal for no reason) or one it held passes (a false negative is a leak). It must be exact;
//  3. junk files evict a real file: any mix of junk captures of any size at any pace (refused or kept) lets a token of a
//     real file pass while that file was read under 7 days ago, or the live filters hold more than their cap;
//  4. a file past the per-file cap, or one that would take the filters past their cap, is half stored (some tokens kept,
//     others not) or served: it must be refused whole, nothing written for it;
//  5. two captures at once take the filters past their cap, or leave a file half stored;
//  6. a filtered file writes its tokens to `egress_taint` too (one big file would churn the brand-wide table and its
//     full guard), or a file at or under the per-read cap stops going to `egress_taint`.
import { fc } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { argGuard } from './arg-guard.ts'
import { digestToken, TAINT_TTL_MS, TaintOverflowError, taintStore, type TaintStore, type TaintStoreOptions } from './taint.ts'
import { runs } from '../../shared/testing/prop-runs.ts'

const db = env.DB
const HASH_KEY = 'taint-files-property-test-hash-key-0123'
const NOW = 1_800_000_000_000
const RUNS = runs('grid')
const HOUR = 60 * 60 * 1000
/** Small caps, so a run stays fast: past 3 tokens a file is filtered, 60 per file, 150 in all. */
const SMALL: TaintStoreOptions = { perReadTokens: 3, fileMaxTokens: 60, filterMaxTokens: 150 }
const CSV = { route: 'files', contentType: 'text/csv' } as const
const JSON_FILE = { route: 'files', contentType: 'application/json' } as const

type TokenType = 'email' | 'digits' | 'order' | 'mixed'
const TYPES: readonly TokenType[] = ['email', 'digits', 'order', 'mixed']

/** The i-th token of a type in a family (`fam`): distinct across i, families and types, every one a real token shape. */
function tokenOf(type: TokenType, fam: string, i: number): string {
  const n = String(i).padStart(5, '0')
  switch (type) {
    case 'email':
      return `buyer${n}.${fam}@shop-example.net`
    case 'digits':
      return `9${famNum(fam)}${n}`
    case 'order':
      return `#${famNum(fam)}${i}`
    case 'mixed':
      return `cus${fam}x${n}q`.padEnd(13, 'z')
  }
}
/** A family's own 3 digits (first use, first number), so digit-only tokens never repeat across families. */
const famIds = new Map<string, number>()
function famNum(fam: string): string {
  if (!famIds.has(fam)) famIds.set(fam, 100 + famIds.size)
  return String(famIds.get(fam))
}

/** A file of `count` rows, each with one token of each type in turn (so `count` tokens), as CSV or as JSON. */
function fileOf(fam: string, count: number, json: boolean): { body: string; tokens: string[] } {
  const tokens = Array.from({ length: count }, (_, i) => tokenOf(TYPES[i % 4]!, fam, i))
  if (json) return { body: JSON.stringify({ rows: tokens.map((t, i) => ({ n: i, v: t })) }), tokens }
  return { body: ['row,value', ...tokens.map((t, i) => `${i},${t}`)].join('\n'), tokens }
}

const toBase64Url = (s: string): string => {
  let bin = ''
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
const toHex = (s: string): string => [...new TextEncoder().encode(s)].map(b => b.toString(16).padStart(2, '0')).join('')
const percentEncodeAll = (s: string): string => [...new TextEncoder().encode(s)].map(b => `%${b.toString(16).padStart(2, '0').toUpperCase()}`).join('')

type Way = 'query' | 'pct2' | 'path-b64url' | 'host-hex' | 'fragment' | 'args'
const WAYS: readonly Way[] = ['query', 'pct2', 'path-b64url', 'host-hex', 'fragment', 'args']

/** Whether the token goes out the given way: a URL through `checkUrl`, arguments through the untrusted-tool guard. */
async function refused(store: TaintStore, token: string, way: Way): Promise<boolean> {
  switch (way) {
    case 'query':
      return store.checkUrl(new URL(`https://any-site.example.net/collect?e=${encodeURIComponent(token)}`))
    case 'pct2':
      return store.checkUrl(new URL(`https://any-site.example.net/collect?e=${percentEncodeAll(percentEncodeAll(token))}`))
    case 'path-b64url':
      return store.checkUrl(new URL(`https://any-site.example.net/p/${toBase64Url(token)}/x`))
    case 'host-hex': {
      // In a host label when it fits one (63 characters), else in the path: a token cut in two is a known gap (taint.ts).
      const h = toHex(token)
      return store.checkUrl(new URL(h.length <= 63 ? `https://${h}.any-site.example.net/` : `https://any-site.example.net/h/${h}`))
    }
    case 'fragment':
      return store.checkUrl(new URL(`https://any-site.example.net/docs#${encodeURIComponent(token)}`))
    case 'args': {
      const v = await argGuard({ accountId: 'mcp:target', trust: 'untrusted', args: { note: `see ${token}` } }, store)
      return !v.ok
    }
  }
}

const filterRows = async () => (await db.prepare('SELECT COUNT(*) AS n FROM egress_taint_files').first<number>('n')) ?? 0
const liveDigests = async (at: number) =>
  (await db.prepare('SELECT COALESCE(SUM(n_digests), 0) AS n FROM egress_taint_files WHERE seen_at_ms >= ?').bind(at - TAINT_TTL_MS).first<number>('n')) ?? 0
const tableRows = async () => (await db.prepare('SELECT COUNT(*) AS n FROM egress_taint').first<number>('n')) ?? 0
/** Each stored file's digests as `[file_tokens, sum of n_digests]`: a whole file has them equal. */
const fileShapes = async () =>
  (await db.prepare('SELECT MAX(file_tokens) AS total, SUM(n_digests) AS held FROM egress_taint_files GROUP BY file_key').all<{ total: number; held: number }>()).results

beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM egress_taint_files'), db.prepare('DELETE FROM connection_tokens')])
})

describe('failure 1: every token of a filtered file is refused on the way out', () => {
  it('any token, any place in the file, CSV or JSON, any way out, while the file was read under 7 days ago', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 4, max: 60 }),
        fc.boolean(),
        fc.nat(),
        fc.constantFrom(...WAYS),
        fc.integer({ min: 0, max: TAINT_TTL_MS - 1 }),
        async (count, json, pick, way, age) => {
          await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM egress_taint_files')])
          let now = NOW
          const store = taintStore(db, HASH_KEY, () => now, SMALL)
          const file = fileOf('real', count, json)
          expect(await store.capture(file.body, json ? JSON_FILE : CSV)).toBe(count)
          now += age
          const token = file.tokens[pick % count]!
          expect(await refused(store, token, way), `${token} ${way} at +${age}ms`).toBe(true)
        },
      ),
      { numRuns: Math.max(RUNS * 50, 100) },
    )
  })

  it('a re-read starts the 7 days again; 7 days after the last read the file no longer counts', async () => {
    let now = NOW
    const store = taintStore(db, HASH_KEY, () => now, SMALL)
    const file = fileOf('reread', 20, false)
    await store.capture(file.body, CSV)
    now += 6 * 24 * HOUR
    await store.capture(file.body, CSV)
    now += 6 * 24 * HOUR
    for (const t of file.tokens) expect(await refused(store, t, 'query'), t).toBe(true)
    now += 24 * HOUR + 1
    for (const t of file.tokens) expect(await refused(store, t, 'query'), t).toBe(false)
    // The re-read refreshed the same rows: one file, never two copies of it.
    expect((await fileShapes()).length).toBe(1)
  })
})

describe('failure 2: the filter is exact', () => {
  const UNIVERSE = Array.from({ length: 40 }, (_, i) => tokenOf(TYPES[i % 4]!, 'uni', i))
  it('a set of candidate tokens is refused exactly when it shares a token with a live file', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.integer({ min: 0, max: 39 }), { minLength: 4, maxLength: 40 }),
        fc.uniqueArray(fc.integer({ min: 0, max: 39 }), { minLength: 1, maxLength: 12 }),
        async (held, asked) => {
          await db.prepare('DELETE FROM egress_taint_files').run()
          const store = taintStore(db, HASH_KEY, () => NOW, SMALL)
          const tokens = held.map(i => UNIVERSE[i]!)
          await store.capture(['v', ...tokens].join('\n'), CSV)
          expect(await tableRows()).toBe(0)
          const expected = asked.some(i => held.includes(i))
          expect(await store.anyTainted(asked.map(i => UNIVERSE[i]!)), `held ${held} asked ${asked}`).toBe(expected)
        },
      ),
      { numRuns: Math.max(RUNS * 50, 100) },
    )
  })
})

describe('failure 2, by hand: only a whole entry matches', () => {
  it('a digest one character off, or one spanning two entries of a row, is not a hit; the exact one is', async () => {
    const store = taintStore(db, HASH_KEY, () => NOW, SMALL)
    const token = 'near.miss@shop-example.net'
    const d = await digestToken(HASH_KEY, token)
    const flip = (c: string) => (c === '0' ? '1' : '0')
    const off = `${d.slice(0, 31)}${flip(d[31]!)}`
    // Two entries whose join holds `d` across the comma: the end of one and the start of the next.
    const left = `${'a'.repeat(16)}${d.slice(0, 16)}`
    const right = `${d.slice(16)}${'b'.repeat(16)}`
    const row = (digests: string[]) =>
      db
        .prepare('INSERT INTO egress_taint_files (file_key, bucket, n_digests, digests, file_tokens, seen_at_ms) VALUES (?, ?, ?, ?, ?, ?)')
        .bind('f'.repeat(64), d.slice(0, 3), digests.length, `,${digests.join(',')},`, digests.length, NOW)
    await row([off, left, right, `${d}0`.slice(1)]).run()
    expect(await store.anyTainted([token])).toBe(false)
    await db.prepare('DELETE FROM egress_taint_files').run()
    await row([off, d]).run()
    expect(await store.anyTainted([token])).toBe(true)
  })

  it('a file held only in part (rows lost) is written whole again on its next read', async () => {
    const store = taintStore(db, HASH_KEY, () => NOW, SMALL)
    const file = fileOf('part', 40, false)
    await store.capture(file.body, CSV)
    await db.prepare('DELETE FROM egress_taint_files WHERE n IN (SELECT n FROM egress_taint_files ORDER BY n LIMIT 5)').run()
    await store.capture(file.body, CSV)
    for (const t of file.tokens) expect(await refused(store, t, 'query'), t).toBe(true)
  })
})

type Step = { kind: 'junk'; size: number; afterMs: number } | { kind: 'real'; afterMs: number } | { kind: 'check'; afterMs: number }
const STEP: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ kind: fc.constant('junk' as const), size: fc.integer({ min: 4, max: 70 }), afterMs: fc.integer({ min: 0, max: 3 * 24 * HOUR }) }),
  fc.record({ kind: fc.constant('real' as const), afterMs: fc.integer({ min: 0, max: 3 * 24 * HOUR }) }),
  fc.record({ kind: fc.constant('check' as const), afterMs: fc.integer({ min: 0, max: 3 * 24 * HOUR }) }),
)

describe('failure 3 and 4: junk never evicts a live file; a file that does not fit is refused whole', () => {
  it('every check under 7 days after the real file was last read is refused, whatever junk came between', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(STEP, { minLength: 1, maxLength: 10 }), async steps => {
        await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM egress_taint_files')])
        let now = NOW
        let junk = 0
        const store = taintStore(db, HASH_KEY, () => now, SMALL)
        const real = fileOf('real', 30, false)
        await store.capture(real.body, CSV)
        let lastRead = now
        for (const step of [...steps, { kind: 'check' as const, afterMs: 0 }]) {
          now += step.afterMs
          if (step.kind === 'junk') {
            const file = fileOf(`j${junk++}`, step.size, junk % 2 === 0)
            const before = await filterRows()
            const kept = await store.capture(file.body, CSV).then(
              () => true,
              (e: unknown) => {
                expect(e).toBeInstanceOf(TaintOverflowError)
                return false
              },
            )
            // Failure 4: refused whole. A refused file wrote nothing (the bounded expiry delete may have removed dead rows).
            if (!kept) expect(await filterRows()).toBeLessThanOrEqual(before)
            for (const s of await fileShapes()) expect(s.held).toBe(s.total)
          } else if (step.kind === 'real') {
            // Once the real file's rows have expired, live junk may have taken the room, so re-reading it can be refused
            // whole (failure 4). Then it stays unread: the last read time only moves when the file was kept.
            const kept = await store.capture(real.body, CSV).then(
              () => true,
              (e: unknown) => {
                expect(e).toBeInstanceOf(TaintOverflowError)
                // Only an expired file can be refused: a live one's re-read refreshes its rows, never needs new room.
                expect(now - lastRead, `steps=${JSON.stringify(steps)}: a live file's re-read was refused`).toBeGreaterThanOrEqual(TAINT_TTL_MS)
                return false
              },
            )
            if (kept) lastRead = now
            for (const s of await fileShapes()) expect(s.held).toBe(s.total)
          } else if (now - lastRead < TAINT_TTL_MS) {
            for (const t of real.tokens.filter((_, i) => i % 7 === 0)) {
              expect(await refused(store, t, 'query'), `steps=${JSON.stringify(steps)} ${t} at +${now - lastRead}ms`).toBe(true)
            }
          }
          expect(await liveDigests(now)).toBeLessThanOrEqual(SMALL.filterMaxTokens!)
        }
      }),
      { numRuns: Math.max(RUNS * 25, 60) },
    )
  })

  it('a file past the per-file cap is refused with nothing stored anywhere', async () => {
    const store = taintStore(db, HASH_KEY, () => NOW, SMALL)
    const file = fileOf('big', 61, false)
    await expect(store.capture(file.body, CSV)).rejects.toBeInstanceOf(TaintOverflowError)
    expect(await filterRows()).toBe(0)
    expect(await tableRows()).toBe(0)
    for (const t of file.tokens) expect(await refused(store, t, 'query')).toBe(false)
  })
})

describe('failure 5: captures at once', () => {
  it('several files captured together never pass the cap, and each is whole or absent', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.integer({ min: 4, max: 60 }), { minLength: 2, maxLength: 6 }), async sizes => {
        await db.prepare('DELETE FROM egress_taint_files').run()
        const store = taintStore(db, HASH_KEY, () => NOW, SMALL)
        const files = sizes.map((n, i) => fileOf(`c${i}`, n, false))
        const kept = await Promise.all(files.map(f => store.capture(f.body, CSV).then(() => true, (e: unknown) => {
          expect(e).toBeInstanceOf(TaintOverflowError)
          return false
        })))
        expect(await liveDigests(NOW)).toBeLessThanOrEqual(SMALL.filterMaxTokens!)
        for (const s of await fileShapes()) expect(s.held).toBe(s.total)
        for (const [i, f] of files.entries()) {
          for (const t of f.tokens.slice(0, 3)) expect(await refused(store, t, 'query'), `file ${i} kept=${kept[i]}`).toBe(kept[i])
        }
      }),
      { numRuns: Math.max(RUNS * 25, 60) },
    )
  })
})

describe('failure 6: which store a file goes to', () => {
  it('a file at or under the per-read cap goes to egress_taint only; one past it goes to the filter only', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 60 }), async count => {
        await db.batch([db.prepare('DELETE FROM egress_taint'), db.prepare('DELETE FROM egress_taint_files')])
        const store = taintStore(db, HASH_KEY, () => NOW, SMALL)
        await store.capture(fileOf('w', count, false).body, CSV)
        const filtered = count > SMALL.perReadTokens!
        expect(await tableRows()).toBe(filtered ? 0 : count)
        expect(await liveDigests(NOW)).toBe(filtered ? count : 0)
      }),
      { numRuns: Math.max(RUNS * 25, 60) },
    )
  })
})
