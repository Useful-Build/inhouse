// "Always allow this tool" (an Admin's, on a connected tool's card on Needs approval) against the real outbox, the real
// dispatcher and the hub's own write entry. The card approves this use and the tool's level is set only once the use has
// settled (src/screens/chat/allow-tool.ts). Ways it could fail, written down first:
//  L1. the level set before the use has settled stops the very use just approved (a use already on its way, a read-only
//      tool, which becomes a read, or a record stored before each tool's own stamp), while the level after the send
//      leaves the use sent;
//  L2. the card offers the button where the level isn't why it asks: a script's proposal or an `approval_request` card
//      (each cards whatever the level), or to anyone but an Admin who may approve it;
//  L3. a sibling card of the same tool, approved after the level is set, is refused though the level was only loosened;
//  L4. the tool became a read (it only reads), so its other waiting cards can only fail: one stays up; one of another tool,
//      another connection, or a tool that is no read goes too; one a person approved, or going out, is taken back; a whole
//      fix loses only a step; or the card, Slack or the agent isn't told why;
//  L5. a use already approved when the tool became a read is refused by the hub and ends failed with no reason.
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
import { syncConnections } from '../db/tool-connections.ts'
import { isReadNow } from '../do/brand-agent/connections-sync.ts'
import { ACTION_WORDS, cardWords } from '../egress/action-words.ts'
import { outcomeText } from '../slack/cards.ts'
import { cardsOf } from './card.ts'
import { cardRow } from './group/read.ts'
import { cardWith, fixWorld, note, rowsOf, tag } from './group/test-support.ts'
import { nowReadsStepsText, NOW_READS_TEXT, stepNotRunText } from './words.ts'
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

// ---- the tool became a read (L4, L5) ----

type Level = 'read' | 'write' | 'ask' | 'off'
/** The hub's list as the product reads it: the notes tool, a second tool and another connection's tool of the same name. */
function hubList(levels: { notes?: Level; hidden?: 'changed' | null; other?: Level; elsewhere?: Level }, policyRev: number) {
  const conn = (slug: string, tools: unknown[]) => ({
    accountId: `mcp:${slug}`, slug, generation: NOTES.generation, policyRev, transport: 'https', path: 'none', connector: null, trusted: true, paused: false,
    state: 'live', list: { fetchedAtMs: T0, ttlMs: 60_000, complete: true }, tools, owner: null,
  })
  const t = (slug: string, name: string, mode: Level, hidden: 'changed' | null = null) => ({ name, hubName: `${slug}_${name}`, defHash: HASH, mode, hidden })
  const value = [
    conn('notes', [t('notes', 'notes_write', levels.notes ?? 'ask', levels.hidden ?? null), t('notes', 'notes_find', levels.other ?? 'ask')]),
    conn('desk', [t('desk', 'notes_write', levels.elsewhere ?? 'ask')]),
  ]
  return { listConnections: async (_s: unknown, o?: { only?: string }) => ({ ok: true, value: value.filter(c => o?.only === undefined || c.accountId === o.only) }) as never }
}
let revs = NOTES.policyRev
/** The levels as the hub holds them now, copied as every caller copies them (route 169, a turn's start, the sweep, the Tools page). */
async function copy(levels: Parameters<typeof hubList>[0], moved = true): Promise<string[]> {
  if (moved) revs += 1
  const r = await syncConnections({ db, hub: hubList(levels, revs), requestId: fresh('sync'), now: () => T0 + revs, log: () => {} })
  if (!r.ok) throw new Error(r.code)
  return r.withdrawn
}
const WITHDRAWN = ['withdrawn', 'permission_removed']
const endOf = async (id: string) => { const r = (await rowOf(db, id))!; return [r.state, r.lapsed_reason] }
/** A card for another tool or connection, asked by someone else in their own chat. */
async function askElsewhere(slug: string, tool: string): Promise<string> {
  const id = await ask()
  await db.prepare("UPDATE outbox_actions SET account_id = ?, scope_json = json_set(scope_json, '$.connection', ?, '$.tool', ?), chat_id = ?, asked_by = ? WHERE id = ?")
    .bind(`mcp:${slug}`, `mcp:${slug}`, tool, fresh('c'), ADMIN, id).run()
  return id
}
beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM tool_connection_tools'), db.prepare('DELETE FROM tool_connections')])
  revs = NOTES.policyRev
  await copy({}, false)
})

