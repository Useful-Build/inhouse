// One hub call and what its answer means (N11), shared by a single action's send (dispatch.ts) and a batch item's
// (batch/send.ts). Only the dispatcher's modules import this; the binding itself is read in dispatch.ts alone.
import { z } from 'zod'
import type { SlackPosted, WriteRequest } from '../../hub/index/contract.ts'
import { ActionFailCodeSchema } from '../../shared/contract/audit.ts'
import type { NeedsCheckWhySchema } from '../../shared/contract/audit.ts'
import { TOOL_LINK_MAX_CHARS, TOOL_LINKS_MAX } from '../../shared/protocol/tool-links.ts'
import { plainAnswer } from '../../shared/rpc-answer.ts'
import { ToolMediaSchema, toolMediaOf, ToolPicturesSchema, type ToolMedia } from '../../shared/protocol/tool-media.ts'
import { safeError } from '../safe-error.ts'
import { operationEntry } from './operations/index.ts'
import type { OperationConnector, WriteOperationKey } from './operations/types.ts'
import { missingScopeOf } from '../../shared/missing-scope.ts'
import { orderPartOf, REF_MAX } from '../../shared/order-part.ts'
import type { OrderPart } from '../../shared/order-part.ts'
import { partialOf } from '../../shared/partial-send.ts'
import { settingRefusalOf } from '../../shared/setting-refusal.ts'
import type { SettingRefusal } from '../../shared/setting-refusal.ts'
import { SWITCH_APPROVER } from '../permissions/policy.ts'
import type { PartialGroups } from '../../shared/partial-send.ts'

type NeedsCheckWhy = z.infer<typeof NeedsCheckWhySchema>

/**
 * Stage 1 M3 (N22): how long a batch waits before it tries a throttled item again: the hub contract's
 * `THROTTLE_WAIT_MS`, copied here because the product build takes only types from the hub's contract
 * (hub-call.test.ts keeps the two equal).
 */
export const THROTTLE_WAIT_MS = { default: 2_000, min: 1_000, max: 60_000 } as const

/**
 * The hub's MCP write result cap: the hub contract's `WRITE_RESULT_MAX_BYTES`, copied here because the product build
 * takes only types from the hub's contract (hub-call.test.ts keeps the two equal).
 */
export const WRITE_RESULT_MAX_BYTES = 128 * 1024
const utf8Bytes = (s: string) => new TextEncoder().encode(s).byteLength

/**
 * The hub's answer, as the dispatcher trusts it: a safe ref, or a closed error code with what the hub knows was sent.
 * `retryAfterMs` (Stage 1 M3, N22): how long a throttled call (`rate_limited`, nothing ran) asks to wait. `result`: a
 * connected tool's own answer text (at most 128 KiB), outside data the outbox stores apart from the ref and hands only
 * to the turn that waits on it (egress/actions.ts), never to a card, a resume turn or the audit log. `links`: the
 * answer's tool links (shared/protocol/tool-links.ts), recorded for the chat that asked and never stored with the row.
 * `media`: the full files the answer names, fetched and saved for the chat that asked and never stored with the row.
 * `post`: which Slack message a post is, kept for the morning summary alone (dispatch.ts `sentJson`).
 */
const ResultSchema = z.union([
  z.object({ ok: z.literal(true), value: z.object({ ref: z.string().max(500), result: z.string().refine(t => utf8Bytes(t) <= WRITE_RESULT_MAX_BYTES).optional(), isError: z.literal(true).optional(), links: z.array(z.string().max(TOOL_LINK_MAX_CHARS)).max(TOOL_LINKS_MAX).optional(), post: z.object({ ts: z.string().max(40), bot: z.boolean() }).optional(), media: ToolMediaSchema.optional(), pictures: ToolPicturesSchema.optional() }) }),
  z.object({
    ok: z.literal(false),
    error: z.object({ code: ActionFailCodeSchema, retryAfterMs: z.number().int().min(0).max(86_400_000).optional(), message: z.string().max(4_000).optional() }),
    sent: z.enum(['no', 'unknown']),
  }),
])

export type SendOutcome =
  | { kind: 'not_claimed' }
  | { kind: 'sent'; ref: string; result?: string; toolError?: true; links?: string[]; media?: ToolMedia; post?: SlackPosted }
  /** `missingScope`: the permission the store hasn't given, when the hub named one. `setting`: why a setting's or a hold's write wasn't sent. */
  | { kind: 'failed'; code: string; retryAfterMs?: number; missingScope?: string; setting?: SettingRefusal; nowReads?: true }
  /** `partial`: a multi-order call the hub says went out in part, its groups by order number. `part`: one order held or released in part. */
  | { kind: 'needs_check'; why: NeedsCheckWhy; partial?: PartialGroups; part?: OrderPart }

