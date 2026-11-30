// Routes 168 and 169 (Stage 1 M4-H, N43): a connection's stored tool snapshot, and confirming its tools. Both
// `technical`; 168 allows the Inhouse team and Admins, 169 the Inhouse team alone, and each handler checks the caller
// again (the hub checks its actor too).
// - 168 answers the hub's stored snapshot: exactly the text the model reads, never a live list. When it is stale the hub
//   refreshes it first (through connectionCall, so pause, the fence and the destination rule hold) and answers what it
//   stored; a refresh that fails answers the snapshot as it was, with its stale `list`.
// - 169 confirms each tool `read`, `write` or `off` by name and the hash the reviewer saw, for the generation it read,
//   against `ifRev` (the hub's `policyRev`). The hub decides and records; a stale generation, revision or hash is 409.
//   Then one `connection.tools_confirmed` line, counts by mode, and this connection's copy is synced from the hub before
//   the answer (`refreshCopy`), so the tool rows the prompt reads are current at once; a failure there is logged only.
import { ConfirmToolsInputSchema, ConnectionIdSchema, ConnectionToolsAnswerSchema } from '../../../shared/contract/connections.ts'
import type { ConnectionToolsAnswer } from '../../../shared/contract/connections.ts'
import type { ConnectGateway, ConnectionTools } from '../../../hub/index/contract.ts'
import { apiError, apiJson } from '../../http.ts'
import { readBody, storesOf, writer } from '../../db/handler-kit.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'
import { actorOf, connectionFailure, inhouseActor, refreshCopy, scopeOf } from './kit.ts'
import type { ConnectionsCtx } from './kit.ts'

type ToolsGateway = Pick<ConnectGateway, 'listConnectionTools' | 'confirmConnectionTools'>
const gatewayOf = (c: ConnectionsCtx): ToolsGateway => c.env.HUB_CONNECT as unknown as ToolsGateway

/** The `:id` as a connection's account id, or null (404: it names nothing). */
const idOf = (c: ConnectionsCtx): string | null => {
  const parsed = ConnectionIdSchema.safeParse(c.params.id)
  return parsed.success ? parsed.data : null
}

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

/** The hub's snapshot as this API answers it. Checked: a malformed hub answer throws (500). */
export function toolsAnswerOf(t: ConnectionTools): ConnectionToolsAnswer {
  return ConnectionToolsAnswerSchema.parse({
    generation: t.generation, rev: t.policyRev,
    list: t.list === null ? null : { fetchedAt: instant(t.list.fetchedAtMs), ttlMs: t.list.ttlMs, complete: t.list.complete },
    tools: t.tools.map(x => ({
      name: x.name, hubName: x.hubName, title: x.title, description: x.description, inputSchema: x.inputSchema, defHash: x.defHash,
      mode: x.mode, confirmedHash: x.confirmedHash, hidden: x.hidden, readOnlyHint: x.readOnlyHint,
    })),
  } satisfies ConnectionToolsAnswer)
}

/** Route 168, `GET /api/tools/connections/:id/tools`: the Inhouse team and Admins. */
export async function listConnectionTools(c: ConnectionsCtx): Promise<Response> {
  const actor = actorOf(c)
  if (!actor) return apiError('forbidden')
  const id = idOf(c)
  if (!id) return apiError('not_found')
  const r = await settledAnswer(gatewayOf(c).listConnectionTools(scopeOf(c, 'tool_connections.tools'), { actor, accountId: id }))
  if (!r.ok) return connectionFailure(r.error)
  return apiJson(toolsAnswerOf(r.value))
}

/** Route 169, `PUT /api/tools/connections/:id/tools`: the Inhouse team only. */
export async function confirmConnectionTools(c: ConnectionsCtx): Promise<Response> {
  const actor = inhouseActor(c)
  if (!actor) return apiError('forbidden')
  const id = idOf(c)
  if (!id) return apiError('not_found')
  const body = await readBody(c.request, ConfirmToolsInputSchema)
  if ('error' in body) return body.error
  const { generation, ifRev, tools } = body.ok
  const r = await settledAnswer(gatewayOf(c).confirmConnectionTools(scopeOf(c, 'tool_connections.confirm'), { actor, accountId: id, generation, ifRev, tools }))
  if (!r.ok) return connectionFailure(r.error)
  const count = (mode: 'read' | 'write' | 'off') => tools.filter(t => t.mode === mode).length
  await storesOf(c).toolConnections.toolsConfirmed({ accountId: id, generation, policyRev: r.value.policyRev, read: count('read'), write: count('write'), off: count('off') }, writer(c))
  await refreshCopy(c, id, 'tool_connections.confirm')
  return apiJson({ rev: r.value.policyRev })
}
