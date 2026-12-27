// One request id from the chat turn to the send: the action keeps the id of the request that asked, and its send, often
// after a person's OK, goes to the hub and writes its lines under it.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { lastLineId } from '../db/test-support.ts'
import { sendAction } from './dispatch.ts'
import { ASKER, fakeHub, notices, outbox, requestCtx, rowOf, tagArgs, world } from './test-support.ts'

const db = env.DB
const T0 = 1_800_000_000_000

beforeEach(async () => {
  await world(db)
})

/** A card asked for by one request and approved, under the port's next id. */
async function approved(): Promise<string> {
  const r = await outbox(db, () => T0).request(requestCtx({ nowMs: T0 }), { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'tool' })
  if (r.outcome !== 'waiting') throw new Error(`expected a card, got ${r.outcome}`)
  const done = await outbox(db, () => T0).answer({ memberId: ASKER, role: 'member' }, r.action.id, { choice: 'once', ifRev: r.action.rev })
  if (!('action' in done)) throw new Error(`answer refused: ${done.refused.code}`)
  return r.action.id
}

/** Sends it past its hold under the send's own id: what the hub got, and the ids on the lines the send wrote. */
async function send(id: string) {
  const mark = await lastLineId(db)
  const hub = fakeHub(db, () => 'ok')
  const sent = await sendAction(id, { db, nowMs: T0 + 20_000, hub: hub.gateway, notify: notices().notify, requestId: 'outbox-send-own', again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })
  expect(sent).toMatchObject({ kind: 'sent' })
  const lines = await db.prepare('SELECT DISTINCT req_id FROM audit_log WHERE id > ? AND target_id = ?').bind(mark, id).all<{ req_id: string }>()
  return { hub: hub.calls[0]!.req.requestId, lines: lines.results.map(l => l.req_id) }
}

describe('one request id from the turn to the send', () => {
  it("the hub and the send's lines carry the id of the request that asked, not the approval's or one of the send's", async () => {
    const id = await approved()
    const asked = (await rowOf(db, id))!.request_id!
    expect(asked).toMatch(/^req_/)
    expect(await send(id)).toEqual({ hub: asked, lines: [asked] })
  })

  it("a row from before the id was kept is sent under the send's own", async () => {
    const id = await approved()
    await db.prepare('UPDATE outbox_actions SET request_id = NULL WHERE id = ?').bind(id).run()
    expect(await send(id)).toEqual({ hub: 'outbox-send-own', lines: ['outbox-send-own'] })
  })
})
