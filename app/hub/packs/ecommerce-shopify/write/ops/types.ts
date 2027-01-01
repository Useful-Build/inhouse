// One Shopify write operation as the hub runs it (Stage 1 M3-S1, N21): its strict arguments, the scope its mutation
// needs, the one mutation document it sends and how it reads Shopify's answer. The shared core (`../core.ts`) runs
// every account, store and scope check before and right before the send; an operation only builds and reads.
//
// Stage 1 M3-S2 (N21): an operation may also
// - take an idempotency key (`idempotent`): its mutation carries `@idempotent(key: $idempotencyKey)` and the core refuses
//   a call without one (`invalid_args`, `sent: 'no'`), so a person's later "try again" can't apply twice;
// - read first (`lookup`): one query before the mutation (a refund's suggested amount). Nothing in a query changes the
//   store, so every way the lookup fails is `sent: 'no'`; its answer can refuse the write (`sent: 'no'`) or shape it.
import type { z } from 'zod'
import type { WriteOperationKey, WriteResult } from '../../../../index/contract'
import { hubError } from '../../../../index/errors'
import type { SettingRefusal } from '../../../../../shared/setting-refusal'
import { reachesOldOrders, type LookupDoc, type MutationDoc, type ShopifyWriteScope } from '../provider'

/** The hub's Shopify writes: every operation key under `shopify.`. */
export type ShopifyWriteKey = Extract<WriteOperationKey, `shopify.${string}`>

/** A lookup's verdict: the facts the mutation is built from, or a finished refusal (always `sent: 'no'`). */
export type LookupVerdict<L> = { ok: true; value: L } | { ok: false; result: WriteResult & { ok: false; sent: 'no' } }

type Refusal = WriteResult & { ok: false; sent: 'no' }
/** The refusal for an order the grant may be unable to reach: one object, so the core knows it without reading its text. */
export const ORDER_OUT_OF_REACH: Refusal = { ok: false, error: hubError('upstream_rejected', 'order_out_of_reach' satisfies SettingRefusal), sent: 'no' }
/**
 * The refusal for an order Shopify doesn't show. A grant that can't reach old orders can't tell one from an order that
 * doesn't exist, so the refusal names that; otherwise it is `detail`.
 */
export const orderUnseen = (granted: readonly string[], detail: string): Refusal =>
  reachesOldOrders(granted) ? { ok: false, error: hubError('upstream_rejected', detail), sent: 'no' } : ORDER_OUT_OF_REACH

export interface ShopifyWriteOp<A, L = undefined> {
  key: ShopifyWriteKey
  /** The scope the mutation needs; the core refuses `scope_mismatch` before the send when the token lacks it. */
  scope: ShopifyWriteScope
  /** Another scope that is enough on its own, for a mutation Shopify allows with either (a hold, by who ships the part). */
  orScope?: ShopifyWriteScope
  /** Strict: anything outside it is `invalid_args`, `sent: 'no'`, before any upstream call. */
  args: z.ZodType<A>
  /** The mutation takes an idempotency key (`@idempotent`); a call without one is refused before any request. */
  idempotent: boolean
  /**
   * A query sent before the mutation, and what its `data` says under the scopes `granted`: go ahead with these facts, or refuse.
   * `refused`: when Shopify refuses that query itself, one more read in the mutation's place, and the reason its `data`
   * gives (null: that read failed too). Without it such a lookup is a plain failure.
   */
  lookup?: {
    document(a: A): LookupDoc
    decide(data: Record<string, unknown>, a: A, granted: readonly string[], nowMs: number): LookupVerdict<L>
    refused?: { document(a: A): LookupDoc; why(data: Record<string, unknown> | null, a: A): SettingRefusal }
  }
  /** The one mutation document this call sends (one upstream write request per hub call). */
  document(a: A, ctx: { idempotencyKey: string | undefined; looked: L; nowMs: number }): MutationDoc
  /** Reads a 200's `data` into the answer, under the scopes `granted`: `sent: 'no'` only when nothing in the document ran. */
  read(data: Record<string, unknown>, a: A, looked: L, granted: readonly string[]): WriteResult
  /**
   * For a mutation Shopify only takes in and finishes later: the query, built from the mutation's own `data`, that shows
   * whether it has. The core asks it after an accepted send and answers done only once `done` says so.
   */
  settle?: { document(data: Record<string, unknown>, a: A): LookupDoc; done(data: Record<string, unknown>, a: A): boolean }
  /**
   * For a mutation with no idempotency key: the query the core sends once after a send with no clear answer. `done` gives
   * the ref when the store shows exactly what was asked for, else null, and the answer stays `sent: 'unknown'`.
   */
  confirm?: { document(a: A): LookupDoc; done(data: Record<string, unknown>, a: A, looked: L, nowMs: number): string | null }
  /**
   * For a mutation Shopify only queues (a cancel's job): the query that reads what it was to change. The core asks it
   * after an unclear send (core.ts `#readBack`), and `settled` answers the finished write once the change shows, else
   * null. It never says nothing went out: a job still queued looks the same as one that never started.
   */
  readBack?: { document(a: A): LookupDoc; settled(data: Record<string, unknown>, a: A, looked: L): (WriteResult & { ok: true }) | null }
}

/** How one root field of the document came back. */
export type RootOutcome = 'done' | 'refused' | 'unclear'

/**
 * Shopify's idempotency user errors (implementing-idempotency, read 2026-12-11), each with `field: null`: a request under
 * the same key is still running (or stalled), or one with other parameters used it. This request ran nothing, but the one
 * under its key may have run, so neither says nothing went out. Shopify remembers a key for 24 hours.
 */