describe('a tool that became a read withdraws its waiting cards (L4)', () => {
  it("the hub refuses a change through a tool set to Always allow that only reads, so every waiting card for it goes, whoever's chat it's in", async () => {
    const [mine, theirs, script] = [await ask(), await askElsewhere('notes', 'notes_write'), await ask({ script: true })]
    expect((await copy({ notes: 'read' })).sort()).toEqual([mine, theirs, script].sort())
    for (const id of [mine, theirs, script]) expect(await endOf(id)).toEqual(WITHDRAWN)
    // Nobody can approve it after that, and nothing of it is left to send.
    expect(await port(T0 + 9).answer(AN_ADMIN, mine, { choice: 'approve', ifRev: 1 })).toMatchObject({ refused: { code: 'conflict' } })
    // The same again changes nothing.
    expect(await copy({ notes: 'read' }, false)).toEqual([])
    const lines = await db.prepare("SELECT args_json FROM audit_log WHERE action = 'action.lapsed' AND target_id = ?").bind(mine).all<{ args_json: string }>()
    expect(lines.results.map(l => JSON.parse(l.args_json))).toEqual([{ actionId: mine, reason: 'policy_changed', released: false }])
  })
  it('only the cards of that connection and that tool', async () => {
    const [other, elsewhere, gone] = [await askElsewhere('notes', 'notes_find'), await askElsewhere('desk', 'notes_write'), await ask()]
    expect(await copy({ notes: 'read' })).toEqual([gone])
    for (const id of [other, elsewhere]) expect(await endOf(id)).toEqual(['waiting', null])
  })
  it.each([['write', null], ['ask', null], ['off', null], ['read', 'changed']] as const)('a tool set to %s (hidden: %s) is no read in use: its cards stay', async (notes, hidden) => {
    const id = await ask()
    expect(await copy({ notes, hidden })).toEqual([])
    expect(await endOf(id)).toEqual(['waiting', null])
  })
  it('a card made while the level moved goes with the next copy, though nothing else changed', async () => {
    await copy({ notes: 'read' })
    const late = await ask()
    expect(await copy({ notes: 'read' }, false)).toEqual([late])
    expect(await endOf(late)).toEqual(WITHDRAWN)
  })
  it('a copy older than the one stored withdraws nothing', async () => {
    revs += 5
    await copy({}, false)
    const id = await ask()
    revs -= 3
    expect(await copy({ notes: 'read' }, false)).toEqual([])
    expect(await endOf(id)).toEqual(['waiting', null])
  })
  it('one approved between the read and the write keeps its course; one already going out does too', async () => {
    const [approved, sending] = [await ask(), await ask()]
    await port(T0 + 1).answer(AN_ADMIN, sending, { choice: 'approve', ifRev: 1 })
    await db.prepare("UPDATE outbox_actions SET state = 'sending' WHERE id = ?").bind(sending).run()
    revs += 1
    const r = await syncConnections({
      db, hub: hubList({ notes: 'read' }, revs), requestId: fresh('sync'), now: () => T0 + revs, log: () => {},
      beforeBatch: async () => { await port(T0 + 2).answer(AN_ADMIN, approved, { choice: 'approve', ifRev: 1 }) },
    })
    expect(r).toMatchObject({ ok: true, withdrawn: [] })
    expect([(await rowOf(db, approved))!.state, (await rowOf(db, sending))!.state]).toEqual(['approved', 'sending'])
  })
  it('the card, Slack and the waiting agent say why', async () => {
    const id = await ask()
    await copy({ notes: 'read' })
    const row = (await cardRow(db, id))!
    const [card] = await cardsOf(db, [row], AN_ADMIN, T0 + 9)
    expect(card).toMatchObject({ state: 'withdrawn', lapsed: NOW_READS_TEXT, can: { approve: false, deny: false, withdraw: false } })
    expect(outcomeText(card!, 'Ada', null)).toBe(NOW_READS_TEXT)
    expect(await cardWords(db, row, 'Ada', false)).toBe(`${ACTION_WORDS.withdrawn} That tool now runs without asking, so no approval is needed. If it's still right for the task, call the same tool again: it runs at once, with no card.`)
  })
  it("a switch's own change that was stopped never says so", async () => {
    const id = await ask()
    await db.prepare("UPDATE outbox_actions SET state = 'withdrawn', verdict = 'run', lapsed_reason = 'permission_removed' WHERE id = ?").bind(id).run()
    expect(cardOf((await rowOf(db, id))!, AN_ADMIN, T0 + 9).lapsed).toBeUndefined()
  })
})

