// One MCP write from the outbox: what the WriteGateway (outbox-entry/gateway.ts) runs for
// `mcp.tool.call`, inside the connection's own SignIn object, through `connectionOp` (hooks.ts `objectOps`).
//
// - The product names the connection (the request's `accountId`, `mcp:<slug>`), the server's tool name and the pins it
//   was approved under: the connection's `generation`, the tool's `defHash` and the connection's `policyRev`. None came
//   from the model (egress/actions.ts sets them from the hub's own `listWriteTools`). The `defHash` is carried, not
//   compared: an approval follows the tool, not its text (decision 0033 as amended on 2026-12-10), so a server's update
//   during the hold doesn't refuse it.
// - Before anything leaves: the tool must be a confirmed write tool of this record now, On for a `switch` send and On or
//   Ask each time for an `approval` one, and the pins must hold (a trust flip, a pause, a settings change, a new confirm
//   or mode of this tool, a confirm that no longer holds or a new generation during the hold all stop it, `sent: 'no'`;
//   a change to another tool of the connection doesn't: record.ts `pinHolds`).
// - Then snapshot.ts `callFresh` (a stale list is listed again first; a list is never a write) and so connectionCall:
//   the fence, pause, the destination rule and drift.ts's last check on every hop, and write.ts's `writeTool`: exactly
//   one `tools/call` POST, never retried, never resent after a restart. `sent: 'no'` only when no `tools/call` left.
// - The answer is write.ts's `writeResultOf`: a ref of our own (`"<hubName> ran"`, or `"<hubName> answered with an
//   error"` when the tool said so) and the server's text parts, capped.
// The answer travels inside `ok(...)` (an object op answers a HubResult); outbox-entry/entry.ts unwraps it, and reads
// anything else (a thrown op, an `err` from the object's guard) as `sent: 'unknown'`, since it can't know.
import { z } from 'zod'
import type { HubResult, WriteResult } from '../index/contract'
import { hubError, ok } from '../index/errors'
import { DEF_HASH, RequestIdSchema, ServerToolNameSchema } from '../index/schemas'
import type { ObjectOpContext } from './hooks'
import { callable, callFresh } from './snapshot'
import type { WriteExpect } from './call'
import { judgedAs } from './defaults'
import { writeModeRefusal } from './drift'
import { loadManifests } from '../connectors/mcp/manifests/index'
import { writeResultOf } from './write'
import { pinHolds } from './record'

/** The object operation's name (hooks.ts `objectOps`). */
export const WRITE_CALL = 'writeCall'

/** What the WriteGateway passes on for one MCP write (gateway.ts `mcpToolCall`). */
export type McpWriteInput = {
  accountId: string
  tool: string
  args: Record<string, unknown>
  expect: WriteExpect
  /** The row's acting member (WriteRequest `actingMemberId`): a personal connection's write goes out for its owner only. */
  as?: string
  /** The write's request id (WriteRequest `requestId`), for the call's span. */
  requestId?: string
}

export const WriteCallSchema = z.strictObject({
  tool: ServerToolNameSchema,
  args: z.record(z.string(), z.unknown()),
  expect: z.strictObject({ generation: z.int().min(1), defHash: z.string().regex(DEF_HASH), policyRev: z.int().min(1), authority: z.enum(['switch', 'approval']) }),
  requestId: RequestIdSchema.optional(),
})

const refused = (code: Parameters<typeof hubError>[0], detail?: string): HubResult<WriteResult> => ok({ ok: false, error: hubError(code, detail), sent: 'no' })

/** Inside the connection's object: one write, or why it didn't go (module header). */
export async function writeCallOp(ctx: ObjectOpContext, raw: unknown): Promise<HubResult<WriteResult>> {
  const parsed = WriteCallSchema.safeParse(raw)
  if (!parsed.success) return refused('invalid_args', 'req')
  const { tool: name, args, expect, requestId } = parsed.data
  const r = judgedAs(ctx.read(), await loadManifests())
  if (!r) return refused('not_configured')
  if (r.paused) return refused('paused')
  const tool = r.tools.find(t => t.name === name)
  if (!tool) return refused('unknown_tool')
  // What let it out against the tool's mode now: `switch` only while On, `approval` while On or Ask each time.
  const mode = writeModeRefusal(tool.mode, expect.authority)
  if (mode !== null) return refused(mode)
  // The pins before any request (a refresh's list included): a write approved under another generation or policy never
  // reaches the server, not even as a list.
  if (expect.generation !== r.generation || !pinHolds(r, name, expect.policyRev) || !callable(tool, 'write')) {
    return refused('definition_changed')
  }
  const res = await callFresh(ctx, { kind: 'write', tool: name, args, expect, ...(ctx.as !== undefined ? { as: ctx.as } : {}), ...(requestId !== undefined ? { requestId } : {}) })
  return ok(writeResultOf(tool.hubName, res))
}
