// A connected write's tool links (hub write.ts `links`) on the send path: recorded for the chat that asked, never stored
// with the row. Ways it can fail, written first:
//  1. the links are recorded after the row says `sent`, so the turn waiting on it can write one before it is a link;
//  2. they are stored in `result_json`, which a card, an export and a resume turn read;
//  3. a record that fails fails the send, or sends the call again;
//  4. a write whose answer carries none, or a tool's own error, records something.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { WriteGateway, WriteResult } from '../../hub/index/contract.ts'
import type { ConnectionWriteTools } from '../do/brand-agent/write-tools.ts'
import type { ToolLinkStore } from '../egress/tool-links.ts'
import { sendAction } from './dispatch.ts'
import { outboxFacts } from './facts.ts'
import { outcomeOf } from './hub-call.ts'
import { openOutbox } from './store.ts'
import { ADMIN, HUB_FACTS, fresh, notices, requestCtx, rowOf, world } from './test-support.ts'

declare global {
  var __INHOUSE_HUB_TEST__: boolean
}
globalThis.__INHOUSE_HUB_TEST__ = false

const db = env.DB
const T0 = 1_800_000_000_000
const HOLD_OVER = T0 + 20_000
const LINK = 'https://linear.app/acme/issue/ENG-12/late-orders'
const NOTES: ConnectionWriteTools = {
  accountId: 'mcp:notes', label: 'Notes desk', generation: 7, policyRev: 3, paused: false, live: true, trusted: true,
  writeTools: [{ name: 'notes_write', mode: 'ask', hubName: 'notes_notes_write', defHash: 'b'.repeat(64), description: 'Add a note.', inputSchema: { type: 'object' } }],
}
const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }
const port = (now: number) => openOutbox({
  db, requestId: fresh('tl'), now: () => now, schedule: async () => {},
  facts: outboxFacts({ db, hubAccounts: async () => HUB_FACTS, connections: async () => [NOTES] }),
})

/** An approved write to the notes tool, past its hold; its id. */
async function approved(): Promise<string> {
  const r = await port(T0).request(
    requestCtx({ nowMs: T0, asker: AN_ADMIN }),
    { operation: 'mcp.tool.call', args: { connection: 'mcp:notes', tool: 'notes_write', arguments: { text: fresh('n') } } },
    { mode: 'tool' },
  )
  if (r.outcome !== 'waiting') throw new Error(`no card: ${JSON.stringify(r)}`)
  const done = await port(T0 + 10).answer(AN_ADMIN, r.action.id, { choice: 'approve', ifRev: r.action.rev })
  expect(done).toMatchObject({ action: { state: 'approved' } })
  return r.action.id
}
/** The hub answering every write with `value`, counting its calls. */
const answering = (value: Extract<WriteResult, { ok: true }>['value']) => {
  const hub: { calls: number; gateway: WriteGateway } = { calls: 0, gateway: { runAction: async () => (hub.calls++, { ok: true as const, value }) } }
  return hub
}
const send = (id: string, gateway: WriteGateway, toolLinks?: Pick<ToolLinkStore, 'record'>) =>
  sendAction(id, { db, nowMs: HOLD_OVER, hub: gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000, ...(toolLinks ? { toolLinks } : {}) })

beforeEach(async () => {
  await world(db)
})

describe('a sent write\'s tool links', () => {
  it('the hub\'s answer keeps its links apart from the ref and the result; a list past its bounds is no result the dispatcher trusts', () => {
    expect(outcomeOf({ value: { ok: true, value: { ref: 'x ran', result: 'done', links: [LINK] } } })).toEqual({ kind: 'sent', ref: 'x ran', result: 'done', links: [LINK] })
    expect(outcomeOf({ value: { ok: true, value: { ref: 'x ran', links: Array.from({ length: 65 }, (_, i) => `${LINK}/${i}`) } } })).toEqual({ kind: 'needs_check', why: 'bad_result' })
    expect(outcomeOf({ value: { ok: true, value: { ref: 'x ran', links: [`https://linear.app/${'a'.repeat(2048)}`] } } })).toEqual({ kind: 'needs_check', why: 'bad_result' })
  })

  it('are recorded for the chat that asked, before the row says sent, and never stored with it (failures 1, 2)', async () => {
    const id = await approved()
    const seen: { chatId: string; accountId: string; links: readonly string[]; state: string }[] = []
    const record: ToolLinkStore['record'] = async (chatId, accountId, links) => {
      seen.push({ chatId, accountId, links, state: (await rowOf(db, id))!.state })
      return { recorded: links.length, refused: 0 }
    }
    const hub = answering({ ref: 'notes_notes_write ran', result: `{"url":"${LINK}"}`, links: [LINK] })
    expect(await send(id, hub.gateway, { record })).toMatchObject({ kind: 'sent' })
    const row = (await rowOf(db, id))!
    expect(seen).toEqual([{ chatId: row.chat_id, accountId: 'mcp:notes', links: [LINK], state: 'sending' }])
    expect(row.state).toBe('sent')
    expect(JSON.parse(row.result_json!)).toEqual({ ref: 'notes_notes_write ran', result: `{"url":"${LINK}"}` })
  })

  it('a record that fails never fails the send: the row is sent once, with its result (failure 3)', async () => {
    const id = await approved()
    const hub = answering({ ref: 'notes_notes_write ran', result: 'done', links: [LINK] })
    expect(await send(id, hub.gateway, { record: async () => { throw new Error('d1 down') } })).toMatchObject({ kind: 'sent' })
    expect(hub.calls).toBe(1)
    expect(await rowOf(db, id)).toMatchObject({ state: 'sent', result_json: JSON.stringify({ ref: 'notes_notes_write ran', result: 'done' }) })
  })

  it('an answer with no links records nothing, and no store at all sends as before (failure 4)', async () => {
    let asked = 0
    const record: ToolLinkStore['record'] = async () => (asked++, { recorded: 0, refused: 0 })
    const plain = await approved()
    expect(await send(plain, answering({ ref: 'notes_notes_write ran', result: 'done' }).gateway, { record })).toMatchObject({ kind: 'sent' })
    const failed = await approved()
    expect(await send(failed, answering({ ref: 'notes_notes_write answered with an error', result: 'Folder is locked.', isError: true }).gateway, { record })).toMatchObject({ kind: 'sent', toolError: true })
    expect(asked).toBe(0)
    const bare = await approved()
    expect(await send(bare, answering({ ref: 'notes_notes_write ran', links: [LINK] }).gateway)).toMatchObject({ kind: 'sent' })
    expect((await rowOf(db, bare))!.result_json).toBe(JSON.stringify({ ref: 'notes_notes_write ran' }))
  })
})
