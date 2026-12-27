// WriteGateway's logic as plain functions over injected deps so the Node project tests every path
// without workerd. entry.ts is the thin WorkerEntrypoint<Env> wrapper over this.
//
// The binding (`HUB_WRITE`) is the boundary: there is no caller-supplied scope to trust. Every request is checked by
// `WriteRequestSchema` strictly at run time; an unknown operation or malformed request is refused with `sent: 'no'`.
import { z } from 'zod'
import { WRITE_OPERATIONS, type WriteRequest, type WriteResult } from '../index/contract'
import { hubError, lookupStep } from '../index/errors'
import { log } from '../index/log'
import { CONNECTION_ACCOUNT_ID, HubErrorCodeSchema, ServerToolNameSchema, WriteRequestSchema, WriteResultSchema } from '../index/schemas'
import { mcpArgsRefusal } from '../../shared/mcp-args-guard'
import { settledAnswer } from '../../shared/rpc-answer'
import { WRITE_CALL, type McpWriteInput } from '../connections/write-call'
import { WRITE_HANDLERS } from '../packs/writes'
import type { PackWriteKey } from './pack-writes'

export type WriteOperationInput = {
  accountId: string
  expect: { connectedAtMs: number; shop?: string }
  args: unknown
  /** The request's idempotency key, passed on to an operation whose mutation takes one. */
  idempotencyKey?: string
}

/**
 * A Shopify write: the operation travels with the input (the write SignIn runs every `shopify.` operation, M3-S1).
 * Typed by the pack write keys (pack-writes.ts), the core's name for the same keys.
 */
export type ShopifyWriteOperationInput = WriteOperationInput & { operation: PackWriteKey }

export type WriteGatewayDeps = {
  shopifyWrite(input: ShopifyWriteOperationInput): Promise<WriteResult>
  slackChannelPost(input: WriteOperationInput): Promise<WriteResult>
  /**
   * One MCP write through the connection's own object (connections/write-call.ts), which checks the pins against the
   * record now: the tool still confirmed `write` at its hash, the generation, the policy revision, not paused. The
   * arguments are checked first (`McpWriteArgsSchema`).
   */
  mcpToolCall(input: McpWriteInput): Promise<WriteResult>
  now?: () => number
}

/** An MCP write's arguments as the product sends them: the server's tool name and the model's arguments. */
const McpWriteArgsSchema = z.strictObject({ tool: ServerToolNameSchema, arguments: z.record(z.string(), z.unknown()) })

/** The write SignIn's method `shopifyWrite` calls when the write app is configured (entry.ts). */
export type ShopifyWriteStub = { runWrite(input: ShopifyWriteOperationInput): unknown }

/**
 * The write SignIn's `runWrite`, its answer read as plain data and released (`settledAnswer`, shared/rpc-answer.ts),
 * never passed on as is: an answer passed on carries its disposer, which keeps the call open until the caller disposes it.
 */
export async function shopifyWriteVia(stub: ShopifyWriteStub, input: ShopifyWriteOperationInput): Promise<WriteResult> {
  return (await settledAnswer(stub.runWrite(input))) as WriteResult
}

/** The connection's SignIn object method an MCP write goes through (entry.ts). */
export type ConnectionOpStub = { connectionOp(accountId: string, op: string, req: unknown, as?: string): unknown }

/** The pre-op refusals of `connectionOp` (signin/core.ts): each answered before the operation ran, so nothing was sent. */
const BEFORE_OP: ReadonlySet<string> = new Set(['invalid_args', 'not_built', 'unknown_tool', 'not_configured'])

/**
 * One MCP write through the connection's object (connections/write-call.ts `writeCallOp`), its
 * answer read as plain data and released. The op answers its WriteResult inside `ok`; a refusal the object gave before
 * the op ran sent nothing (`sent: 'no'`); anything else (a thrown op, `internal`, an answer that isn't a WriteResult) may
 * have followed a send, so it is `sent: 'unknown'` ("Needs a check"), never `no`.
 */