describe('a whole fix with a step whose tool became a read (L4)', () => {
  beforeEach(() => fixWorld(db))
  const now = () => T0
  it('goes whole, and says the other steps are to be proposed again', async () => {
    const group = await cardWith(db, now, [tag([1]), note('one')])
    expect(await copy({ notes: 'read' })).toEqual([group.id])
    expect((await rowsOf(db, group.id)).map(r => [r.state, r.lapsed_reason])).toEqual([['withdrawn', 'policy_changed'], WITHDRAWN])
    const row = (await cardRow(db, group.id))!
    const [card] = await cardsOf(db, [row], AN_ADMIN, T0 + 9)
    expect(card).toMatchObject({ state: 'withdrawn', lapsed: nowReadsStepsText(false) })
    expect(card!.steps!.items.map(s => s.lapsed)).toEqual([stepNotRunText('policy_changed'), NOW_READS_TEXT])
    expect(await cardWords(db, row, 'Ada', false)).toContain('The tool in step 2 now runs without asking, so the whole card was withdrawn and no step ran.')
  })
  it('every step such a tool: the card says no approval is needed', async () => {
    const group = await cardWith(db, now, [note('one'), note('two')])
    await copy({ notes: 'read' })
    const row = (await cardRow(db, group.id))!
    expect((await cardsOf(db, [row], AN_ADMIN, T0 + 9))[0]!.lapsed).toBe(nowReadsStepsText(true))
    expect(await cardWords(db, row, 'Ada', false)).toContain('The tools in steps 1, 2 now run without asking')
  })
  it('one approved keeps every step', async () => {
    const group = await cardWith(db, now, [tag([1]), note('one')])
    await db.prepare("UPDATE outbox_actions SET state = 'approved' WHERE group_id = ?").bind(group.id).run()
    expect(await copy({ notes: 'read' })).toEqual([])
    expect((await rowsOf(db, group.id)).map(r => r.state)).toEqual(['approved', 'approved'])
  })
})

describe('a use already approved when its tool became a read (L5)', () => {
  /** The hub's own write call against the tool as a read, and the level the send then finds. */
  const sendAsRead = async (id: string, listed: Level, hubConnect: unknown = null) => {
    const hub = await hubCode()
    const record = { binding: { destinations: null }, generation: 7, policyRev: NOTES.policyRev + 1, paused: false, tools: [tool('read')] }
    const gateway = await hubVia(r => hub.writeCallOp({ accountId: 'mcp:notes', read: () => record, now: () => HOLD_OVER }, r))
    revs += 1
    await sendAction(id, {
      db, nowMs: HOLD_OVER, hub: gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000,
      nowReads: row => isReadNow({ DB: db, HUB_CONNECT: hubConnect ?? hubList({ notes: listed }, revs) }, row, () => {}),
    })
    return (await rowOf(db, id))!
  }
  it('the hub refuses it, and the card and the agent are told the tool runs without asking; the ones still waiting are withdrawn', async () => {
    const [id, sibling] = [await ask(), await ask()]
    await port(T0 + 1).answer(AN_ADMIN, id, { choice: 'approve', ifRev: 1 })
    const row = await sendAsRead(id, 'read')
    expect([row.state, row.error_code]).toEqual(['failed', 'unknown_tool'])
    expect(cardOf(row, AN_ADMIN, HOLD_OVER).result).toBe('It didn’t go out. This tool now runs without asking, so your Inhouse agent can use it right away.')
    expect(await cardWords(db, row, 'Ada', false)).toContain('call the same tool again')
    expect(await endOf(sibling)).toEqual(WITHDRAWN)
  })
  it.each([
    ['fails', { ok: false, error: { code: 'upstream_unavailable' } }],
    ['cannot read the connection', { ok: true, value: [{ accountId: 'mcp:notes', unreadable: 'internal' }] }],
    ['no longer names it', { ok: true, value: [] }],
  ])('an old copy that says read is never taken for the reason when the fresh read %s', async (_how, answer) => {
    await copy({ notes: 'read' })
    const id = await ask()
    await port(T0 + 1).answer(AN_ADMIN, id, { choice: 'approve', ifRev: 1 })
    const row = await sendAsRead(id, 'read', { listConnections: async () => answer })
    expect([row.state, row.error_code, row.result_json]).toEqual(['failed', 'unknown_tool', null])
  })
  it('refused for any other reason, it says only that it didn’t go out', async () => {
    const id = await ask()
    await port(T0 + 1).answer(AN_ADMIN, id, { choice: 'approve', ifRev: 1 })
    const row = await sendAsRead(id, 'off')
    expect([row.state, row.result_json, cardOf(row, AN_ADMIN, HOLD_OVER).result]).toEqual(['failed', null, 'It didn’t go out.'])
  })
})
