// The MCP write call and confirmed write-tool listing (Stage 1 M4-W1, N46): fills `connectionHooks.write`,
// `methodHooks.listWriteTools` and `objectOps.writeTools` in connections/hooks.ts.
//
// - `writeTool`: runs after connectionCall's start check, credential fetch, destination check and `beforeCall` (drift.ts),
//   re-checks the pins against the record, and calls `ctx.send()` at most once. No retry, no auth replay, no
//   `requestState` follow-up, no resend after a restart. `sent: 'no'` only when no `tools/call` POST left the hub; every
//   non-clean outcome after the POST left is `sent: 'unknown'`. A legacy (2025-11-25) write starts its own session
//   (`sdkCallTool` with `mode: 'write', session: null`).
// - `writeResultOf`: maps a `CallResult` to a `WriteResult` with a safe ref (`"<hubName> ran"`, never the upstream body).
// - `listWriteToolsMethod` / `writeToolsOp`: reads every confirmed `write` tool of every live, unpaused connection from
//   its stored snapshot (never calls upstream). Tolerates missing or broken connections without failing the list (N35).
//
// Protocol rules: MCP 2026-07-28 (streamable-http, server/tools, basic/patterns/mrtr) and 2025-11-25 (session management),
// via @modelcontextprotocol/client 2.4.0 behind connectors/mcp/sdk.ts (N36).
import { z } from 'zod'
import type { HubResult, WriteResult, WriteToolInfo } from '../index/contract'
import { err, hubError, ok } from '../index/errors'
import { log } from '../index/log'
import { WriteToolInfoSchema } from '../index/schemas'
import { settledAnswer } from '../../shared/rpc-answer'
import type { CallResult } from './call'
import type { MethodHookContext, ObjectOpContext, WriteContext } from './hooks'
import type { ConnectionRecord } from './record'
import { callable } from './snapshot'

/** Object operation name registered under `objectOps` in hooks.ts. */
export const WRITE_TOOLS = 'writeTools'

const WriteToolListSchema = z.array(WriteToolInfoSchema)

/**
 * The `connectionHooks.write` hook (N46): one `tools/call` POST, never retried.
 * When called through `connectionCall`, `call.ts` (`startRefusal`) and `driftBeforeCall` have already checked `record`;
 * the pre-checks here guard direct callers only. Any unexpected throw from `ctx.send()` is logged with a fixed code and
 * returned as `sent: 'unknown'`.
 */
export async function writeTool(ctx: WriteContext): Promise<CallResult> {
  const { record: r, request: req } = ctx
  if (r.paused) return { ok: false, error: hubError('paused'), sent: 'no' }
  if (r.state !== 'live') return { ok: false, error: hubError('not_configured'), sent: 'no' }
  if (req.expect.generation !== r.generation || req.expect.policyRev !== r.policyRev) {
    return { ok: false, error: hubError('definition_changed'), sent: 'no' }
  }
  const tool = r.tools.find(t => t.name === req.tool)
  if (!tool || tool.mode !== 'write') return { ok: false, error: hubError('unknown_tool'), sent: 'no' }
  if (!callable(r, tool, 'write') || tool.defHash !== req.expect.defHash) {
    return { ok: false, error: hubError('definition_changed'), sent: 'no' }
  }
  try {
    return await ctx.send()
  } catch {
    log('hub_internal', { accountId: r.accountId, code: 'write_send_threw' })
    return { ok: false, error: hubError('internal'), sent: 'unknown' }
  }
}

/**
 * Converts a `connectionCall` write outcome into a `WriteResult` (N46): `ref` is `"<hubName> ran"`, never anything from
 * the server's result.
 */
export function writeResultOf(hubName: string, call: CallResult): WriteResult {
  if (!call.ok) return { ok: false, error: call.error, sent: call.sent }
  if (call.value.kind !== 'write') return { ok: false, error: hubError('internal'), sent: 'unknown' }
  return { ok: true, value: { ref: `${hubName} ran` } }
}

/** Confirmed, unhidden `write` tools of one live, unpaused connection, from its stored snapshot (never calls upstream). */
export function writeToolsOf(r: ConnectionRecord): WriteToolInfo[] {
  if (!r.listed || r.paused || r.state !== 'live') return []
  const out: WriteToolInfo[] = []
  for (const t of r.tools) {
    if (!callable(r, t, 'write')) continue
    out.push({
      accountId: r.accountId,
      name: t.name,
      hubName: t.hubName,
      description: t.description,
      inputSchema: structuredClone(t.inputSchema),
      defHash: t.defHash,
      generation: r.generation,
      policyRev: r.policyRev,
      trusted: r.trusted,
    })
  }
  return out
}

/** Object op (`objectOps.writeTools`): returns this connection's confirmed write tools from its stored snapshot. */
export async function writeToolsOp(ctx: ObjectOpContext): Promise<HubResult<WriteToolInfo[]>> {
  const r = ctx.read()
  if (!r) return err('unknown_tool')
  return ok(writeToolsOf(r))
}

/**
 * Gateway hook (`methodHooks.listWriteTools`, N46): every confirmed `write` tool across all live, unpaused connections.
 * Never calls upstream; skips missing or broken connections without failing the list (N35).
 */
export async function listWriteToolsMethod(ctx: MethodHookContext): Promise<HubResult<WriteToolInfo[]>> {
  const listed = await settledAnswer(ctx.deps.index().indexList())
  if (!listed.ok) return listed
  const readOne = async (accountId: string): Promise<WriteToolInfo[]> => {
    try {
      const answer = await settledAnswer(ctx.deps.object(accountId).connectionOp(accountId, WRITE_TOOLS, {}))
      if (!answer.ok) {
        if (answer.error.code !== 'unknown_tool' && answer.error.code !== 'not_configured') {
          log('hub_internal', { accountId, code: `write_tools_${answer.error.code}` })
        }
        return []
      }
      const parsed = WriteToolListSchema.safeParse(answer.value)
      if (!parsed.success) {
        log('hub_internal', { accountId, code: 'write_tools_answer' })
        return []
      }
      return parsed.data
    } catch {
      log('hub_internal', { accountId, code: 'write_tools_internal' })
      return []
    }
  }
  const perConnection = await Promise.all(listed.value.map(e => readOne(e.accountId)))
  return ok(perConnection.flat())
}
