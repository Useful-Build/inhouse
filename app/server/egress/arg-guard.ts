// Pure leak-guard decision for connected-tool arguments.
// Holds no storage or IO bindings: callers (`egress/hub.ts` in M4-T, outbox/egress in M4-W2) pass `ArgGuardLookup`
// (`taintStore`'s `ownTokens` and `anyTainted`).
//
// Rule:
// - `own` and `trusted` tools always pass (`{ ok: true }`).
// - Any `untrusted` connection (and any call with `trust === undefined`, failing closed) scans its arguments under the
//   same tokenizer & encodings the fetch check knows (`extractArgCandidates`).
// - Past `MAX_ARG_CANDIDATES` or `MAX_SCAN_BYTES`, refuse `{ ok: false, reason: 'leak', code: 'overflow' }`. Callers
//   (M4-T in `egress/hub.ts`, M4-W2 in MCP write requests) should surface `ARG_GUARD_REFUSAL_TEXT[decision.code]` so a
//   benign large (~100 KB+) argument explains the size limit instead of reporting a data leak.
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
 * Plain-language refusal reasons for M4-T (`egress/hub.ts`) and M4-W2 (MCP write request) to surface when `argGuard`
 * refuses a call. Keeps `code: 'overflow'` distinct from `code: 'leak'` so benign large arguments (~100 KB+ or >4,096
 * candidate tokens) tell the person or agent to send smaller arguments rather than reporting a data leak.
 */
export const ARG_GUARD_REFUSAL_TEXT: Readonly<Record<ArgGuardRefusalCode, string>> = {
  leak: 'Refused: these arguments carry data from another tool and cannot be sent to an untrusted connection.',
  overflow: 'Refused: the arguments are too large to check for private data before sending to an untrusted connection. Send smaller or fewer items in one call.',
  store_error: 'Refused: the leak check could not be verified right now. Try again shortly.',
}

/**
 * What the agent tells the person after the leak guard refused a send to an untrusted connection (`mcp:<slug>`): the one
 * step that lets it through. Catalog connections start untrusted, so this is the line a first cross-tool send meets.
 */
export const trustAdvice = (accountId: string): string => `Mark "${accountId.replace(/^mcp:/, '')}" as trusted on its Tools page to send Shopify data to it.`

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
