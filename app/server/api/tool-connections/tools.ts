// Routes 168 and 169: a connection's stored tool snapshot, and confirming its tools. Both
// `baseline`; 168 allows a Member and an Admin (the Permissions tab reads it), 169 an Admin, and each handler checks the
// caller again.
// - 168 answers the hub's stored snapshot: exactly the text the model reads, never a live list. When it is stale the hub
//   refreshes it first (through connectionCall, so pause, the fence and the destination rule hold) and answers what it
//   stored; a refresh that fails answers the snapshot as it was, with its stale `list`, unless nothing was ever listed
//   whole: then it answers the failure's listed reason (`invalid` with `reason`), never an empty list.
//   With `?stored=1` it answers the snapshot as stored, at once, and `stale` says whether to ask again without it (a
//   page shows the stored one meanwhile). `?brief=1` leaves each tool's input schema out (most of a large answer's
//   bytes) and `?tool=` answers that one tool whole. Same access, same hub read, same text.
// - 169 confirms each tool `read`, `write`, `ask` or `off` by name and the hash the reviewer saw, for the generation it
//   read, against `ifRev` (the hub's `policyRev`); or, on connect, applies the defaults to every tool the page showed
//   (`defaults`: the hub's `applyConnectionDefaults` decides each mode, hub/connections/defaults.ts). The hub decides and
//   records; a stale generation, revision or hash is 409. Then one `connection.tools_confirmed` line, counts by mode as
//   the hub set them, and this connection's copy is synced from the hub before the answer (`refreshCopy`), so the tool
//   rows the prompt reads are current at once; a failure there is logged only. Each card that sync withdrew (a tool that
//   became a read) is told to its task at once.
import { ConfirmToolsInputSchema, ConnectionIdSchema, ConnectionToolsAnswerSchema, ConnectionToolsQuerySchema } from '../../../shared/contract/connections.ts'
import type { ConnectionToolsAnswer } from '../../../shared/contract/connections.ts'
import type { ConnectGateway, ConnectionTools } from '../../../hub/index/contract.ts'
import { apiError, apiJson } from '../../http.ts'
import { readBody, storesOf, writer } from '../../db/handler-kit.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'
import { actorOf, connectionFailure, readerOf, refreshCopy, scopeOf } from './kit.ts'
import type { ConnectionsCtx, WithdrawingCtx } from './kit.ts'
import { tellActionChanged } from '../actions.ts'

type ToolsGateway = Pick<ConnectGateway, 'listConnectionTools' | 'confirmConnectionTools' | 'applyConnectionDefaults'>
const gatewayOf = (c: ConnectionsCtx): ToolsGateway => c.env.HUB_CONNECT as unknown as ToolsGateway

/** The `:id` as a connection's account id, or null (404: it names nothing). */
const idOf = (c: ConnectionsCtx): string | null => {
  const parsed = ConnectionIdSchema.safeParse(c.params.id)
  return parsed.success ? parsed.data : null
}

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

/** The hub's snapshot as this API answers it (`brief`: without input schemas). Checked: a malformed hub answer throws (500). */
export function toolsAnswerOf(t: ConnectionTools, brief = false): ConnectionToolsAnswer {
  return ConnectionToolsAnswerSchema.parse({
    generation: t.generation, rev: t.policyRev,
    list: t.list === null ? null : { fetchedAt: instant(t.list.fetchedAtMs), ttlMs: t.list.ttlMs, complete: t.list.complete },
    manifest: t.manifest,
    tools: t.tools.map(x => ({
      name: x.name, hubName: x.hubName, title: x.title, description: x.description, ...(brief ? {} : { inputSchema: x.inputSchema }), defHash: x.defHash,
      mode: x.mode, confirmedHash: x.confirmedHash, hidden: x.hidden, readOnlyHint: x.readOnlyHint, class: x.class, start: x.start,
      rejectedWhy: x.rejectedWhy, added: x.added, ...(x.spends === true ? { spends: true as const } : {}), ...(x.bulk === true ? { bulk: true as const } : {}),
    })),
    notStored: t.notStored,
    ...(t.stale !== undefined ? { stale: t.stale } : {}),
  } satisfies ConnectionToolsAnswer)
}

/** Route 168, `GET /api/tools/connections/:id/tools`: Members and Admins. */
export async function listConnectionTools(c: ConnectionsCtx): Promise<Response> {
  const actor = readerOf(c)
  if (!actor) return apiError('forbidden')
  const id = idOf(c)
  if (!id) return apiError('not_found')
  const query = ConnectionToolsQuerySchema.safeParse(Object.fromEntries(new URL(c.request.url).searchParams))
  if (!query.success) return apiError('invalid')
  const { stored, brief, tool } = query.data
  const r = await settledAnswer(gatewayOf(c).listConnectionTools(scopeOf(c, 'tool_connections.tools'), { actor, accountId: id, ...(stored ? { stored: true as const } : {}), ...(tool !== undefined ? { tool } : {}) }))
  // A connection never listed whole whose last list failed is refused with that failure's listed reason.
  if (!r.ok) return connectionFailure(r.error)
  return apiJson(toolsAnswerOf(r.value, brief === '1'))
}

/**
 * Route 169's body cap. It names every tool a connection holds (up to CONNECTION_TOOLS_MAX, 500), each about 120 bytes
 * and at most about 230 (a 128-character name, its hash and a mode), so the usual 16 KiB refused any server past about
 * 130 tools: the largest body the schema takes fits under this.
 */
export const CONFIRM_TOOLS_MAX_BODY_BYTES = 128 * 1024

/** Route 169, `PUT /api/tools/connections/:id/tools`: Admins. */
export async function confirmConnectionTools(c: WithdrawingCtx): Promise<Response> {
  const actor = actorOf(c)
  if (!actor) return apiError('forbidden')
  const id = idOf(c)
  if (!id) return apiError('not_found')
  const body = await readBody(c.request, ConfirmToolsInputSchema, CONFIRM_TOOLS_MAX_BODY_BYTES)
  if ('error' in body) return body.error
  const { generation, ifRev } = body.ok
  const scope = scopeOf(c, 'tool_connections.confirm')
  let counts: { policyRev: number; read: number; write: number; ask: number; off: number }
  if ('defaults' in body.ok) {
    const r = await settledAnswer(gatewayOf(c).applyConnectionDefaults(scope, { actor, accountId: id, generation, ifRev, tools: body.ok.defaults }))
    if (!r.ok) return connectionFailure(r.error)
    counts = { ...r.value, write: 0 }
  } else {
    const tools = body.ok.tools
    const r = await settledAnswer(gatewayOf(c).confirmConnectionTools(scope, { actor, accountId: id, generation, ifRev, tools }))
    if (!r.ok) return connectionFailure(r.error)
    const count = (mode: 'read' | 'write' | 'ask' | 'off') => tools.filter(t => t.mode === mode).length
    counts = { policyRev: r.value.policyRev, read: count('read'), write: count('write'), ask: count('ask'), off: count('off') }
  }
  await storesOf(c).toolConnections.toolsConfirmed({ accountId: id, generation, ...counts }, writer(c))
  for (const card of await refreshCopy(c, id, 'tool_connections.confirm')) await tellActionChanged(c, card)
  return apiJson({ rev: counts.policyRev })
}