/** The ref a partly-done hold keeps beside its part, so a reader of refs alone never says all of it went out. */
const PART_REF: Readonly<Record<OrderPart['did'], string>> = { held: 'only part of the order was put on hold', released: 'the hold came off only part of the order' }

/** What a `needs_check` stores in `result_json`: the groups of a partly-sent call, the part of an order that was done, or nothing. */
export const partialJson = (o: SendOutcome): string | null =>
  o.kind !== 'needs_check' ? null : o.partial ? JSON.stringify({ partial: o.partial }) : o.part ? JSON.stringify({ part: o.part, ref: PART_REF[o.part.did] }) : null

/** What a `failed` stores in `result_json`: the permission an Admin must add, why a setting was left as it is, or nothing. */
export const failedJson = (o: Extract<SendOutcome, { kind: 'failed' }>): string | null =>
  o.nowReads ? JSON.stringify({ nowReads: true }) : o.missingScope !== undefined ? JSON.stringify({ missingScope: o.missingScope }) : o.setting !== undefined ? JSON.stringify({ [o.setting]: true }) : null

/** A safe ref as the card shows it: no control characters, at most `REF_MAX` characters. */
const safeRef = (ref: string) => ref.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, REF_MAX)

export type HubAnswer = { value: unknown } | { thrown: true } | { timeout: true }

/** What the hub's answer (or its absence) means. Anything the dispatcher can't read as sure is a check for a person. */
export function outcomeOf(answer: HubAnswer): SendOutcome {
  if ('thrown' in answer) return { kind: 'needs_check', why: 'thrown' }
  if ('timeout' in answer) return { kind: 'needs_check', why: 'timeout' }
  const parsed = ResultSchema.safeParse(answer.value)
  if (!parsed.success) return { kind: 'needs_check', why: 'bad_result' }
  const r = parsed.data
  const media = r.ok ? toolMediaOf(r.value.media, r.value.pictures) : undefined
  if (r.ok) return { kind: 'sent', ref: safeRef(r.value.ref), ...(r.value.result !== undefined ? { result: r.value.result } : {}), ...(r.value.isError ? { toolError: true as const } : {}), ...(r.value.links !== undefined ? { links: r.value.links } : {}), ...(media !== undefined ? { media } : {}), ...(r.value.post !== undefined ? { post: r.value.post } : {}) }
  if (r.sent !== 'no') {
    const partial = partialOf(r.error.code, r.error.message)
    const part = orderPartOf(r.error.code, r.error.message)
    return { kind: 'needs_check', why: part ? 'part' : 'unknown', ...(partial ? { partial } : {}), ...(part ? { part } : {}) }
  }
  const missingScope = missingScopeOf(r.error.code, r.error.message)
  const setting = settingRefusalOf(r.error.code, r.error.message)
  return {
    kind: 'failed', code: r.error.code,
    ...(r.error.retryAfterMs !== undefined ? { retryAfterMs: r.error.retryAfterMs } : {}), ...(missingScope !== null ? { missingScope } : {}),
    ...(setting !== null ? { setting } : {}),
  }
}

/**
 * The write's arguments as the hub's strict schema takes them. A Slack post names the listed channel's id the claim just
 * checked (N13), in the shape the hub's strict schema takes (hub/connectors/slack/outbox.ts `SlackChannelPostArgsSchema`:
 * `channelId`, `text` and, when the action has one, `title`: M2-N, a `notification_send` headline).
 */
export function requestArgs(operation: WriteOperationKey, scope: Record<string, string>, args: Record<string, unknown>): unknown {
  if (operation === 'slack.channel.post') return { channelId: scope.channelId, text: args.text, ...(typeof args.title === 'string' ? { title: args.title } : {}) }
  // Stage 1 M4-W2 (N46): an MCP write names the server's tool its scope pinned (the request's `accountId` is the
  // connection) and the model's arguments as approved (hub/outbox-entry/gateway.ts `McpWriteArgsSchema`).
  if (operation === 'mcp.tool.call') return { tool: scope.tool, arguments: args.arguments }
  return args
}


/** Whether the row's asker is an active Admin now, as a column of a read of `outbox_actions`. */
export const ASKER_ADMIN = `EXISTS (SELECT 1 FROM members asker WHERE asker.id = outbox_actions.asked_by AND asker.kind = 'person'
  AND asker.status = 'active' AND asker.role = 'admin') AS asker_admin`

/**
 * The member a write acts for: its asker (a routine's is its creator), only while they're an active Admin (`ASKER_ADMIN`,
 * read with the claimed row). The hub sends a personal connection's write only when this is its owner, so naming no one
 * stops one whose owner was made a Member, whoever approved it and whenever; a team connection's write doesn't read it.
 */
