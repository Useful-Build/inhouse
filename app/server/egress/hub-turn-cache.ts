// The egress's turn cache (`HUB_TURN_CACHE`): what the hub route and the actions route keep for a turn, and for how long.
// hub.ts's header says what is kept and why.
import type { RunGrant } from '../do/brand-agent/tokens.ts'

/** The longest a turn cache entry is served: a tool turned off mid-turn can still be called this long. */
export const HUB_TURN_CACHE_MS = 5 * 60_000
/** The most entries one isolate keeps; past it the expired go first, then the oldest. */
export const HUB_TURN_CACHE_MAX = 4096
/**
 * The most connect reads one isolate keeps (each a whole tool list, served to its turn's `tools/list`). One is dropped
 * once expired, on the next connect, or as the oldest past this cap; a list it was kept for then reads the hub, as any
 * list does.
 */
export const CONNECT_READS_KEEP_MAX = 64
/**
 * The largest connect read kept, by its JSON's weight (`listWeight`); a larger list is read from the hub each time.
 * Room for a brand whose list runs to several hundred tools with long descriptions, counted double when one holds a
 * character past Latin-1: under it, each connect read the hub's whole list three times. House's list (ten tools, some
 * with hundreds of actions) weighed about 2.2 MB on 2026-12-21, just over an earlier 2 MiB cap, so it was never kept;
 * this leaves it room to grow. The heap's bound is `CONNECT_READS_MAX_BYTES`, whatever one read may weigh.
 */
export const CONNECT_READ_MAX_BYTES = 4 * 1024 * 1024
/** All kept connect reads' weight at most (the oldest go past it): two turns' read and write lists, each at the cap. */
export const CONNECT_READS_MAX_BYTES = 16 * 1024 * 1024

/** At least what a value's strings weigh: its JSON's length, doubled when a character needs two bytes. */
const listWeight = (value: unknown): number => {
  const json = JSON.stringify(value) ?? ''
  return /[\u0100-\uffff]/.test(json) ? json.length * 2 : json.length
}

/** Read at `at`, still served at `now`: under `HUB_TURN_CACHE_MS` old, and not from a clock that went back. */
const fresh = (at: number, now: number): boolean => now >= at && now - at < HUB_TURN_CACHE_MS

/**
 * Values kept per turn, each served for `HUB_TURN_CACHE_MS` after it was read. A key names the turn, run, member and
 * switched-off connections it was read for (`turnKey`), so no other turn, run or person is ever served it. A clock that
 * went back reads as expired.
 */
export class HubTurnCache {
  readonly #entries = new Map<string, { at: number; value: unknown }>()
  readonly #connects = new Map<string, { at: number; value: unknown; bytes: number }>()
  #connectBytes = 0

  get(key: string, now: number): { value: unknown } | undefined {
    const e = this.#entries.get(key)
    if (e === undefined) return undefined
    if (now < e.at || now - e.at >= HUB_TURN_CACHE_MS) {
      this.#entries.delete(key)
      return undefined
    }
    return { value: e.value }
  }

  set(key: string, value: unknown, now: number): void {
    this.#entries.delete(key)
    this.#entries.set(key, { at: now, value })
    if (this.#entries.size <= HUB_TURN_CACHE_MAX) return
    for (const [k, e] of this.#entries) if (now < e.at || now - e.at >= HUB_TURN_CACHE_MS) this.#entries.delete(k)
    for (const k of this.#entries.keys()) {
      if (this.#entries.size <= HUB_TURN_CACHE_MAX) break
      this.#entries.delete(k)
    }
  }

  /** Forgets a value the hub has since contradicted, so the next call reads it again. */
  drop(key: string): void {
    this.#entries.delete(key)
  }

  /**
   * A connect's read, for its turn's lists (`connectRead`), kept apart and capped at `CONNECT_READS_KEEP_MAX` reads and
   * `CONNECT_READS_MAX_BYTES` in all. It replaces the key's earlier read; one over `CONNECT_READ_MAX_BYTES` is not kept.
   * Answers what the read weighs and whether it is kept.
   */
  keepConnect(key: string, value: unknown, now: number): { bytes: number; kept: boolean } {
    // Only the truly old go here: one from a clock that went back is judged when its list reads it, like any lookup.
    for (const [k, e] of this.#connects) if (now - e.at >= HUB_TURN_CACHE_MS) this.dropConnect(k)
    this.dropConnect(key)
    const bytes = listWeight(value)
    if (bytes > CONNECT_READ_MAX_BYTES) return { bytes, kept: false }
    this.#connects.set(key, { at: now, value, bytes })
    this.#connectBytes += bytes
    for (const k of this.#connects.keys()) {
      if (this.#connects.size <= CONNECT_READS_KEEP_MAX && this.#connectBytes <= CONNECT_READS_MAX_BYTES) break
      this.dropConnect(k)
    }
    return { bytes, kept: this.#connects.has(key) }
  }

  /** Forgets a connect's read: a reconnect that read no list leaves none, so its turn's next list reads the hub. */
  dropConnect(key: string): void {
    const e = this.#connects.get(key)
    if (e === undefined) return
    this.#connects.delete(key)
    this.#connectBytes -= e.bytes
  }

  /** The connect's read while it is fresh; one too old (or from the clock's future) is forgotten, as `get` does. */
  connectRead(key: string, now: number): { value: unknown } | undefined {
    const e = this.#connects.get(key)
    if (e === undefined) return undefined
    if (fresh(e.at, now)) return { value: e.value }
    this.dropConnect(key)
    return undefined
  }

  get size(): number {
    return this.#entries.size
  }

  get connectSize(): number {
    return this.#connects.size
  }

  get connectBytes(): number {
    return this.#connectBytes
  }
}

/** One isolate's turn cache, for the real route while `HUB_TURN_CACHE` is on. */
export const isolateTurnCache = new HubTurnCache()

/** What a cached value was read for: everything of the grant that shapes the hub's scope, and the value's own name. */
export const turnKey = (grant: RunGrant, what: string): string =>
  JSON.stringify([grant.turnId, grant.runId, grant.memberId, [...(grant.connectionsOff ?? [])].sort(), what])
