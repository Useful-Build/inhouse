// What a connection's object remembers of an endpoint between calls (sdk.ts uses it): the protocol era it answered in and
// the 2025 session its last read left.
import type { PriorDiscovery } from '@modelcontextprotocol/client'

/** A cached era is used for at most this long, whatever the server's `ttlMs` says. */
export const ERA_TTL_MS = 3_600_000

/** A 2025-era session kept in object memory for reads (writes never reuse one). */
export type LegacySession = { endpoint: string; generation: number; id: string; protocolVersion: string }

export type Era = 'modern' | 'legacy'

/** A kept 2025 session is offered to a read only this long after its last use: an idle one may be gone upstream. */
export const SESSION_IDLE_MS = 5 * 60_000

/**
 * What this object has seen of an endpoint, by credential generation: its era verdict, and the 2025 session its last
 * read left (one at a time). Never stored.
 */
export class EraCache {
  #entries = new Map<string, { prior: PriorDiscovery; expiresAtMs: number }>()
  #kept: { session: LegacySession; mark: string; usedAtMs: number; madeAtMs: number } | null = null
  /**
   * The session a read may reuse: the same endpoint and generation, the same credential (`mark`: the caller's word for
   * which one it is sending, so a renewed token starts its own session), used within `SESSION_IDLE_MS`, and no older
   * than an era verdict may be (`ERA_TTL_MS`), however busy.
   */
  session(endpoint: string, generation: number, mark: string, nowMs: number): LegacySession | null {
    const k = this.#kept
    return k && k.session.endpoint === endpoint && k.session.generation === generation && k.mark === mark && nowMs < k.usedAtMs + SESSION_IDLE_MS && nowMs < k.madeAtMs + ERA_TTL_MS ? k.session : null
  }
  keep(session: LegacySession, mark: string, nowMs: number): void {
    const same = this.#kept !== null && this.#kept.session.id === session.id && this.#kept.session.endpoint === session.endpoint
    this.#kept = { session, mark, usedAtMs: nowMs, madeAtMs: same ? this.#kept!.madeAtMs : nowMs }
  }
  /** Drops the kept session when it is this one (a failed read's: the next read starts its own). */
  forget(session: LegacySession): void {
    if (this.#kept?.session.id === session.id) this.#kept = null
  }
  static key = (endpoint: string, generation: number) => `${generation}|${endpoint}`
  get(endpoint: string, generation: number, nowMs: number): PriorDiscovery | null {
    const e = this.#entries.get(EraCache.key(endpoint, generation))
    return e && nowMs < e.expiresAtMs ? e.prior : null
  }
  set(endpoint: string, generation: number, prior: PriorDiscovery, expiresAtMs: number): void {
    this.#entries.set(EraCache.key(endpoint, generation), { prior, expiresAtMs })
  }
  drop(endpoint: string, generation: number): void {
    this.#entries.delete(EraCache.key(endpoint, generation))
  }
}
