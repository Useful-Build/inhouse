// `resolve`: a proposal (an operation and the model's raw arguments) becomes a `Resolved`, or a refusal. The model
// supplies only the operation and the arguments; the server derives everything else. The account and its generation
// come from the brand's connected account (`connector_accounts.connected_at_ms`), never from the arguments; the scope,
// the counts, the effects and `memberMay` from the operation's entry. Pure; async only for WebCrypto's digest.
import { auditInputSha256 } from '../../shared/protocol/index.ts'
import { callSpends } from '../../shared/spend.ts'
import { operationEntry } from '../outbox/operations/index.ts'
import { withConsent } from '../outbox/operations/mcp-tool-call.ts'
import type { McpCallArgs } from '../outbox/operations/mcp-tool-call.ts'
import { invalidArgsText } from '../outbox/invalid-args-words.ts'
import { OWN_ACCOUNT, POLICY_REV } from './policy.ts'
import type { RefuseReason, RefuseVerdict, ResolveFn } from './types.ts'

const refuse = (reason: RefuseReason, detail?: string): { refuse: RefuseVerdict } =>
  ({ refuse: { verdict: 'refuse', reason, ...(detail === undefined ? {} : { detail }) } })

/** A scope as one key: its entries sorted by name, `name=value` joined by `&`, each part URI-encoded. */
export function scopeKeyOf(scope: Readonly<Record<string, string>>): string {
  return Object.keys(scope).sort().map(k => `${encodeURIComponent(k)}=${encodeURIComponent(scope[k])}`).join('&')
}

/**
 * SHA-256 of the canonical JSON of what the action would do: operation, account, generation, scope and parsed
 * arguments. The same canonical form and hash the runner and the egress use (`auditInputSha256`), lower-case hex.
 */
export function payloadHashOf(p: { operation: string; accountId: string; accountGen: number; scope: Readonly<Record<string, string>>; args: unknown }): Promise<string> {
  return auditInputSha256({ operation: p.operation, accountId: p.accountId, accountGen: p.accountGen, scope: p.scope, args: p.args })
}

const isCount = (n: number) => Number.isSafeInteger(n) && n >= 1

export const resolve: ResolveFn = async (f, p, asCard = false) => {
  // The key may come from outside (a cast tool name, a stored row): look it up, never index blindly.
  const entry = typeof p.operation === 'string' ? operationEntry(p.operation) : null
  if (!entry) return refuse('unknown_operation')
  const parsed = entry.args.safeParse(p.args)
  if (!parsed.success) return refuse('invalid_args', invalidArgsText(parsed.error.issues))
  let args = parsed.data
  // The account and its generation: a compiled connector's connected account, or the runtime
  // connection the arguments name, as the hub answers for it now (`f.connections`: live, unpaused, the tool one of its
  // confirmed write tools). Its generation is the hub's, never the request's; the tool's hash and the connection's
  // policy revision come in through the entry's scope the same way.
  let accountId: string
  let accountGen: number
  let toolMode: 'write' | 'ask' | undefined
  let toolReads = false
  let toolReviewed = false
  let toolBulk = false
  if (entry.connector === 'mcp') {
    const { connection: named, tool } = typeof args === 'object' && args !== null ? (args as { connection?: unknown; tool?: unknown }) : {}
    const c = f.connections.find(x => x.accountId === named)
    if (!c || !c.live || c.paused || !Number.isSafeInteger(c.generation) || c.generation < 1) return refuse('account_unavailable')
    accountId = c.accountId
    accountGen = c.generation
    // The tool's mode now (the hub's word): On or Ask each time. A tool it doesn't list is refused by the entry's scope.
    // A call that spends, or changes many records at once, always asks: no level, and no switch, stands for a person's OK.
    const t = c.writeTools.find(x => x.name === tool)
    toolMode = t !== undefined && (t.bulk === true || callSpends(t, (args as { arguments: Record<string, unknown> }).arguments)) ? 'ask' : t?.mode
    toolReads = t?.reads === true
    toolReviewed = t?.reviewed === true
    toolBulk = t?.bulk === true
    // Before the scope, the card and the hash: what the person approves is the call that runs. Parsed again, so the
    // switch can't take the arguments past a cap the hub would refuse after the approval.
    if (t !== undefined && (toolMode === 'ask' || asCard)) {
      const call = args as McpCallArgs
      const agreed = entry.args.safeParse({ ...call, arguments: withConsent(t.inputSchema, call.arguments) })
      if (!agreed.success) return refuse('invalid_args', invalidArgsText(agreed.error.issues))
      args = agreed.data
    }
  } else if (entry.connector === 'inhouse') {
    accountId = OWN_ACCOUNT.accountId
    accountGen = OWN_ACCOUNT.accountGen
  } else {
    const account = f.accounts[entry.connector]
    if (!account || !account.connected || account.paused || account.connectedAtMs === null) return refuse('account_unavailable')
    if (entry.connector === 'shopify' && !account.shop) return refuse('account_unavailable')
    accountId = account.accountId
    accountGen = account.connectedAtMs
  }
  const scope = await entry.scope(args, f)
  // An entry's scope refuses a target the brand didn't list, or an argument or account fact the brand's
  // account can't take: a refund in another currency than the shop's, or while the shop's currency isn't known.
  if ('refuse' in scope) {
    const reason = scope.refuse
    if (reason === 'not_listed' || reason === 'invalid_args' || reason === 'account_unavailable' || reason === 'over_limit') return refuse(reason, scope.detail)
    throw new Error(`resolve: ${entry.key} refused with a reason no entry may give`)
  }
  const records = entry.records(args)
  const units = entry.units(args)
  // An entry that counts nothing, or a fraction, is a bug in the table: fail loud rather than let it past the guardrails.
  if (!isCount(records) || !isCount(units)) throw new Error(`resolve: ${entry.key} counted ${records} records, ${units} units`)
  return {
    operation: entry.key,
    args,
    accountId,
    accountGen,
    scope,
    scopeKey: scopeKeyOf(scope),
    records,
    units,
    effects: { ...entry.effects },
    memberMay: entry.memberMay,
    payloadHash: await payloadHashOf({ operation: entry.key, accountId, accountGen, scope, args }),
    policyRev: POLICY_REV,
    ...(toolMode !== undefined ? { toolMode } : {}),
    ...(toolReads ? { toolReads: true as const } : {}),
    ...(toolReviewed ? { toolReviewed: true as const } : {}),
    ...(toolBulk ? { toolBulk: true as const } : {}),
  }
}
