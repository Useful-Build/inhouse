// The hub's word on the connected tools' writes, read inside BrandAgent: the runner's egress holds
// no hub binding but ReadGateway (the P5 import boundary), so the `actions` route asks the object
// (`BrandAgentRpc.writeTools`), as it does for the accounts (hub-accounts.ts).
//
// ConnectGateway.listWriteTools answers every confirmed write tool (On or Ask each time) of every live, unpaused connection
// now, from the hub's stored snapshot (never a live list), each with its mode and the connection's `generation`,
// `policyRev` and trust. A tool's mode is required: an answer without it (a hub from before modes) reads as unreadable,
// so every MCP write is refused rather than guessed On. That answer
// is the only source of a write's connection, tool, `defHash`, generation and policy revision: the product never
// takes any of them from a request. The connection's name (`label`) is the one thing read from D1's copy
// (`tool_connections.name`, the name an Admin typed, our words): display only, never an input to a decision.
// An answer that can't be read answers nothing (logged with a fixed code): every MCP write is then refused. An answer the
// hub marked `partial` (it skipped a connection it couldn't read now) is short of that connection's writes for now, and
// says so; so does one that can't be read, which is short of every connection's.
import { z } from 'zod'
import type { CallerScope, ConnectGateway } from '../../../hub/index/contract.ts'
import { all, stmt } from '../../db/sql.ts'
import type { ConnectionFacts, ConnectionWriteToolFacts } from '../../permissions/types.ts'
import { safeError } from '../../safe-error.ts'
import { CONNECTION_TOOLS_MAX, TOOL_TEXT_MAX } from '../../../shared/contract/connections.ts'
import { SPEND_MAKES } from '../../../shared/spend.ts'
import { settledAnswer } from '../../../shared/rpc-answer.ts'

/** One confirmed write tool as the `actions` server lists it: its facts, plus the confirmed text and schema it shows. */
export type ListedWriteTool = ConnectionWriteToolFacts & { description: string; inputSchema: Record<string, unknown> }
/** A connection with its listed write tools: what `resolve` reads (`ConnectionFacts`) and what the listing shows. */
export type ConnectionWriteTools = Omit<ConnectionFacts, 'writeTools'> & { writeTools: readonly ListedWriteTool[] }
/** The hub's write list by connection; `partial` when it is short of a connection the hub couldn't read now. */
export type HubWriteTools = { connections: ConnectionWriteTools[]; partial?: true }

/**
 * The most write tools one answer can name: every tool of a brand's 20 connections (the hub's `CONNECTION_CAPS.perBrand`).
 * An answer past it reads as unreadable, so it must never be under what the hub can hold.
 */
export const WRITE_TOOLS_ANSWER_MAX = 20 * CONNECTION_TOOLS_MAX

// The hub's WriteToolInfo (hub/index/schemas.ts `WriteToolInfoSchema`), written out: no hub import here.
const WriteToolsAnswer = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    value: z.array(z.object({
      accountId: z.string().regex(/^mcp:[a-z][a-z0-9]{1,23}$/),
      name: z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),
      hubName: z.string().regex(/^[a-z][a-z0-9_]{0,49}$/),
      description: z.string().max(TOOL_TEXT_MAX.description),
      inputSchema: z.record(z.string(), z.unknown()),
      defHash: z.string().regex(/^[0-9a-f]{64}$/),
      generation: z.int().min(1),
      policyRev: z.int().min(1),
      trusted: z.boolean(),
      mode: z.enum(['write', 'ask']),
      reads: z.literal(true).optional(),
      spends: z.object({ makes: z.enum(SPEND_MAKES), quotedBy: z.string().regex(/^[a-z][a-z0-9_]{0,49}$/).optional(), money: z.literal(true).optional(), billed: z.literal(true).optional(), maybe: z.literal(true).optional() }).optional(),
      reviewed: z.literal(true).optional(),
      bulk: z.literal(true).optional(),
      uncounted: z.literal(true).optional(),
      calls: z.object({
        by: z.string().max(128), inside: z.string().max(128), does: z.record(z.string(), z.string().max(60)), minor: z.record(z.string(), z.string().max(128)),
        ofCharge: z.array(z.string().max(128)), digits: z.record(z.string(), z.int().min(0).max(4)),
      }).optional(),
    })).max(WRITE_TOOLS_ANSWER_MAX),
    partial: z.literal(true).optional(),
  }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
])

