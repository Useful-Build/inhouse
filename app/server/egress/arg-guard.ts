// Pure leak-guard decision for connected-tool arguments.
// Holds no storage or IO bindings: callers (`egress/hub.ts` in M4-T, outbox/egress in M4-W2) pass `ArgGuardLookup`
// (`taintStore`'s `ownTokens` and `anyTainted`).
//
// Rule:
// - `own` and `trusted` tools always pass (`{ ok: true }`).
// - Any `untrusted` connection (and any call with `trust === undefined`, failing closed) scans its arguments under the
//   same tokenizer & encodings the fetch check knows (`extractArgCandidates`).
// - Past `MAX_ARG_CANDIDATES` or `MAX_SCAN_BYTES`, refuse `{ ok: false, reason: 'leak', code: 'overflow' }`.
// - Tokens the target connection returned itself within retention (`ownTokens`) pass (list-then-get on one untrusted
//   connection). Any remaining token present in `egress_taint` (returned by another tool, or a lookup failure / full
//   recent guard) refuses `{ ok: false, reason: 'leak', code: 'leak' | 'store_error' }`.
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

export type ArgGuardRefusalCode = 'leak' | 'overflow' | 'store_error'
export type ArgGuardDecision = { ok: true } | { ok: false; reason: 'leak'; code: ArgGuardRefusalCode }

/**
 * What the agent tells the person after the leak guard refused a send to an untrusted connection (`mcp:<slug>`): the one
 * step that lets it through. Catalog connections start untrusted, so this is the line a first cross-tool send meets.
 */
export const trustAdvice = (accountId: string): string => `To send Shopify data to "${accountId.replace(/^mcp:/, '')}", turn on Share data from your other tools on its page in Plugins > Connectors.`

export interface ArgGuardLookup {
  ownTokens(accountId: string, tokens: readonly string[]): Promise<ReadonlySet<string>>
  anyTainted(tokens: readonly string[]): Promise<boolean>
}

const EMPTY_SET: ReadonlySet<string> = new Set()

/**
 * Checks whether forwarding `input.args` to a tool with `input.trust` (`input.accountId`) would leak a high-signal
 * token returned by another tool. Fails closed on missing `trust`, candidate overflow (`overflow`), lookup error
 * (`store_error`), or tainted foreign token (`leak`).
 */
export async function argGuard(input: ArgGuardInput, lookup: ArgGuardLookup): Promise<ArgGuardDecision> {
  if (input.trust === 'own' || input.trust === 'trusted') return { ok: true }
  const { tokens, overflow } = extractArgCandidates(input.args, MAX_ARG_CANDIDATES)
  if (overflow) return { ok: false, reason: 'leak', code: 'overflow' }
  if (tokens.length === 0) return { ok: true }
  try {
    const own = input.accountId ? await lookup.ownTokens(input.accountId, tokens) : EMPTY_SET
    const foreign = tokens.filter(t => !own.has(t))
    if (foreign.length > 0 && await lookup.anyTainted(foreign)) return { ok: false, reason: 'leak', code: 'leak' }
    return { ok: true }
  } catch {
    return { ok: false, reason: 'leak', code: 'store_error' }
  }
}
