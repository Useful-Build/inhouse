// Pure leak-guard decision for connected-tool arguments (Stage 1 M4-L, N49).
// Holds no storage or IO bindings: callers (`egress/hub.ts` in M4-T, outbox/egress in M4-W2) pass `ArgGuardLookup`
// (`taintStore`'s `ownTokens` and `anyTainted`).
//
// Rule:
// - `own` and `trusted` tools always pass (`{ ok: true }`).
// - Any `untrusted` connection (and any call with `trust === undefined`, failing closed) scans its arguments under the
//   same tokenizer & encodings the fetch check knows (`extractArgCandidates`).
// - Past `MAX_ARG_CANDIDATES`, refuse `{ ok: false, reason: 'leak' }`.
// - Tokens the target connection returned itself within retention (`ownTokens`) pass (list-then-get on one untrusted
//   connection). Any remaining token present in `egress_taint` (returned by another tool, or a lookup failure / full
//   recent guard) refuses `{ ok: false, reason: 'leak' }`.
import type { ToolTrust } from '../../hub/index/contract.ts'
import { extractArgCandidates, MAX_ARG_CANDIDATES } from '../../shared/taint/index.ts'

export type ArgGuardInput = {
  /** Target connection account id (`mcp:<slug>`), when calling a connected tool. */
  accountId?: string
  /** Trust level from the hub's tool listing. Missing `trust` fails closed as `untrusted`. */
  trust?: ToolTrust
  /** Raw tool call arguments. */
  args: unknown
}

export type ArgGuardDecision = { ok: true } | { ok: false; reason: 'leak'; code: 'leak' | 'overflow' | 'store_error' }

export interface ArgGuardLookup {
  ownTokens(accountId: string, tokens: readonly string[]): Promise<ReadonlySet<string>>
  anyTainted(tokens: readonly string[]): Promise<boolean>
}

const EMPTY_SET: ReadonlySet<string> = new Set()

/**
 * Pure verdict over pre-fetched own and tainted token sets. Shared by `argGuard` and direct synchronous unit tests.
 */
export function decideArgGuard(input: {
  trust?: ToolTrust
  tokens: readonly string[]
  overflow: boolean
  own: ReadonlySet<string>
  foreignTainted: boolean
}): ArgGuardDecision {
  if (input.trust === 'own' || input.trust === 'trusted') return { ok: true }
  if (input.overflow) return { ok: false, reason: 'leak', code: 'overflow' }
  if (input.tokens.length === 0) return { ok: true }
  const hasForeign = input.tokens.some(t => !input.own.has(t))
  if (!hasForeign) return { ok: true }
  return input.foreignTainted ? { ok: false, reason: 'leak', code: 'leak' } : { ok: true }
}

/**
 * Checks whether forwarding `input.args` to a tool with `input.trust` (`input.accountId`) would leak a high-signal
 * token returned by another tool. Fails closed on missing `trust`, candidate overflow (`overflow`), lookup error
 * (`store_error`), or tainted foreign token (`leak`).
 */
export async function argGuard(input: ArgGuardInput, lookup: ArgGuardLookup): Promise<ArgGuardDecision> {
  if (input.trust === 'own' || input.trust === 'trusted') return { ok: true }
  const { tokens, overflow } = extractArgCandidates(input.args, MAX_ARG_CANDIDATES)
  if (overflow) return decideArgGuard({ trust: input.trust, tokens, overflow: true, own: EMPTY_SET, foreignTainted: false })
  if (tokens.length === 0) return { ok: true }
  try {
    const own = input.accountId ? await lookup.ownTokens(input.accountId, tokens) : EMPTY_SET
    const foreign = tokens.filter(t => !own.has(t))
    const foreignTainted = foreign.length > 0 ? await lookup.anyTainted(foreign) : false
    return decideArgGuard({ trust: input.trust, tokens, overflow: false, own, foreignTainted })
  } catch {
    return { ok: false, reason: 'leak', code: 'store_error' }
  }
}
