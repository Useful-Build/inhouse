// The fake Shopify write store's state, kept in the singleton `__test-fakes__` SignIn Durable Object's SQLite KV.
//
// Every upstream request of the hub's test build is served in that one DO (signin.ts `upstreamFor`), but the fake lives
// in its isolate's module memory. When that isolate restarts, a fresh module builds a fresh fake that has issued no
// token, so the hub's saved token gets a 401 (a definite failure: the outbox ends the send `failed`) and the write log a
// spec counts goes back to zero. Bound here, the fake reads its state back from the DO's storage on its first use in an
// isolate and writes it there after every request, `set` and `reset`.
//
// Layout: one key for what requests change but the logs (the tokens, stores, faults and idempotency keys: small), and
// one key per log entry (the logs grow with every request, so a request writes only its own entries, not the whole log
// again). The code-owned values (API version, credentials, scope, products) are never kept: they come from the code.
//
// An eval or candidate hub's DO storage can outlive a deploy. The kept core carries the version of the code that
// wrote it (server.ts writeStateVersion); one from other code (an older shape, another fixture or API version, or a
// foreign value) is dropped with its logs, and the fake starts clean, as after a first deploy.
//
// Writes are unconfirmed (async `put`/`delete` with `allowUnconfirmed`): a DO holds its answers until a confirmed write
// is durable, and every fake request writes, so confirmed writes held each card-facts read and made the 500-call loop a
// quarter slower on the sandbox, past its turn's time. An unconfirmed write is still flushed, in order, before the
// isolate goes, but Cloudflare does not promise a failed one resets the object, and a rejected write leaves the fake's
// memory ahead of storage. The first rejected write is latched and the fake answers every later request with a 500
// naming it, until a new isolate builds a fresh fake. The one confirmed write is the core when a token is issued: a
// token the hub saved must survive a crash before the next write. The sync and async KV APIs share one table (`__cf_kv`),
// so the sync reads see these writes.
//
// Rules: as ./index.ts. Reached only from ./index.ts and ./fakes.ts, so the deployable bundle drops it.
import { WRITE_LOG_NAMES, type FakeShopifyWriteUpstream, type WriteLogName } from '../../test/upstreams/shopify/write/server'

/** The singleton DO's storage as the fakes use it: sync KV reads (and the hook's var overrides), async writes (the default confirmed, or unconfirmed). */
export interface FakeStorage {
  kv: Pick<SyncKvStorage, 'get' | 'put' | 'delete' | 'list'>
  put(entries: Record<string, unknown>, options?: { allowUnconfirmed: true }): Promise<void>
  delete(keys: string[], options?: { allowUnconfirmed: true }): Promise<number>
}

/** The async KV API takes at most 128 keys per call. */
export const KEYS_PER_CALL = 128

/** Unconfirmed writes in the KV's key batches; a failed one is said aloud under `label` and handed to `onFail`. */
export function unconfirmedWrites(storage: FakeStorage, label: string, onFail?: (what: string, e: unknown) => void) {
  const loud = (what: string) => (e: unknown) => {
    console.error(`${label}: ${what} failed (${e instanceof Error ? e.name : 'error'})`)
    onFail?.(what, e)
  }
  return {
    del(keys: string[]): void {
      for (let i = 0; i < keys.length; i += KEYS_PER_CALL) {
        void storage.delete(keys.slice(i, i + KEYS_PER_CALL), { allowUnconfirmed: true }).catch(loud('a delete'))
      }
    },
    put(entries: [string, unknown][]): void {
      for (let i = 0; i < entries.length; i += KEYS_PER_CALL) {
        void storage.put(Object.fromEntries(entries.slice(i, i + KEYS_PER_CALL)), { allowUnconfirmed: true }).catch(loud('a put'))
      }
    },
  }
}

export const WRITE_STORE_CORE_KEY = 'test-fakes:shopify-write:core'
const logPrefix = (name: WriteLogName) => `test-fakes:shopify-write:log:${name}:`
/** Zero-padded, so the KV's key order is the log's order. */
const logKey = (name: WriteLogName, i: number) => `${logPrefix(name)}${String(i).padStart(10, '0')}`

export type WriteStore = { save: () => void; restored: boolean }

/**
 * Binds `fake` to `kv`: puts back the state kept there when the code that wrote it is this code (none kept, or kept by
 * other code: keeps the fake's own and writes it over), then keeps every later change. Returns `save`, for changes
 * made outside a request (the hook's `set` and `reset`), and whether kept state was put back.
 */
export function bindWriteStore(fake: FakeShopifyWriteUpstream, storage: FakeStorage): WriteStore {
  const { kv } = storage
  const failed = { why: null as string | null }
  const latch = (what: string, e: unknown) => {
    if (failed.why !== null) return
    const why = e instanceof Error ? (e.message ? `${e.name}: ${e.message}` : e.name) : String(e)
    failed.why = `${what} failed (${why})`
    fake.storageFailure = failed.why
  }
  const writes = unconfirmedWrites(storage, 'fake write store', latch)
  const core = kv.get<unknown>(WRITE_STORE_CORE_KEY)
  const logs = () => Object.fromEntries(WRITE_LOG_NAMES.map(n => [n, [...kv.list({ prefix: logPrefix(n) })].map(([, v]) => v)]))
  const restored = core !== undefined && fake.restore(core, logs() as Pick<FakeShopifyWriteUpstream, WriteLogName>)
  // Per log: the array the stored entries came from and how many of them are stored. A different array (a reset
  // replaced it, or nothing was restored) or a shorter one is written again from the start, its old keys deleted.
  const kept = new Map<WriteLogName, { arr: unknown[]; n: number }>(
    WRITE_LOG_NAMES.map(n => [n, { arr: restored ? fake[n] : [], n: restored ? fake[n].length : 0 }]),
  )
  let issued = fake.issuedTokens.length
  const save = () => {
    const gone: string[] = []
    const puts: [string, unknown][] = []
    for (const name of WRITE_LOG_NAMES) {
      const arr: unknown[] = fake[name]
      let k = kept.get(name)!
      if (k.arr !== arr || arr.length < k.n) {
        for (const [key] of kv.list({ prefix: logPrefix(name) })) gone.push(key)
        k = { arr, n: 0 }
      }
      for (let i = k.n; i < arr.length; i++) puts.push([logKey(name, i), arr[i]])
      kept.set(name, { arr, n: arr.length })
    }
    const coreEntry: [string, unknown] = [WRITE_STORE_CORE_KEY, fake.snapshot()]
    const tokenIssued = fake.issuedTokens.length > issued
    issued = fake.issuedTokens.length
    // Deletes first, then puts (a key a reset cleared and a later entry wrote again ends written): the KV applies
    // unawaited writes in the order they're made.
    writes.del(gone)
    if (tokenIssued) {
      // An issued token the hub saved must survive a crash before its next write: only this core put is confirmed.
      // Every other write stays unconfirmed, so a card-facts read or the write loop never waits on durability.
      void storage.put(Object.fromEntries([coreEntry])).catch(e => {
        console.error(`fake write store: the confirmed core put failed (${e instanceof Error ? e.name : 'error'})`)
        latch('a confirmed put', e)
      })
    } else {
      puts.unshift(coreEntry)
    }
    writes.put(puts)
  }
  fake.onChange = save
  save()
  return { save, restored }
}
