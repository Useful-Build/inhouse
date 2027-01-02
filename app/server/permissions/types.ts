// Stage 1 M2 (frozen by W0-A; M2-A builds on it, N9 and N10): what `resolve` and `decideCore` take and give. Types only.
// The model supplies an operation (by its tool name) and arguments; the server derives everything else. `decideCore` is
// pure and property-tested; `claimGuardSql` states the same rules for the outbox's claim.
import type { Guardrail } from '../../shared/contract/permissions.ts'
import type { MemberRole } from '../../shared/contract/members.ts'
import type { DiscountLimits } from '../../shared/contract/settings-table.ts'
import type { NamedCalls, ToolSpend } from '../../shared/spend.ts'
import type { CeilingOperationKey, WriteOperationKey } from '../../shared/packs/installed.ts'
import type { AccountConnector, Effects } from '../outbox/operations/types.ts'

export type { CeilingOperationKey, Guardrail, WriteOperationKey }

/** Where a proposal comes from: a person's chat turn, a job's turn, or a routine's. */
export type Origin = 'chat' | 'job' | 'routine'

/** The member an action would be asked of. Null for a system routine (no one to ask). */
export interface Asker { memberId: string; role: MemberRole }

/**
 * The routine a routine's proposal is made for, as the server reads it at the request: its id and the
 * SHA-256 (lower-case hex) of its instruction now. Null or absent when the call isn't a routine's, the routine is gone,
 * or the routine was changed since its run started (its slot's `routine_rev` isn't the routine's `rev`): no routine
 * grant covers such a call.
 */
export interface RoutineRef { id: string; instructionSha: string }

export interface DecideCtx {
  asker: Asker | null
  origin: Origin
  chatId: string
  nowMs: number
  /** Set only for a routine's proposal (`origin: 'routine'`). Ignored for any other origin. */
  routine?: RoutineRef | null
}

/** What the model proposed: the operation its tool names, and the raw arguments. */
export interface Proposed { operation: WriteOperationKey; args: unknown }

/**
 * A proposal the server resolved: the account and its generation from the brand's connected account (never from the
 * arguments), the scope and counts from the operation's entry. `payloadHash` is SHA-256 of the canonical JSON of
 * operation, account, generation, scope and parsed arguments; `policyRev` is a code constant.
 */
export interface Resolved {
  operation: WriteOperationKey
  args: unknown
  accountId: string
  accountGen: number
  scope: Record<string, string>
  scopeKey: string
  records: number
  units: number
  effects: Effects
  memberMay: boolean
  payloadHash: string
  policyRev: number
  /**
   * A connected tool's write only (`mcp.tool.call`): the tool's mode as the hub answered it now. `write` is On (the
   * switch is the approval: `decideCore` runs it with authority `switch`); `ask` is Ask each time (an exact card every
   * call). Absent for every other operation. Never in `payloadHash`: the mode is checked again at the send.
   */
  toolMode?: 'write' | 'ask'
  /** A connected tool that only reads (the hub's class): the card's words, never the decision. */
  toolReads?: true
  /** A connected tool Inhouse reviewed (the hub's word): the card's words, never the decision. */
  toolReviewed?: true
  /** A connected tool that changes many records in one call: its card never offers "Always allow this tool". */
  toolBulk?: true
}

export type RefuseReason =
  | 'unknown_operation'
  | 'invalid_args'
  | 'over_ceiling'
  | 'account_unavailable'
  | 'not_listed'
  | 'needs_admin'
  | 'no_one_to_ask'
  // Stage 1 M3. `over_limit`: one call's units are past the ceiling's `units_max` ("over the limit an
  // admin set"). `batch_full`: the open batch for this kind holds `batch_max` items. `too_many_waiting`: a 6th
  // waiting card of an operation that never collects (money, destructive) in one chat.
  | 'over_limit'
  | 'batch_full'
  | 'too_many_waiting'

export type Verdict =
  | { verdict: 'run'; grantId: string }
  /**
   * A connected tool's write on a tool switched On, by a person who may use its changes: the switch is the approval, so
   * the row goes in approved (`approved_by = 'switch'`, no grant) and sends after the hold unless Undone.
   */
  | { verdict: 'run'; authority: 'switch' }
  | { verdict: 'ask'; nudge: boolean }
  /**
   * `approver`: `asker` is M2's card, answered by the person who asked; `admins` is a card any active
   * admin answers (a member asked for an operation with `memberMay: false`, from M3-X).
   */
  | { verdict: 'exact'; guardrail: Guardrail; approver: 'asker' | 'admins' }
  /** `detail`: the whole refusal sentence the agent reads when the plain one for `reason` would hide the cause (words only). */
  | { verdict: 'refuse'; reason: RefuseReason; detail?: string }

export type RefuseVerdict = Extract<Verdict, { verdict: 'refuse' }>

/** The brand's connected account for one connector, as `resolve` reads it (`connector_accounts` plus the hub's pause). */
export interface ConnectedAccountFacts {
  accountId: string
  /** `connector_accounts.connected_at_ms`: the account's generation. Null when never connected. */
  connectedAtMs: number | null
  connected: boolean
  paused: boolean
  /** The tool as a person reads it: "Shopify (Store A)". */
  label: string
  /** Shopify only: the shop handle (`<handle>.myshopify.com`), `shopify.order.tag_add`'s scope `{ shop }`. Null otherwise. */
  shop: string | null
  /**
   * Shopify only, the shop's currency (ISO 4217, upper case), from the hub's connect/status answer and
   * copied into `connector_accounts` like the shop handle. A refund in any other currency is refused at
   * `resolve`. Null otherwise, and until M3-S2 copies it.
   */
  currency: string | null
}

