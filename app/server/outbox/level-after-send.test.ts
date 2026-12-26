// "Always allow this tool" (an Admin's, on a connected tool's card on Needs approval) against the real outbox, the real
// dispatcher and the hub's own write entry. The card approves this use and the tool's level is set only once the use has
// settled (src/screens/chat/allow-tool.ts). Ways it could fail, written down first:
//  L1. the level set before the use has settled stops the very use just approved (a use already on its way, a read-only
//      tool, which becomes a read, or a record stored before each tool's own stamp), while the level after the send
//      leaves the use sent;
//  L2. the card offers the button where the level isn't why it asks: a script's proposal or an `approval_request` card
//      (each cards whatever the level), or to anyone but an Admin who may approve it;
//  L3. a sibling card of the same tool, approved after the level is set, is refused though the level was only loosened.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { WriteGateway, WriteResult } from '../../hub/index/contract.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import { membersApproveSetting } from '../permissions/test-support.ts'
import { cardOf } from './card.ts'
import type { Viewer } from './card.ts'
import { sendAction } from './dispatch.ts'
import { outboxFacts } from './facts.ts'
import { openOutbox } from './store.ts'
import { ADMIN, ASKER, HUB_FACTS, fresh, notices, requestCtx, rowOf, world } from './test-support.ts'

declare global {
  var __INHOUSE_HUB_TEST__: boolean
}
globalThis.__INHOUSE_HUB_TEST__ = false

const db = env.DB
const T0 = 1_800_000_000_000
const HOLD_OVER = T0 + 20_000
const HASH = 'b'.repeat(64)
const NOTES: ConnectionWriteTools = {
  accountId: 'mcp:notes', label: 'Notes desk', generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
  writeTools: [{ name: 'notes_write', mode: 'ask', hubName: 'notes_notes_write', defHash: HASH, description: 'Add a note.', inputSchema: { type: 'object' } }],
}
const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }
const port = (now: number) => openOutbox({
  db, requestId: fresh('lv'), now: () => now, turnLive: async () => true, schedule: async () => {},
  facts: outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => [NOTES] }),
})
/** A member's write to the notes tool, the way it came; its card's id. */
async function ask(o: { mode?: 'tool' | 'ask_only'; script?: boolean } = {}): Promise<string> {
  const r = await port(T0).request(
    requestCtx({ nowMs: T0 }),
    { operation: 'mcp.tool.call', args: { connection: 'mcp:notes', tool: 'notes_write', arguments: { text: fresh('n') } } },
    { mode: o.mode ?? 'tool', ...(o.script ? { script: true } : {}) },
  )
  if (r.outcome !== 'waiting') throw new Error(`no card: ${JSON.stringify(r)}`)
  return r.action.id
}

/** The hub's write entry (gateway.ts) and the connection's write op (write-call.ts), as the hub runs them. */
interface HubCode {
  runWriteAction(deps: Record<string, unknown>, req: unknown): Promise<WriteResult>
  mcpWriteVia(stub: { connectionOp(accountId: string, op: string, req: unknown): unknown }, input: unknown): Promise<WriteResult>
  writeCallOp(ctx: unknown, req: unknown): Promise<unknown>
  confirmed(record: unknown, req: unknown, manifest: null): { ok: true; record: Record<string, unknown> } | { ok: false }
  withRevs(prev: unknown, next: unknown): Record<string, unknown>
  preparedRecord(p: unknown): Record<string, unknown>
}
const hubCode = async (): Promise<HubCode> => {
  const files = ['../../hub/outbox-entry/gateway.ts', '../../hub/connections/write-call.ts', '../../hub/connections/snapshot.ts', '../../hub/connections/record.ts']
  return Object.assign({}, ...(await Promise.all(files.map(f => import(/* @vite-ignore */ f) as Promise<Record<string, unknown>>)))) as unknown as HubCode
}
/** The hub's write entry; each MCP write reaches `write` (what the connection's object would be asked). */
async function hubVia(write: (req: { tool: string; expect: Record<string, unknown> }) => Promise<unknown>): Promise<WriteGateway> {
  const hub = await hubCode()
  return {
    runAction: req => hub.runWriteAction({
      shopifyWrite: async () => { throw new Error('no Shopify write here') },
      slackChannelPost: async () => { throw new Error('no Slack post here') },
      mcpToolCall: (input: unknown) => hub.mcpWriteVia({ connectionOp: (_a, _op, r) => write(r as { tool: string; expect: Record<string, unknown> }) }, input),
    }, req),
  }
}
const send = async (id: string, hub: WriteGateway) => {
  await sendAction(id, { db, nowMs: HOLD_OVER, hub, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })
  return (await rowOf(db, id))!
}
const tool = (mode: string) => ({ name: 'notes_write', hubName: 'notes_notes_write', mode, defHash: HASH })

beforeEach(async () => {
  await world(db)
  await membersApproveSetting(db, null)
})