export const actingOf = (row: { asked_by: string; asker_admin?: 0 | 1 }): { actingMemberId?: string } =>
  row.asker_admin === 1 ? { actingMemberId: row.asked_by } : {}

/**
 * What the hub is asked to check: the account generation the write was approved on and, for every Shopify operation, the
 * store it was approved for (`expect.shop`, its scope; M2-G): the hub refuses when its write app points at another store.
 * `approvedBy` is the row's `approved_by`: a connected tool's write says what let it out (`authority`).
 */
export function expectOf(operation: WriteOperationKey, accountGen: number, scope: Record<string, string>, id: string, approvedBy: string | null): WriteRequest['expect'] {
  const entry = operationEntry(operation)
  if (!entry) throw new Error(`outbox: a stored action names no operation (${id})`)
  return expectFor(entry.connector, accountGen, scope, id, approvedBy)
}

const MCP_DEF_HASH = /^[0-9a-f]{64}$/
const MCP_POLICY_REV = /^[1-9][0-9]*$/

/**
 * `expectOf` by connector, every connector named. Stage 1 M4 (N46): a connection's write pins its generation
 * (`accountGen`), tool definition hash (`scope.defHash`) and policy revision (`scope.policyRev`) together, and says what
 * let it out (decision 0033): `switch` for a row approved on the tool's switch, which the hub takes only while the tool
 * is On; `approval` for a person's OK, which it takes while On or Ask each time. A mode changed during the hold is a new
 * policy revision too, so either pin stops it.
 */
export function expectFor(connector: OperationConnector, accountGen: number, scope: Record<string, string>, id: string, approvedBy: string | null): WriteRequest['expect'] {
  switch (connector) {
    case 'slack':
      return { connectedAtMs: accountGen }
    case 'shopify':
      if (typeof scope.shop !== 'string') throw new Error(`outbox: a Shopify action with no shop in its scope (${id})`)
      return { connectedAtMs: accountGen, shop: scope.shop }
    case 'mcp': {
      if (!Number.isSafeInteger(accountGen) || accountGen < 1) {
        throw new Error(`outbox: an MCP action with no valid generation (${id})`)
      }
      if (typeof scope.defHash !== 'string' || !MCP_DEF_HASH.test(scope.defHash)) {
        throw new Error(`outbox: an MCP action with no defHash in its scope (${id})`)
      }
      if (typeof scope.policyRev !== 'string' || !MCP_POLICY_REV.test(scope.policyRev)) {
        throw new Error(`outbox: an MCP action with no policyRev in its scope (${id})`)
      }
      const policyRev = Number(scope.policyRev)
      if (!Number.isSafeInteger(policyRev) || policyRev < 1) {
        throw new Error(`outbox: an MCP action with no valid policyRev in its scope (${id})`)
      }
      if (approvedBy === null) throw new Error(`outbox: an MCP action sent with no approval (${id})`)
      return { connectedAtMs: accountGen, generation: accountGen, defHash: scope.defHash, policyRev, authority: approvedBy === SWITCH_APPROVER ? 'switch' : 'approval' }
    }
    case 'inhouse':
      throw new Error(`outbox: Inhouse's own action never goes to the hub (${id})`)
    default:
      throw new Error(`outbox: an action for an unknown connector (${connector satisfies never})`)
  }
}

/**
 * Starts the hub call synchronously (an async function runs up to its first await, so the call starts here; a
 * synchronous throw becomes its rejection) and races it against `timeoutMs`. `settled` is the call's own answer, for a
 * late result after a timeout.
 *
 * The binding's answer is copied out, then released (shared/rpc-answer.ts): an answer that carried a disposer kept the
 * call open, and the object then never went idle. An answer that isn't data (a function or a stub in it) is logged loud
 * and read as no result: `ResultSchema` then refuses it, a check for a person (`bad_result`).
 */
export function startCall(run: () => Promise<unknown>, timeoutMs: number, log: Record<string, unknown>): {
  answer: Promise<HubAnswer>; settled: Promise<HubAnswer>
} {
  const call = (async () => run())()
  const settled: Promise<HubAnswer> = call.then(value => {
    try {
      return { value: plainAnswer(value) as unknown }
    } catch (err) {
      console.error({ event: 'outbox_answer_not_data', ...log, error: safeError(err) })
      return { value: undefined as unknown }
    }
  }, (err: unknown) => {
    console.error({ event: 'outbox_send_threw', ...log, error: safeError(err) })
    return { thrown: true as const }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<{ timeout: true }>(r => { timer = setTimeout(() => r({ timeout: true }), timeoutMs) })
  const answer = Promise.race([settled, timeout]).finally(() => clearTimeout(timer))
  return { answer, settled }
}