/** A Slack channel the admin listed (`notify_channels`, not removed). */
export interface ListedChannel { id: string; name: string }

/**
 * One confirmed write tool of a connection (On or Ask each time), as the hub's `listWriteTools` answered it now. A write
 * pins all three of `defHash`, the connection's `generation` and its `policyRev` from here, never from the request.
 */
export interface ConnectionWriteToolFacts {
  /** The server's tool name (what the wire carries). */
  name: string
  /** On (`write`: runs without a card) or Ask each time (`ask`: an exact card every call), as the hub has it now. */
  mode: 'write' | 'ask'
  /** Ours, the name the agent calls (`<slug>_<tool>`, N45). */
  hubName: string
  defHash: string
  /** The confirmed input schema: says whether the tool takes a "the person agreed" switch (`withConsent`). */
  inputSchema: Record<string, unknown>
  /** The tool only reads, by a class Inhouse vouches for (never the server's word alone): how its card and steps are worded, never whether it asks. Absent: a change, or not known. */
  reads?: true
  /** The hub's review says it spends the account's balance or real money: every call asks, whatever `mode` says (shared/spend.ts). */
  spends?: ToolSpend
  /** Inhouse reviewed the tool: how its card is worded, never whether it asks. Absent: not reviewed, or not known. */
  reviewed?: true
  /** The hub's review says it changes many records in one call: every call asks, whatever `mode` says, and its card says how many. */
  bulk?: true
  /** Beside `bulk`: the call's list doesn't say how many records change, so its card says no number. */
  uncounted?: true
  /** What each kind of call it takes does, by the review: how its card is worded (shared/spend.ts). */
  calls?: NamedCalls
}

/**
 * One runtime connection (`mcp:<slug>`), as `resolve` reads it: the hub's word now, never
 * the D1 copy. `label` is the connection's name (our words, the D1 copy's typed name). A connection the hub didn't
 * answer for isn't listed (refused, never assumed open).
 */
export interface ConnectionFacts {
  accountId: string
  label: string
  generation: number
  policyRev: number
  paused: boolean
  trusted: boolean
  /** Live only: a connection in any other state (waiting for a login, `needs_key`, `unavailable`) is refused. */
  live: boolean
  writeTools: readonly ConnectionWriteToolFacts[]
}

/** What `resolve` reads before it decides anything. */
export interface ResolveFacts {
  nowMs: number
  accounts: Readonly<Record<AccountConnector, ConnectedAccountFacts | null>>
  listedChannels: readonly ListedChannel[]
  /** The runtime connections, for `mcp.tool.call` (M4-W2 reads them in `resolve`; empty until then). */
  connections: readonly ConnectionFacts[]
  /** The most one price may drop in one change, in percent (`t:price_drop`). */
  largestPriceDrop: number
  /**
   * What a new discount code may have at most: percent off (its ceiling's largest call), uses in all (`t:discount_uses`) and
   * days until it ends (`t:discount_days`).
   */
  discounts: DiscountLimits & { percentMax: number }
}

/**
 * One operation's row in `permission_ceiling`. A missing row means the operation doesn't exist for the brand (every
 * operation but the connected tools' write and Inhouse's own, which have no row).
 * Stage 1 M3 (N23, 0760): `unitsMax` is the largest single call (one item) whatever approves it; `bulkThreshold` the
 * most records one call touches before it's an exact approval (1 to 5); `batchMax` the most items in one batch (1 to
 * 500); `rev` the row's revision for the screen's `ifRev`.
 */
export interface CeilingFacts {
  enabled: boolean
  perDayMax: number
  loweredRev: number
  unitsMax: number
  bulkThreshold: number
  batchMax: number
  rev: number
}

/** A grant that might cover the resolved action (`permission_grants`); `decideCore` itself skips a revoked one (`revokedAtMs`). */
export interface GrantFacts {
  id: string
  /** `member:<id>` or `brand`. */
  holder: string
  accountId: string
  accountGen: number
  operation: WriteOperationKey
  scopeKey: string
  perDay: number
  /** Stage 1 M3 (N23, 0760): the largest single call this grant lets run. A bigger one is an exact `count` card. */
  unitsMax: number
  policyRev: number
  grantedRole: MemberRole
  ceilingRev: number
  /** Null while live. `decideCore` treats a set value as no grant, whatever the caller's query did. */
  revokedAtMs: number | null
  /**
   * A routine grant ("Always allow for this routine"): the routine it was made for and the SHA-256 of that
   * routine's instruction when it was made. It covers only that routine's own calls while its instruction is unchanged,
   * never a chat's or a job's. Null or absent: a person's grant, which never covers a routine's call (D4).
   */
  routine?: RoutineRef | null
}

/**
 * What `decideCore` reads: the ceiling (the operations on it; the connected tools' write has no row), the grants for this
 * operation and account, and the nudge count.
 */
export interface DecideFacts {
  ceiling: Readonly<Partial<Record<CeilingOperationKey, CeilingFacts>>>
  grants: readonly GrantFacts[]
  /** This member's "Allow once" answers for the same operation and scope in the last 30 days. */
  allowOnceCount: number
  /**
   * The tools connected by address whose writes members may use ("Members can use changes", `t:mcp_member_approve`, read
   * now by permissions/members-approve.ts), or null. Absent: none.
   */
  membersApprove?: readonly string[] | null
}

/**
 * Async: `payloadHash` uses WebCrypto's digest. `asCard`: the call as the card the outbox makes of it, though its tool is
 * switched On (a fix's task, a script's proposal, a member who may not use it, the volume cap).
 */
export type ResolveFn = (f: ResolveFacts, p: Proposed, asCard?: boolean) => Promise<Resolved | { refuse: RefuseVerdict }>
