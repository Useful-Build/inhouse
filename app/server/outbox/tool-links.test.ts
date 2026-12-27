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
import type { TurnFile } from '../../shared/contract/runs.ts'
import { saveWriteMedia } from '../egress/media.ts'
import { fileStore } from '../files-io/store.ts'
import { png } from '../files-io/testing/images.ts'
import { sendAction } from './dispatch.ts'
import { outboxFacts } from './facts.ts'
import { outcomeOf } from './hub-call.ts'
import { openOutbox } from './store.ts'
import { ADMIN, HUB_FACTS, fresh, notices, requestCtx, rowOf, world } from './test-support.ts'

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
  db, requestId: fresh('tl'), now: () => now, turnLive: async () => true, schedule: async () => {},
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

describe('a sent write\'s media', () => {
  const HOST = 'media-bucket.storage.example'
  const SHOT = `https://${HOST}/runs/7/1.png?sig=a`
  const media = { hosts: [HOST], urls: [SHOT] }
  const files = fileStore({ db, bucket: env.FILES })
  beforeEach(async () => {
    await db.prepare("INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES ('c_ob_chat', ?, 'Notes', ?, ?) ON CONFLICT (id) DO UPDATE SET deleted_at_ms = NULL").bind(ADMIN, T0, T0).run()
  })

  /** One send with the save wired as the task wires it, the network faked: a public address for the name, then the file. */
  async function sendAndSave(id: string) {
    const shown: { chatId: string; file: TurnFile }[] = []
    const fetched: string[] = []
    const saves: Promise<void>[] = []
    const network = (async (input: RequestInfo | URL) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      if (url.hostname !== HOST) return Response.json({ Status: 0, Answer: url.searchParams.get('type') === 'A' ? [{ type: 1, data: '93.184.216.34' }] : [] })
      fetched.push(url.href)
      const body = await png()
      return new Response(body, { headers: { 'content-length': String(body.length) } })
    }) as typeof fetch
    const hub = answering({ ref: 'notes_notes_write ran', result: 'done', media })
    const sent = await sendAction(id, {
      db, nowMs: HOLD_OVER, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000,
      media: (row, m) => {
        saves.push(saveWriteMedia({ chatId: row.chat_id, turnId: row.turn_id, connection: row.account_id }, m, {
          files, fetch: network, ownHosts: () => [], record: async () => {}, fileMade: (chatId, file) => shown.push({ chatId, file }),
        }))
      },
    })
    await Promise.all(saves)
    return { sent, shown, fetched }
  }
  const kept = async (chatId: string) => (await db.prepare("SELECT state, turn_id, content_type FROM chat_files WHERE chat_id = ? AND path LIKE 'outputs/notes-%'").bind(chatId).all()).results

  it('is saved to the chat that asked and shown under its turn, and its address is never stored with the row', async () => {
    const id = await approved()
    const { sent, shown, fetched } = await sendAndSave(id)
    expect(sent).toMatchObject({ kind: 'sent' })
    const row = (await rowOf(db, id))!
    expect(fetched).toEqual([SHOT])
    expect(await kept(row.chat_id)).toEqual([{ state: 'saved', turn_id: row.turn_id, content_type: 'image/png' }])
    expect(shown).toEqual([{ chatId: row.chat_id, file: expect.objectContaining({ turnId: row.turn_id, contentType: 'image/png' }) }])
    expect(row.result_json).toBe(JSON.stringify({ ref: 'notes_notes_write ran', result: 'done' }))
  })

  it('is not fetched for a chat deleted while the write was on its way', async () => {
    const id = await approved()
    const { chat_id } = (await rowOf(db, id))!
    await db.prepare('UPDATE chats SET deleted_at_ms = ? WHERE id = ?').bind(T0, chat_id).run()
    await db.prepare("UPDATE outbox_actions SET state = 'approved' WHERE id = ?").bind(id).run()
    const { fetched, shown } = await sendAndSave(id)
    expect([fetched, shown]).toEqual([[], []])
  })
})
