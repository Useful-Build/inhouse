// The session store adapter. Runs in the session process and mirrors the SDK's transcript to the Worker's store
// through the loopback proxy's `/store/*` route; the proxy adds the run's token, so the adapter holds none.
//
// Checkpoint and repair: the SDK drops a batch after three failed appends (emitting `mirror_error`), and a resume
// from a store missing a batch fails. So the adapter keeps every batch of the run until the store has confirmed it. At
// the run's end `checkpoint()` waits for appends still in flight, re-sends each batch the store never confirmed under its
// own part id (so it lands in its place, and a copy that did land is overwritten, not doubled), then loads every key the
// run wrote and checks each uuid the run sent is there. Only then does the run emit `checkpoint`. A failed check marks the
// chat damaged, so a re-send or a load that meets what may pass (no answer, a cut one, a 5xx) is made again a few times;
// a plain no or an entry that is missing is final.
//
// The delta check (`delta`: the start's `storeDelta`, from a Worker whose store answers `StoreLoad.delta`): the SDK's
// load of a key also brings the id of its last stored part and a fingerprint of the parts up to it, and the adapter
// keeps what that load held (its uuids, its length and last uuid). At the checkpoint it loads only the parts after that
// one, with the fingerprint of the parts at or before it now, and adds them to what it knew, so the check reads what the
// run wrote, not the whole chat. That is the full check's answer exactly while the parts at or before that one are as
// the load saw them, which the fingerprints show: when they differ (a part there added, removed or rewritten: a late
// append from an earlier attempt of the turn, say) the key gets the full check. So does a key the SDK didn't load, and
// one this run wrote a part to that sorts at or before that one (a part made before that load), without a delta load at
// all.
//
// Part ids and the clock: a part's id is the time, then a counter (`partId`). A container whose clock is behind the last
// writer's would make ids that sort before the parts already stored (out of order), or equal one (same millisecond and
// counter: the write overwrites it). So every load, plain (in `LAST_PART_HEADER`) or delta (in its body), names the key's
// last part and raises a floor, and a new part's time is at least that part's millisecond plus one: a part made after a
// load sorts after every part that load saw. A plain load from a Worker without the header raises no floor.
//
// A kept process (src/session/keep.ts) runs several turns on one query and one adapter: `beginTurn()` starts the next.
// A checkpoint checks only its own turn's batches (plus the main key), and its `entries` are that turn's. With the
// delta check on, each key's base moves forward to the last part the checkpoint saw, so a later turn reads only its own
// parts: at the next `beginTurn()` a delta load after that part gives the fingerprint of the parts up to it, taken as the
// new base only when its count is the old base's plus this process's parts since (any other part there, and the key gets
// the full check). The fingerprint rule above then holds from the new base on.
//
// The SDK's last flush (and its retries) ends before the query's iteration does (sdk.mjs awaits its mirror batcher's
// flush before it ends the stream), and the session checkpoints only after that. An SDK retry that still comes after a
// repair reuses the batch's part (by its uuids), so it overwrites the copy rather than doubling it.
import { setTimeout as sleep } from 'node:timers/promises'
import type { SessionKey, SessionStore, SessionStoreEntry } from '@anthropic-ai/claude-agent-sdk'
import { safeError } from '../safe-error.ts'
import { LAST_PART_HEADER, StoreDeltaResult, StoreLoadResult, StorePart, StoreSubkeys, type ResumeExpect, type StoreFingerprint, type StoreKey } from '../../../shared/protocol/index.ts'

/** A file's bytes may go as a stream (with its `content-length` set and `duplex: 'half'`), so a big file is never held whole. */
export type Fetch = (url: string, init: { method: string; headers?: Record<string, string>; body?: string | Uint8Array | ReadableStream<Uint8Array>; duplex?: 'half'; signal?: AbortSignal }) => Promise<Response>

/** One batch of the run. Once the store confirms it, its entries are dropped: only its uuids are kept, for the check. */
type Batch = { key: SessionKey; entries: SessionStoreEntry[] | null; uuids: string[]; part: string; confirmed: boolean; sdkRejected: boolean }

