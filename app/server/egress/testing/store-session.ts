// A session's store as a container drives it, for the store route's tests: the runner's real adapter
// (runner/src/store/adapter.ts) over the Worker's real store route and R2 bucket, with every R2 call and every proxy
// request counted. Test code only.
import type { ResumeExpect } from '../../../shared/protocol/index.ts'
import type { KeyedBucket } from '../../db/r2-keys.ts'
import type { RunGrant } from '../../do/brand-agent/tokens.ts'
import { storeRoute, type ReadAhead } from '../store.ts'
import { harness } from './harness.ts'

export type Key = { projectKey: string; sessionId: string; subpath?: string }
export type Entry = { type: string; uuid?: string; [k: string]: unknown }
export type MainState = { mainEntries: number; lastUuid: string | null; lastUuidIndex: number | null }
export type CheckpointResult = { ok: true; entries: number; repaired: number; main: MainState | null } | { ok: false; error: string; repaired: number }
export type Fetch = (url: string, init: { method: string; headers?: Record<string, string>; body?: unknown }) => Promise<Response>
export type Adapter = {
  store: { append(key: Key, entries: Entry[]): Promise<void>; load(key: Key): Promise<Entry[] | null>; listSubkeys(key: Key): Promise<string[]> }
  checkpoint(): Promise<CheckpointResult>
  resumeCheck(): { state: string; error?: string }
}
type AdapterModule = {
  createStoreAdapter(deps: { fetch: Fetch; proxyUrl: string; now?: () => number; expect?: ResumeExpect | null; delta?: boolean }): Adapter
  partId(nowMs: number, n: number): string
}

// The adapter's module, loaded by a path the type checker doesn't follow: it imports the Agent SDK's types, which only
// the runner's own install has (the unit job installs app's packages). `AdapterModule` above is the part used here.
const ADAPTER = '../../../runner/src/store/adapter.ts'
export const adapterModule = (): Promise<AdapterModule> => import(/* @vite-ignore */ ADAPTER) as Promise<AdapterModule>

export const PROXY_URL = 'http://127.0.0.1:8081'

/** R2 calls since the last `reset`: counts, bytes, and the longest chain of calls that each waited for the one before. */
export type R2Counts = { list: number; get: number; put: number; getBytes: number; putBytes: number; chain: number }
/** Proxy requests (the session's calls to the store route) since the last `reset`, and their bytes both ways. */
export type ProxyCounts = { requests: number; sentBytes: number; receivedBytes: number }

/**
 * `inner` with every call counted. `chain`: a call's depth is one more than the deepest call that had finished when it
 * started, so calls in flight together share a depth and a load that reads its parts one after another has a chain as
 * long as its parts.
 */
export function countingBucket(inner: KeyedBucket): { bucket: KeyedBucket; counts: R2Counts; reset(): void } {
  const counts: R2Counts = { list: 0, get: 0, put: 0, getBytes: 0, putBytes: 0, chain: 0 }
  let finished = 0
  const timed = async <T>(run: () => Promise<T>): Promise<T> => {
    const depth = finished + 1
    const out = await run()
    finished = Math.max(finished, depth)
    counts.chain = Math.max(counts.chain, depth)
    return out
  }
  const bucket = {
    list: (o?: R2ListOptions) => {
      counts.list++
      return timed(() => inner.list(o))
    },
    get: (k: string) => {
      counts.get++
      return timed(async () => {
        const o = await inner.get(k)
        if (o) counts.getBytes += o.size
        return o
      })
    },
    put: (k: string, v: string, o?: R2PutOptions) => {
      counts.put++
      counts.putBytes += new TextEncoder().encode(v).length
      return timed(() => inner.put(k, v, o))
    },
    head: (k: string) => inner.head(k),
    delete: (k: string | string[]) => inner.delete(k),
  } as unknown as KeyedBucket
  return {
    bucket,
    counts,
    reset() {
      Object.assign(counts, { list: 0, get: 0, put: 0, getBytes: 0, putBytes: 0, chain: 0 })
      finished = 0
    },
  }
}

/**
 * The proxy's `/store/*` as a `fetch` for the adapter: each request goes to the Worker's store route under `grant`, as
 * the egress hands it on once the run's token is checked, reading ahead as `ahead` says.
 */
export async function storeFetch(bucket: KeyedBucket, grant: RunGrant, ahead?: ReadAhead): Promise<{ fetch: Fetch; counts: ProxyCounts; reset(): void }> {
  const h = await harness({ bucket }, grant)
  const counts: ProxyCounts = { requests: 0, sentBytes: 0, receivedBytes: 0 }
  const fetch: Fetch = async (url, init) => {
    const path = new URL(url).pathname
    const body = String(init.body)
    counts.requests++
    counts.sentBytes += new TextEncoder().encode(body).length
    const res = await storeRoute(new Request(`http://egress.internal${path}`, { method: init.method, headers: init.headers, body }), path, grant, h.deps, ahead)
    const bytes = new Uint8Array(await res.arrayBuffer())
    counts.receivedBytes += bytes.length
    return new Response(bytes, { status: res.status, headers: res.headers })
  }
  return { fetch, counts, reset: () => Object.assign(counts, { requests: 0, sentBytes: 0, receivedBytes: 0 }) }
}

/** As the SDK mirrors a batch: three attempts on rejection, then it drops the batch. */
export async function sdkAppend(a: Adapter, key: Key, entries: Entry[]): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await a.store.append(key, entries)
      return true
    } catch {
      // The SDK retries.
    }
  }
  return false
}

/** The state of a whole transcript, as the full check computes it. */
export function stateOf(entries: Entry[]): MainState {
  for (let i = entries.length - 1; i >= 0; i--) {
    const uuid = entries[i]!.uuid
    if (typeof uuid === 'string' && uuid !== '') return { mainEntries: entries.length, lastUuid: uuid, lastUuidIndex: i }
  }
  return { mainEntries: entries.length, lastUuid: null, lastUuidIndex: null }
}

/** A checkpoint's main state as the next turn's `expect` (null when there's nothing to resume). */
export const expectOf = (m: MainState | null): ResumeExpect | null => (m === null || m.mainEntries === 0 ? null : m)