describe('the level waits for the approved use to go out (L1)', () => {
  it('approved and sent before any level: the use goes at the revision the card was made at, the one the hub holds until a level moves it', async () => {
    const id = await ask()
    expect(await port(T0 + 1).answer(AN_ADMIN, id, { choice: 'approve', ifRev: 1 })).toMatchObject({ action: { state: 'approved' } })
    const reached: { tool: string; expect: Record<string, unknown> }[] = []
    const row = await send(id, await hubVia(async r => { reached.push(r); return { ok: true, value: { ok: true, value: { ref: 'n1' } } } }))
    expect(reached.map(r => [r.tool, r.expect.policyRev, r.expect.authority])).toEqual([['notes_write', NOTES.policyRev, 'approval']])
    expect([row.state, row.error_code]).toEqual(['sent', null])
  })
  it('the level set in the hold instead (a route 169 confirm moves the revision): the hub refuses the very use just approved', async () => {
    const id = await ask()
    await port(T0 + 1).answer(AN_ADMIN, id, { choice: 'approve', ifRev: 1 })
    const hub = await hubCode()
    // A record stored before each tool's own stamp: any newer revision stops an older pin.
    const record = { binding: { destinations: null }, generation: 7, policyRev: NOTES.policyRev + 1, paused: false, tools: [tool('write')] }
    const row = await send(id, await hubVia(r => hub.writeCallOp({ accountId: 'mcp:notes', read: () => record, now: () => HOLD_OVER }, r)))
    expect([row.state, row.error_code]).toEqual(['failed', 'definition_changed'])
  })
})

describe('the other waiting cards of the tool (L3)', () => {
  /** The connection as the hub stores it, the notes tool on Needs approval at the revision the cards are made at. */
  const stored = (hub: HubCode) => hub.withRevs(undefined, {
    ...hub.preparedRecord({
      slug: 'notes', memberId: ADMIN, nowMs: T0, after: null,
      input: { transport: 'https', path: 'none', destinations: { mcp: 'https://notes.example.com/mcp', metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }, settings: {} },
    }),
    generation: NOTES.generation, policyRev: NOTES.policyRev, state: 'live', listed: true,
    list: { fetchedAtMs: T0, ttlMs: 3_600_000, complete: true },
    tools: [{ ...tool('ask'), title: null, description: 'Add a note.', inputSchema: { type: 'object' }, readOnlyHint: false, confirmedHash: HASH, confirmedGen: NOTES.generation, hidden: null }],
  })
  it.each([['write', 'sent', null], ['off', 'failed', 'unknown_tool']] as const)('one card sent, then the tool set to %s: the next card approved ends %s', async (level, state, code) => {
    const hub = await hubCode()
    let record = stored(hub)
    const reached: string[] = []
    const gateway = await hubVia(r => hub.writeCallOp({
      accountId: 'mcp:notes', read: () => record, now: () => HOLD_OVER,
      call: async (q: { tool: string }) => { reached.push(q.tool); return { ok: true, value: { kind: 'write', result: { content: [] } } } },
    }, r))
    const [first, sibling] = [await ask(), await ask()]
    await port(T0 + 1).answer(AN_ADMIN, first, { choice: 'approve', ifRev: 1 })
    expect((await send(first, gateway)).state).toBe('sent')
    const set = hub.confirmed(record, { generation: NOTES.generation, ifRev: NOTES.policyRev, tools: [{ name: 'notes_write', defHash: HASH, mode: level }] }, null)
    if (!set.ok) throw new Error('the level was refused')
    record = hub.withRevs(record, set.record)
    expect(record.policyRev).toBe(NOTES.policyRev + 1)
    await port(T0 + 2).answer(AN_ADMIN, sibling, { choice: 'approve', ifRev: 1 })
    const row = await send(sibling, gateway)
    expect([row.state, row.error_code]).toEqual([state, code])
    expect(reached).toHaveLength(state === 'sent' ? 2 : 1)
  })
})

describe('where the card offers it (L2)', () => {
  const levelOf = async (id: string, viewer: Viewer = AN_ADMIN) => { const row = (await rowOf(db, id))!; return cardOf(row, viewer, T0 + 1).levelTool }
  it('a call asked only because the tool is on Needs approval: for an Admin who may approve it, never for the asker', async () => {
    const id = await ask()
    expect(await levelOf(id)).toEqual({ name: 'notes_write', defHash: HASH })
    expect(await levelOf(id, { memberId: ASKER, role: 'member' as const })).toBeUndefined()
  })
  it("a script's proposal and an approval_request card, which card whatever the level: never", async () => {
    expect(await levelOf(await ask({ script: true }))).toBeUndefined()
    expect(await levelOf(await ask({ mode: 'ask_only' }))).toBeUndefined()
  })
})

describe("Activity's plain words for a connected tool's call", () => {
  const cardNow = async (id: string) => cardOf((await rowOf(db, id))!, AN_ADMIN, HOLD_OVER + 1)
  const sentWith = async (value: Record<string, unknown>) => {
    const id = await ask()
    await port(T0 + 1).answer(AN_ADMIN, id, { choice: 'approve', ifRev: 1 })
    await send(id, await hubVia(async () => ({ ok: true, value: { ok: true, value } })))
    return cardNow(id)
  }
  it("says the tool's name in words, never its id, in the card's title and its plain words", async () => {
    const card = await cardNow(await ask())
    expect(card.title).toBe('Notes write in Notes desk')
    expect(card.plain).toEqual({ title: 'Write in Notes desk', reads: false })
  })
  it('a sent call says it went, or that the tool answered with an error, never the ref with its id', async () => {
    const ran = await sentWith({ ref: 'notes_notes_write ran' })
    expect([ran.result, ran.plain?.result, ran.toolError]).toEqual(['Sent.', 'Sent.', undefined])
    const failed = await sentWith({ ref: 'notes_notes_write answered with an error', isError: true })
    const words = "It didn't work. Notes desk answered with an error."
    expect([failed.result, failed.plain?.result, failed.toolError, failed.state]).toEqual([words, words, true, 'sent'])
  })
})