/**
 * The main transcript as the store holds it after the check: its total length, and the last entry that has a uuid
 * (null when none has one). Subagent transcripts don't count.
 */
export type MainState = { mainEntries: number; lastUuid: string | null; lastUuidIndex: number | null }

/** `entries`: the uuids this run sent, all found in the store. `main`: null when this run wrote no main-transcript batch. */
export type CheckpointResult = { ok: true; entries: number; repaired: number; main: MainState | null } | { ok: false; error: string; repaired: number }

/**
 * A resume's check of the store against the Worker's `expect` (protocol v2), made on the SDK's first load of the main
 * transcript, before the query's first model call: `pending` until that load, then `ok` or `failed`.
 */
export type ResumeCheck = { state: 'pending' } | { state: 'ok' } | { state: 'failed'; error: string }

export type StoreAdapter = {
  store: SessionStore
  /** Repair, then check every uuid this turn sent is in the store. Never throws. */
  checkpoint(): Promise<CheckpointResult>
  /** A kept process's next turn starts: its checkpoint checks only what it sends from here. */
  beginTurn(): void
  /** Where a resume's check stands (`ok` for a run that isn't a resume). */
  resumeCheck(): ResumeCheck
  /**
   * The SDK may have changed the transcript: it attempted an append, or a load or listing succeeded (the SDK goes on to
   * write after those). A load or listing that failed doesn't count.
   */
  touched(): boolean
}

/** Why `entries` (the main transcript, as loaded) doesn't hold what `expect` says it must; null when it does. */
export function resumeMismatch(entries: readonly { uuid?: unknown }[], expect: ResumeExpect): string | null {
  if (entries.length < expect.mainEntries) return `the store holds ${entries.length} main-transcript entries, the Worker expects at least ${expect.mainEntries}`
  if (expect.lastUuid !== null && expect.lastUuidIndex !== null && entries[expect.lastUuidIndex]?.uuid !== expect.lastUuid) {
    return `the main-transcript entry at ${expect.lastUuidIndex} isn't the one the Worker expects`
  }
  return null
}

/** Part ids sort in append order: the time, then a counter within this process (one writer per chat at a time). */
export function partId(nowMs: number, n: number): string {
  return `${String(Math.max(0, Math.floor(nowMs))).padStart(15, '0').slice(-15)}-${String(n % 1_000_000).padStart(6, '0')}`
}

/** A part id's millisecond (`partId`'s first field). */
const partMs = (part: string): number => Number(part.slice(0, 15))

const NO_ENTRIES: MainState = { mainEntries: 0, lastUuid: null, lastUuidIndex: null }

/** The state of a transcript that held `state` and then had `entries` appended. */
function appended(state: MainState, entries: SessionStoreEntry[]): MainState {
  for (let i = entries.length - 1; i >= 0; i--) {
    const uuid = entries[i]!.uuid
    if (typeof uuid === 'string' && uuid !== '') return { mainEntries: state.mainEntries + entries.length, lastUuid: uuid, lastUuidIndex: state.mainEntries + i }
  }
  return { ...state, mainEntries: state.mainEntries + entries.length }
}

const mainState = (entries: SessionStoreEntry[]): MainState => appended(NO_ENTRIES, entries)

const uuidsOf = (entries: SessionStoreEntry[]) => new Set(entries.map((e) => e.uuid).filter((u): u is string => typeof u === 'string'))

type Row = SessionStoreEntry & { parentUuid?: unknown; message?: { content?: unknown } }
const blockOf = (row: Row, type: string, field: string, id: string) =>
  Array.isArray(row.message?.content) && (row.message.content as Record<string, unknown>[]).some((b) => b?.type === type && b[field] === id)

/**
 * `entries` without the call `toolUseId` and everything written after it on its branch (the CLI's record of the deferral,
 * which makes a resume run the call again). The store keeps them: only what the CLI resumes from leaves them out. A call
 * that has a result ran, so nothing is left out.
 */
