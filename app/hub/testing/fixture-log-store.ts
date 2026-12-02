// M4's fixtures' request log (test/upstreams/mcp/wire.ts WireLog), kept in the singleton `__test-fakes__` SignIn
// Durable Object's SQLite KV (the twin of ./write-store.ts and ./mcp-store.ts for the fixtures' log).
//
// Every upstream request of the hub's test build is served in that one DO (signin.ts `upstreamFor`), but the fixtures
// live in its isolate's module memory. When Cloudflare replaces that isolate during a case, a fresh module builds a
// fresh log that counts from 1 again: the sandbox's any-tool spec read it as a restarted log and failed loud, rightly,
// since the case's evidence was gone (sandbox run 46932368521, AT20). Bound here, the log reads its entries and its last
// number back from the DO's storage on its first use in an isolate and writes every change there, so its numbers carry
// on across the restart and a reader's "restarted" check fires only when the log was really lost (its storage, or a
// deploy of other code, below).
//
// Layout: one key per entry, zero-padded by its number (the KV's key order is the log's order), and one meta key with
// this code's version and the last number given out at the last clear (a cleared log's numbers don't go back). An entry
// is written when it's added (before it reaches the fixture) and again with the fixture's answer; past the log's cap
// the entry that fell out of it is deleted.
//
// Writes are unconfirmed (async `put`/`delete` with `allowUnconfirmed`), as ./write-store.ts's are: every fixture
// request writes, and a confirmed write would hold each answer until it's durable. An unconfirmed write is still flushed,
// in order, before the isolate goes; a failed one resets the object (and is logged here). A write lost that way shows as
// a gap in the numbers, which a reader with a mark treats as lost evidence. The sync and async KV APIs share one table,
// so the sync reads see these writes.
//
// #687: an eval or candidate hub's DO storage can outlive a deploy. A meta key from other code (another version, or not
// a meta at all) is dropped with every entry, and the log starts from this isolate's, as after a first deploy.
//
// Rules: as ./index.ts. Reached only from ./index.ts, so the deployable bundle drops it.
import type { WireEntry, WireLog } from '../../test/upstreams/mcp/wire'
import type { FakeStorage } from './write-store'

/** Bumped when the kept shape changes (WireEntry, or this layout): a kept log of another version is dropped. */
export const FIXTURE_LOG_VERSION = 1
export const FIXTURE_LOG_META_KEY = 'test-fakes:fixtures-log:meta'
const ENTRY_PREFIX = 'test-fakes:fixtures-log:entry:'
/** Zero-padded, so the KV's key order is the log's order. */
export const fixtureLogKey = (seq: number): string => `${ENTRY_PREFIX}${String(seq).padStart(12, '0')}`

type Meta = { v: number; seq: number }
const isMeta = (v: unknown): v is Meta =>
  typeof v === 'object' && v !== null && (v as Meta).v === FIXTURE_LOG_VERSION && Number.isSafeInteger((v as Meta).seq) && (v as Meta).seq >= 0

/** The async KV API takes at most 128 keys per call. */
const KEYS_PER_CALL = 128
const loud = (what: string) => (e: unknown) => {
  console.error(`fixture log store: ${what} failed (${e instanceof Error ? e.name : 'error'}); the DO resets`)
}

/**
 * Binds `log` to `storage`: puts back the log kept there when this code wrote it (none kept, or kept by other code:
 * drops what's kept and writes this log over it), then keeps every later change. Answers whether a kept log was put back.
 */
export function bindFixtureLogStore(log: WireLog, storage: FakeStorage): boolean {
  const { kv } = storage
  const entryKeys = () => [...kv.list({ prefix: ENTRY_PREFIX })].map(([k]) => k)
  const del = (keys: string[]) => {
    for (let i = 0; i < keys.length; i += KEYS_PER_CALL) {
      void storage.delete(keys.slice(i, i + KEYS_PER_CALL), { allowUnconfirmed: true }).catch(loud('a delete'))
    }
  }
  const put = (entries: [string, unknown][]) => {
    for (let i = 0; i < entries.length; i += KEYS_PER_CALL) {
      void storage.put(Object.fromEntries(entries.slice(i, i + KEYS_PER_CALL)), { allowUnconfirmed: true }).catch(loud('a put'))
    }
  }
  const meta = kv.get<unknown>(FIXTURE_LOG_META_KEY)
  const restored = isMeta(meta)
  if (restored) {
    log.restore([...kv.list<WireEntry>({ prefix: ENTRY_PREFIX })].map(([, e]) => e), meta.seq)
  } else {
    // Deletes first, then puts: the KV applies unawaited writes in the order they're made.
    del(entryKeys())
    put([[FIXTURE_LOG_META_KEY, { v: FIXTURE_LOG_VERSION, seq: log.seq } satisfies Meta], ...log.entries.map((e): [string, unknown] => [fixtureLogKey(e.seq), e])])
  }
  log.onChange = change => {
    if ('cleared' in change) {
      del(entryKeys())
      put([[FIXTURE_LOG_META_KEY, { v: FIXTURE_LOG_VERSION, seq: log.seq } satisfies Meta]])
      return
    }
    const { entry } = change
    // A request still open when its entry fell out of the log (past the cap) isn't written back.
    if (entry.seq <= log.seq - log.cap) return
    // Past the cap the log let its oldest entry go (numbers are contiguous, so it's this one's number less the cap).
    if (entry.seq > log.cap) del([fixtureLogKey(entry.seq - log.cap)])
    put([[fixtureLogKey(entry.seq), entry]])
  }
  return restored
}