type WriteToolsDeps = {
  connect: Pick<ConnectGateway, 'listWriteTools'>; db: D1Database; requestId: string; log(e: Record<string, unknown>): void
  /** The run's acting member (routines/acting.ts): the hub lists their personal connections' writes, no one else's. Null: none. */
  actingMemberId: string | null
  /** One connection's tools only (`mcp:<slug>`): what a call by a tool's name needs, with no other connection waited on. */
  only?: string
}

/** The hub's confirmed write tools now, by connection (module header); none, and short, when its answer can't be read. */
export async function hubWriteTools(d: WriteToolsDeps): Promise<HubWriteTools> {
  return (await readHubWriteTools(d)) ?? { connections: [], partial: true }
}

/** hubWriteTools, with an answer that can't be read as null (logged), so a copy of it can keep its last good one. */
export async function readHubWriteTools(d: WriteToolsDeps): Promise<HubWriteTools | null> {
  const scope: CallerScope = { kind: 'server', job: 'actions.write_tools', requestId: d.requestId, ...(d.actingMemberId !== null ? { actingMemberId: d.actingMemberId } : {}) }
  let raw: unknown
  try {
    raw = await settledAnswer(d.connect.listWriteTools(scope, ...(d.only !== undefined ? [{ only: d.only }] : [])))
  } catch (err) {
    d.log({ event: 'actions_write_tools_unreadable', why: 'threw', error: safeError(err) })
    return null
  }
  const parsed = WriteToolsAnswer.safeParse(raw)
  if (!parsed.success || !parsed.data.ok) {
    d.log({ event: 'actions_write_tools_unreadable', why: parsed.success ? 'hub_error' : 'malformed' })
    return null
  }
  const tools = parsed.data.value
  const partial = parsed.data.partial === true ? { partial: true as const } : {}
  const ids = [...new Set(tools.map(t => t.accountId))]
  if (ids.length === 0) return { connections: [], ...partial }
  const names = await all<{ account_id: string; name: string }>(d.db, stmt(
    `SELECT account_id, name FROM tool_connections WHERE account_id IN (${ids.map(() => '?').join(', ')})`, ...ids,
  ))
  const out: ConnectionWriteTools[] = []
  for (const id of ids) {
    const mine = tools.filter(t => t.accountId === id)
    const first = mine[0]!
    // One connection, one generation, policy and trust: an answer that mixes them is one the hub didn't give whole.
    if (mine.some(t => t.generation !== first.generation || t.policyRev !== first.policyRev || t.trusted !== first.trusted)) {
      d.log({ event: 'actions_write_tools_unreadable', why: 'mixed', accountId: id })
      continue
    }
    out.push({
      accountId: id,
      label: names.find(n => n.account_id === id)?.name ?? id.slice('mcp:'.length),
      generation: first.generation,
      policyRev: first.policyRev,
      // listWriteTools answers only live, unpaused connections (hub/connections/write.ts `writeToolsOf`).
      paused: false,
      live: true,
      trusted: first.trusted,
      writeTools: mine.map(t => ({ name: t.name, mode: t.mode, hubName: t.hubName, defHash: t.defHash, description: t.description, inputSchema: t.inputSchema, ...(t.reads === true ? { reads: true as const } : {}), ...(t.spends !== undefined ? { spends: t.spends } : {}), ...(t.reviewed === true ? { reviewed: true as const } : {}), ...(t.bulk === true ? { bulk: true as const } : {}), ...(t.uncounted === true ? { uncounted: true as const } : {}), ...(t.calls !== undefined ? { calls: t.calls } : {}) })),
    })
  }
  return { connections: out, ...partial }
}