export function withoutCall(entries: SessionStoreEntry[], toolUseId: string): SessionStoreEntry[] {
  const rows = entries as Row[]
  if (rows.some((e) => blockOf(e, 'tool_result', 'tool_use_id', toolUseId))) return entries
  const dead = new Set<unknown>()
  return rows.filter((e) => {
    const gone = blockOf(e, 'tool_use', 'id', toolUseId) || dead.has(e.parentUuid)
    if (gone && typeof e.uuid === 'string') dead.add(e.uuid)
    return !gone
  })
}

/**
 * A key as a load saw it (the delta check): its uuids and state, the id of its last part (null: none), and the
 * fingerprint of its parts up to that one.
 */
type Base = { uuids: Set<string>; state: MainState; last: string | null; fingerprint: StoreFingerprint; from: number }
/**
 * A key's next base, from a checkpoint (a kept process's next turn): `fingerprint` when the checkpoint's own load gave
 * the fingerprint up to `last`; otherwise `count`, the number of parts up to `last` that `beginTurn`'s load must find.
 */
type NextBase = { key: SessionKey; uuids: Set<string>; state: MainState; last: string; from: number } & ({ fingerprint: StoreFingerprint } | { count: number })

const keyId = (k: SessionKey) => JSON.stringify([k.projectKey, k.sessionId, k.subpath ?? null])
const errorText = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 500)

/** Thrown out of the SDK's load when a resume's check fails, so the query ends before any model call. */
export class ResumeCheckError extends Error {}

/** A store call that may work if made again: no answer came, it was cut short, or it was a 5xx. */
class PassingStoreError extends Error {}

/** The waits before a checkpoint's call is made again: enough to outlast a Durable Object's reset. */
const AGAIN_AFTER_MS = [100, 400, 1200]

/** Makes a checkpoint's call, and again while it fails with what may pass. Only for calls that are safe to repeat. */
async function persist<T>(call: () => Promise<T>): Promise<T> {
  for (const waitMs of AGAIN_AFTER_MS) {
    try {
      return await call()
    } catch (e) {
      if (!(e instanceof PassingStoreError)) throw e
      await sleep(waitMs)
    }
  }
  return call()
}