export async function mcpWriteVia(stub: ConnectionOpStub, input: McpWriteInput): Promise<WriteResult> {
  if (!CONNECTION_ACCOUNT_ID.test(input.accountId)) return { ok: false, error: hubError('invalid_args', 'accountId'), sent: 'no' }
  let answer: unknown
  try {
    // As the row's acting member: a personal connection's object refuses anyone but its owner before anything is sent.
    answer = await settledAnswer(stub.connectionOp(input.accountId, WRITE_CALL, { tool: input.tool, args: input.args, expect: input.expect, ...(input.requestId !== undefined ? { requestId: input.requestId } : {}) }, input.as))
  } catch {
    log('hub_internal', { accountId: input.accountId, code: 'mcp_write_threw' })
    return { ok: false, error: hubError('internal'), sent: 'unknown' }
  }
  const parsed = OpAnswerSchema.safeParse(answer)
  if (!parsed.success) {
    log('hub_internal', { accountId: input.accountId, code: 'mcp_write_answer' })
    return { ok: false, error: hubError('internal'), sent: 'unknown' }
  }
  const a = parsed.data
  if (!a.ok) return { ok: false, error: hubError(a.error.code), sent: BEFORE_OP.has(a.error.code) ? 'no' : 'unknown' }
  return a.value as WriteResult
}

const OpAnswerSchema = z.union([
  z.strictObject({ ok: z.literal(true), value: WriteResultSchema }),
  z.object({ ok: z.literal(false), error: z.object({ code: HubErrorCodeSchema }) }),
])

const isUnknownOperation = (req: unknown): boolean => {
  if (typeof req !== 'object' || req === null || Array.isArray(req)) return false
  const op = (req as Record<string, unknown>).operation
  return typeof op === 'string' && !(WRITE_OPERATIONS as readonly string[]).includes(op)
}

export async function runWriteAction(deps: WriteGatewayDeps, req: WriteRequest): Promise<WriteResult> {
  const now = deps.now ?? (() => Date.now())
  const started = now()

  const parsed = WriteRequestSchema.safeParse(req)
  if (!parsed.success) {
    const unknown = isUnknownOperation(req)
    const detail = unknown ? undefined : parsed.error.issues[0]?.path.join('.') || 'request'
    const result: WriteResult = {
      ok: false,
      error: hubError(unknown ? 'unknown_tool' : 'invalid_args', detail),
      sent: 'no',
    }
    log('hub_call', { tool: 'write_invalid', code: result.error.code, outcome: result.sent, ms: now() - started })
    return result
  }

  const { requestId, accountId, expect, operation, args, idempotencyKey, actingMemberId } = parsed.data
  let result: WriteResult
  switch (operation) {
    case 'slack.channel.post':
      result = await deps.slackChannelPost({ accountId, expect, args })
      break
    case 'mcp.tool.call': {
      // The arguments, then the pins (the schema already holds all three together for this operation); only then the
      // connection's object, which checks the pins against the record now. Each refusal here sent nothing. S-39: the raw
      // arguments meet the product's own rules here too, whatever stored the call (shared/mcp-args-guard.ts: the same
      // caps, no `__proto__`, `constructor` or `prototype` key, no direction, tag or other format character, joiners
      // only in values). Nothing is stripped: what passes goes out as it came.
      const mcpArgs = McpWriteArgsSchema.safeParse(args)
      if (!mcpArgs.success || mcpArgsRefusal((args as { arguments: Record<string, unknown> }).arguments) !== null || expect.generation === undefined || expect.defHash === undefined || expect.policyRev === undefined || expect.authority === undefined) {
        result = { ok: false, error: hubError('invalid_args', 'args'), sent: 'no' }
      } else {
        result = await deps.mcpToolCall({
          accountId, tool: mcpArgs.data.tool, args: mcpArgs.data.arguments,
          expect: { generation: expect.generation, defHash: expect.defHash, policyRev: expect.policyRev, authority: expect.authority },
          ...(actingMemberId !== undefined ? { as: actingMemberId } : {}),
          requestId,
        })
      }
      break
    }
    default:
      // Every other key is a pack's, run by its handler (hub/packs/writes.ts; the table is complete at
      // load). One hub call per item: `item` changes nothing here. The idempotency key goes on to the write core, which
      // requires it for an operation whose mutation takes one (stock and refunds, M3-S2) and ignores it elsewhere.
      result = await WRITE_HANDLERS[operation].run(deps, { operation, accountId, expect, args, ...(idempotencyKey !== undefined ? { idempotencyKey } : {}) })
  }

  log('hub_call', {
    requestId,
    accountId,
    tool: operation,
    code: result.ok ? 'ok' : result.error.code,
    outcome: result.ok ? 'sent' : result.sent,
    step: result.ok ? undefined : lookupStep(result.error),
    ms: now() - started,
  })
  return result
}