export const IDEMPOTENCY_ERROR_CODES: readonly string[] = ['IDEMPOTENCY_CONCURRENT_REQUEST', 'IDEMPOTENCY_KEY_PARAMETER_MISMATCH']

/**
 * How an idempotent mutation's user errors show an idempotency error: by `code` where its error type has one
 * (`inventoryAdjustQuantities`), or by `field: null` where it has none (`refundCreate`'s plain `UserError`, Admin API
 * 2026-10). There a refusal not tied to an input field can't be told from an idempotency error, so it's unclear too.
 */
export type IdempotencyErrors = 'code' | 'null_field'

function idempotencyError(e: unknown, by: IdempotencyErrors): boolean {
  const o = typeof e === 'object' && e !== null && !Array.isArray(e) ? e as Record<string, unknown> : null
  if (by === 'code') return typeof o?.code === 'string' && IDEMPOTENCY_ERROR_CODES.includes(o.code)
  return !Array.isArray(o?.field)
}

/**
 * One root field's payload: `done` when it has no user errors and `isDone(payload)`; `refused` when it has user errors and
 * no result object (Shopify refused that mutation, nothing changed), unless one of them is an idempotency error (an
 * idempotent mutation's `idempotency`); anything else is `unclear`.
 */
export function rootOutcome(payload: unknown, resultKey: string, isDone: (result: unknown) => boolean, idempotency?: IdempotencyErrors): RootOutcome {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return 'unclear'
  const p = payload as Record<string, unknown>
  if (!Array.isArray(p.userErrors)) return 'unclear'
  if (p.userErrors.length > 0) {
    if (p[resultKey] !== null && p[resultKey] !== undefined) return 'unclear'
    return idempotency !== undefined && p.userErrors.some(e => idempotencyError(e, idempotency)) ? 'unclear' : 'refused'
  }
  return isDone(p[resultKey]) ? 'done' : 'unclear'
}

/** The mutation step of a prepared call: built from the lookup's data (null when the operation has no lookup). */
export type MutationStep = {
  ok: true
  doc: MutationDoc
  read(data: Record<string, unknown>): WriteResult
  /** The read that shows an accepted send has finished; absent when the answer itself does. */
  settle?: (data: Record<string, unknown>) => { doc: LookupDoc; done(data: Record<string, unknown>): boolean }
  /** The reads that settle a queued change's unclear send; absent when the operation has none. */
  readBack?: { doc: LookupDoc; settled(data: Record<string, unknown>): (WriteResult & { ok: true }) | null }
  /** The one read that settles a send with no clear answer; absent when the operation has none. */
  confirm?: { doc: LookupDoc; done(data: Record<string, unknown>, nowMs: number): string | null }
} | { ok: false; result: WriteResult & { ok: false; sent: 'no' } }

/** A call whose arguments passed: an optional lookup query, then the mutation built from its answer. */
export type PreparedCall = { lookup: LookupDoc | null; refused?: { doc: LookupDoc; why(data: Record<string, unknown> | null): SettingRefusal }; mutation(lookupData: Record<string, unknown> | null, granted: readonly string[], nowMs: number): MutationStep }

/** An operation with its argument type closed over, so the table holds every operation under one type. */
export interface PreparedShopifyWriteOp {
  /** Any one of these lets the operation run; the first is the one a refusal names. */
  scopes: readonly [ShopifyWriteScope, ...ShopifyWriteScope[]]
  /** Parses the arguments strictly: the call's steps, or the first bad path. */
  prepare(args: unknown, idempotencyKey: string | undefined): { ok: true; call: PreparedCall } | { ok: false; path: string }
}

export function prepared<A, L>(op: ShopifyWriteOp<A, L>): PreparedShopifyWriteOp {
  return {
    scopes: op.orScope === undefined ? [op.scope] : [op.scope, op.orScope],
    prepare(args, idempotencyKey) {
      if (op.idempotent && idempotencyKey === undefined) return { ok: false, path: 'idempotencyKey' }
      const parsed = op.args.safeParse(args)
      if (!parsed.success) return { ok: false, path: parsed.error.issues[0]?.path.join('.') || 'args' }
      const a = parsed.data
      const readBack = op.readBack
      const confirm = op.confirm
      const settle = op.settle
      const build = (looked: L, granted: readonly string[], nowMs: number): MutationStep => ({
        ok: true, doc: op.document(a, { idempotencyKey, looked, nowMs }), read: data => op.read(data, a, looked, granted),
        ...(settle === undefined ? {} : { settle: data => ({ doc: settle.document(data, a), done: later => settle.done(later, a) }) }),
        ...(confirm === undefined ? {} : { confirm: { doc: confirm.document(a), done: (data, at) => confirm.done(data, a, looked, at) } }),
        ...(readBack ? { readBack: { doc: readBack.document(a), settled: data => readBack.settled(data, a, looked) } } : {}),
      })
      const lookup = op.lookup
      if (!lookup) return { ok: true, call: { lookup: null, mutation: (_data, granted, nowMs) => build(undefined as L, granted, nowMs) } }
      const refused = lookup.refused
      return {
        ok: true,
        call: {
          lookup: lookup.document(a),
          ...(refused === undefined ? {} : { refused: { doc: refused.document(a), why: data => refused.why(data, a) } }),
          mutation: (data, granted, nowMs) => {
            // The core sends the mutation only after a lookup answered with data.
            if (data === null) throw new Error(`${op.key}: the mutation was built with no lookup answer`)
            const v = lookup.decide(data, a, granted, nowMs)
            return v.ok ? build(v.value, granted, nowMs) : v
          },
        },
      }
    },
  }
}