export function createStoreAdapter(deps: {
  fetch: Fetch
  proxyUrl: string
  now?: () => number
  /** A resume's `expect` (null or absent: not a resume, nothing to check). */
  expect?: ResumeExpect | null
  /** Called once when a resume's check fails (the session aborts its query). */
  onResumeRefused?: (error: string) => void
  /**
   * Called once, when the run is first touched: before an append's POST, or after a load or listing succeeded. The
   * session tells the root (`released.queryRan`).
   */
  onFirstCall?: () => void
  /** Deferred calls whose question was closed unanswered (`toolUseId`s): the SDK's load of the main transcript leaves them out. */
  dropCalls?: readonly string[]
  /** The delta check (the start's `storeDelta`): only from a Worker whose store answers `StoreLoad.delta`. Absent: off. */
  delta?: boolean
  /** The session's log (counts and kinds only, never ids or content). */
  log?: (entry: Record<string, unknown>) => void
  /** Each call to the store, when it ended: its op, its HTTP status (null: no answer came) and how long it took. */
  onCall?: (op: 'append' | 'load' | 'list', status: number | null, ms: number) => void
}): StoreAdapter {
  const base = `${deps.proxyUrl.replace(/\/$/, '')}/store`
  const now = deps.now ?? Date.now
  /** Every batch of the run, in append order. */
  const batches: Batch[] = []
  /** Unconfirmed batches by their content: the SDK retries a batch with the same key and entries; it keeps its part. */
  const unconfirmed = new Map<string, Batch>()
  /** Confirmed batches by their key and uuids: a retry that comes after a repair confirmed it keeps its part too. */
  const confirmedByUuids = new Map<string, Batch>()
  /**
   * Batches without uuids that a repair (or a retry after it) confirmed while the SDK's last append of them was
   * rejected, by their content: the SDK's retry is still to come and keeps the part. Taken out by that retry, so the
   * same content after it (two identical lines with no uuid) is a new batch with its own part.
   */
  const awaitingRetry = new Map<string, Batch>()
  const inFlight = new Set<Promise<unknown>>()
  let counter = 0
  /** No new part's time is below this: the millisecond after the newest part a load named (see the top of this file). */
  let floorMs = 0
  /** The delta check's view of each key, from its first load in this run (or the last checkpoint's), by `keyId`. */
  const bases = new Map<string, Base>()
  /** The bases the last checkpoint saw, for the next turn (`beginTurn`). */
  const nextBases = new Map<string, NextBase>()
  /** `beginTurn`'s loads that move the bases forward: the checkpoint waits for them. */
  let advancing: Promise<unknown> = Promise.resolve()
  /** Where this turn's batches start. */
  let turnStart = 0
  let check: ResumeCheck = deps.expect ? { state: 'pending' } : { state: 'ok' }
  /** The main transcript's key, from the SDK's own load or append (the SDK derives its project key). */
  let mainKey: SessionKey | null = null
  let touched = false
  const touch = () => {
    if (touched) return
    touched = true
    deps.onFirstCall?.()
  }

  const post = async (op: string, body: unknown): Promise<{ answer: unknown; headers: Headers }> => {
    const kind = op === 'append' || op === 'load' ? op : 'list'
    const sentAt = now()
    let res: Response
    try {
      res = await deps.fetch(`${base}/${op}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    } catch (e) {
      deps.onCall?.(kind, null, now() - sentAt)
      throw new PassingStoreError(`store ${op}: no answer: ${safeError(e)}`)
    }
    if (!res.ok) {
      deps.onCall?.(kind, res.status, now() - sentAt)
      const why = `store ${op}: ${res.status}`
      throw res.status >= 500 ? new PassingStoreError(why) : new Error(why)
    }
    const answer: unknown = await res.json().catch((e: unknown) => {
      deps.onCall?.(kind, null, now() - sentAt)
      throw new PassingStoreError(`store ${op}: the answer was cut short: ${safeError(e)}`)
    })
    deps.onCall?.(kind, res.status, now() - sentAt)
    return { answer, headers: res.headers }
  }
  /**
   * A load of `key`: the whole transcript (`after` undefined: the plain route; null: a delta load of every part), or the
   * parts after `after` (`last` is then the delta load's). A load of the whole main transcript makes a resume's check.
   */
  const loadKey = async (key: SessionKey, after: string | null | undefined): Promise<{ entries: SessionStoreEntry[] | null; last?: string | null; fingerprint?: StoreFingerprint }> => {
    const { answer, headers } = await post('load', after === undefined ? { key: wireKey(key) } : { key: wireKey(key), delta: { after } })
    const r: { entries: unknown[] | null; last?: string | null; fingerprint?: StoreFingerprint } = (after === undefined ? StoreLoadResult : StoreDeltaResult).parse(answer)
    const last = after === undefined ? StorePart.nullable().parse(headers.get(LAST_PART_HEADER)) : r.last
    touch()
    if (typeof last === 'string') floorMs = Math.max(floorMs, partMs(last) + 1)
    const entries = r.entries as SessionStoreEntry[] | null
    if (key.subpath === undefined && after == null) {
      mainKey ??= key
      if (check.state === 'pending' && deps.expect) {
        const why = resumeMismatch(entries ?? [], deps.expect)
        check = why === null ? { state: 'ok' } : { state: 'failed', error: why }
        if (why !== null) deps.onResumeRefused?.(why)
      }
      if (check.state === 'failed') throw new ResumeCheckError(`resume refused: ${check.error}`)
    }
    return r.last === undefined ? { entries } : { entries, last: r.last, fingerprint: r.fingerprint }
  }
  /** The whole key: its uuids and state, for the checkpoint. */
  const whole = async (key: SessionKey, after: null | undefined): Promise<Held> => {
    const r = await persist(() => loadKey(key, after))
    const entries = r.entries ?? []
    const have = uuidsOf(entries)
    const state = mainState(entries)
    const next = r.last == null || r.fingerprint === undefined ? null : { key, uuids: have, state, last: r.last, fingerprint: r.fingerprint, from: batches.length }
    return { has: (u: string) => have.has(u), state, next }
  }
  /**
   * What the store holds for `key` now: the uuids it has and its state. The full check loads the whole key; the delta
   * check loads the parts after its load's last one and adds them to what that load held (see the top of this file).
   */
  type Held = { has: (uuid: string) => boolean; state: MainState; next: NextBase | null }
  const stored = async (key: SessionKey): Promise<Held> => {
    if (deps.delta !== true) return whole(key, undefined)
    const seen = bases.get(keyId(key))
    if (seen === undefined || seen.last === null) return whole(key, null)
    const kind = key.subpath === undefined ? 'main' : 'subagent'
    const own = batches.slice(seen.from).filter((b) => keyId(b.key) === keyId(key))
    const behind = own.filter((b) => b.part <= seen.last!).length
    if (behind > 0) {
      deps.log?.({ type: 'store_clock_behind', key: kind, parts: own.length, behind })
      return whole(key, null)
    }
    const r = await persist(() => loadKey(key, seen.last))
    if (r.fingerprint === undefined || r.fingerprint.count !== seen.fingerprint.count || r.fingerprint.digest !== seen.fingerprint.digest) {
      deps.log?.({ type: 'store_changed_before_last', key: kind, was: seen.fingerprint.count, now: r.fingerprint?.count ?? null })
      return whole(key, null)
    }
    const added = r.entries ?? []
    const have = uuidsOf(added)
    const uuids = new Set([...seen.uuids, ...have])
    const state = appended(seen.state, added)
    // Every part after the base is this process's (one writer per chat), so the parts up to `last` number the base's and these.
    const next = r.last == null ? null : { key, uuids, state, last: r.last, from: batches.length, count: seen.fingerprint.count + own.length }
    return { has: (u) => uuids.has(u), state, next }
  }
  const uuidKey = (b: { key: SessionKey; uuids: string[] }) => (b.uuids.length === 0 ? null : JSON.stringify([keyId(b.key), b.uuids]))
  const send = async (b: Batch, id: string, entries: SessionStoreEntry[]) => {
    await post('append', { key: wireKey(b.key), entries, part: b.part })
    b.confirmed = true
    b.entries = null
    if (unconfirmed.get(id) === b) unconfirmed.delete(id)
    const u = uuidKey(b)
    if (u !== null) confirmedByUuids.set(u, b)
  }
  const track = <T>(p: Promise<T>): Promise<T> => {
    inFlight.add(p)
    const drop = () => inFlight.delete(p)
    p.then(drop, drop)
    return p
  }

  const store: SessionStore = {
    append(key, entries) {
      touch()
      // The SDK re-sends a batch only after a rejection, so the same content while unconfirmed is that retry, and the
      // same uuids after it was confirmed (by a repair) is that retry too. Without uuids, the same content after a repair
      // confirmed it is that retry only while the SDK's last append of it was rejected; otherwise (two identical lines
      // with no uuid, say) it's a new batch with its own part.
      const id = JSON.stringify([keyId(key), entries])
      const uuids = entries.map((e) => e.uuid).filter((u): u is string => typeof u === 'string')
      let b = unconfirmed.get(id)
      if (b === undefined) {
        const u = uuidKey({ key, uuids })
        b = u === null ? awaitingRetry.get(id) : confirmedByUuids.get(u)
        if (u === null) awaitingRetry.delete(id)
      }
      if (b === undefined) {
        b = { key, entries, uuids, part: partId(Math.max(now(), floorMs), ++counter), confirmed: false, sdkRejected: false }
        batches.push(b)
        unconfirmed.set(id, b)
      }
      const batch = b
      return track(
        send(batch, id, entries).then(
          () => void (batch.sdkRejected = false),
          (e: unknown) => {
            batch.sdkRejected = true
            // Confirmed already (by a repair): the SDK's next retry of this content keeps the part.
            if (batch.confirmed && batch.uuids.length === 0) awaitingRetry.set(id, batch)
            throw e
          },
        ),
      )
    },
    async load(key) {
      // Touched only once the load succeeded: a failed read can't change the transcript.
      const r = await loadKey(key, deps.delta === true ? null : undefined)
      if (r.last !== undefined && r.fingerprint !== undefined && !bases.has(keyId(key))) {
        bases.set(keyId(key), { uuids: uuidsOf(r.entries ?? []), state: mainState(r.entries ?? []), last: r.last, fingerprint: r.fingerprint, from: 0 })
      }
      if (key.subpath !== undefined || r.entries === null) return r.entries
      return (deps.dropCalls ?? []).reduce(withoutCall, r.entries)
    },
    async listSubkeys(key) {
      const subkeys = StoreSubkeys.parse((await post('list-subkeys', { key: { projectKey: key.projectKey, sessionId: key.sessionId } })).answer).subkeys
      touch()
      return subkeys
    },
  }

  function beginTurn() {
    turnStart = batches.length
    const due = [...nextBases.values()]
    nextBases.clear()
    advancing = Promise.all(
      due.map(async (n) => {
        const id = keyId(n.key)
        if ('fingerprint' in n) return void bases.set(id, { ...n })
        bases.delete(id)
        try {
          const r = await loadKey(n.key, n.last)
          if (r.fingerprint !== undefined && r.fingerprint.count === n.count) bases.set(id, { uuids: n.uuids, state: n.state, last: n.last, fingerprint: r.fingerprint, from: n.from })
          else deps.log?.({ type: 'store_base_not_moved', key: n.key.subpath === undefined ? 'main' : 'subagent', want: n.count, now: r.fingerprint?.count ?? null })
        } catch {
          // The key gets the full check at this turn's checkpoint (the log says so; its error text stays out of it).
          deps.log?.({ type: 'store_base_not_moved', key: n.key.subpath === undefined ? 'main' : 'subagent', why: 'load failed' })
        }
      }),
    )
  }

  async function checkpoint(): Promise<CheckpointResult> {
    await advancing
    // An append still in flight may yet land: wait for it (and any started meanwhile) before deciding what to re-send.
    while (inFlight.size > 0) await Promise.allSettled([...inFlight])
    let repaired = 0
    for (const [id, b] of [...unconfirmed]) {
      try {
        const entries = b.entries!
        await persist(() => send(b, id, entries))
        if (b.uuids.length === 0 && b.sdkRejected) awaitingRetry.set(id, b)
        repaired++
      } catch (e) {
        return { ok: false, error: `repair of part ${b.part} failed: ${errorText(e)}`, repaired }
      }
    }
    const byKey = new Map<string, { key: SessionKey; uuids: Set<string> }>()
    for (const b of batches.slice(turnStart)) {
      const k = byKey.get(keyId(b.key)) ?? { key: b.key, uuids: new Set<string>() }
      for (const u of b.uuids) k.uuids.add(u)
      byKey.set(keyId(b.key), k)
    }
    let checked = 0
    let main: MainState | null = null
    const next: NextBase[] = []
    for (const { key, uuids } of byKey.values()) {
      let held: Awaited<ReturnType<typeof stored>>
      try {
        held = await stored(key)
      } catch (e) {
        return { ok: false, error: `load for the check failed: ${errorText(e)}`, repaired }
      }
      const missing = [...uuids].filter((u) => !held.has(u)).length
      if (missing > 0) return { ok: false, error: `${missing} of ${uuids.size} entries missing from the store`, repaired }
      checked += uuids.size
      if (held.next !== null) next.push(held.next)
      if (key.subpath === undefined) {
        if (main !== null) return { ok: false, error: 'this run wrote two main transcripts', repaired }
        main = held.state
      }
    }
    // A run that wrote nothing to the main transcript (a resume whose turn wrote nothing, say): its state is what the
    // store holds for the key the SDK loaded.
    if (main === null && mainKey !== null) {
      try {
        const held = await stored(mainKey)
        main = held.state
        if (held.next !== null) next.push(held.next)
      } catch (e) {
        return { ok: false, error: `load for the check failed: ${errorText(e)}`, repaired }
      }
    }
    if (deps.delta === true) for (const n of next) nextBases.set(keyId(n.key), n)
    return { ok: true, entries: checked, repaired, main }
  }

  return { store, checkpoint, beginTurn, resumeCheck: () => check, touched: () => touched }
}

function wireKey(k: SessionKey): StoreKey {
  return k.subpath === undefined ? { projectKey: k.projectKey, sessionId: k.sessionId } : { projectKey: k.projectKey, sessionId: k.sessionId, subpath: k.subpath }
}
