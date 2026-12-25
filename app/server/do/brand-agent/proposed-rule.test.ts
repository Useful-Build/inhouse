// The card of a team rule the agent proposed, on the engine's real SQLite. Ways it can fail, written down first: a retried
// tool call shows the same proposal twice; new words for it show no card of their own; a card lands in a turn that ended;
// the person stops the turn and its card, or the Approve and Reject on it, go with it (the proposal waits all the same).
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { memoryStore } from '../../mcp/tools/memory/store.ts'
import { by, cp, liveTurn } from '../../testing/brand-agent/stop-kit.ts'
import { d1Chat, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import { ADMIN, ASKER, fresh, world } from '../../outbox/test-support.ts'

beforeEach(async () => { await world(env.DB) })

it('a proposed team rule goes in the open turn once per revision, and not at all once it has ended', () => inAgent(async h => {
  const chat = `c_rule_${fresh('c')}`
  await d1Chat(chat, ASKER)
  const a = await h.submit(chat, 'key-proposed-rule', { member: ASKER })
  if ('refused' in a) throw new Error(`submit refused: ${JSON.stringify(a)}`)
  await settle()
  const { turnId } = a
  const rule = { key: 'mem_AAAAAAAAAAAAAAAAAAAAAA', rev: 1, text: 'We restock on Fridays' }
  const newer = { ...rule, rev: 2, text: 'We restock on Mondays' }
  expect([h.core.rulePart(turnId, rule), h.core.rulePart(turnId, rule), h.core.rulePart(turnId, newer)]).toEqual([true, false, true])
  const parts = h.sql.exec<{ json: string }>("SELECT json FROM events WHERE turn_id = ? AND json_extract(json, '$.type') = 'part' ORDER BY seq", turnId).toArray().map(r => JSON.parse(r.json))
  expect(parts.map(p => [p.messageId, p.part])).toEqual([[`${turnId}.0`, { type: 'memory', rule }], [`${turnId}.1`, { type: 'memory', rule: newer }]])
  h.push(turnId, ev.started(), ev.success(), ev.released(null, false))
  await settle()
  expect(h.core.rulePart(turnId, { ...rule, rev: 3 })).toBe(false)
}))

it('a turn the person stopped keeps the card of a rule it had proposed, or still proposes as it lets go, and an Admin decides on each', () => inAgent(async h => {
  const store = memoryStore({ db: env.DB })
  const { turnId, chat } = await liveTurn(h)
  const propose = async (text: string) => {
    const r = await store.save({ memberId: ASKER, othersRead: false, scope: 'brand', text, chatId: chat, nowMs: h.clock.now, requestId: fresh('req') })
    if (!('saved' in r)) throw new Error(`not saved: ${JSON.stringify(r)}`)
    const rule = { key: r.saved.id, rev: r.saved.rev, text }
    expect(h.core.rulePart(turnId, rule)).toBe(true)
    return rule
  }
  const before = await propose(`We restock on Fridays ${fresh('w')}`)
  expect(h.core.stop(turnId, by)).toEqual({ ok: true })
  const after = await propose(`We restock on Mondays ${fresh('w')}`)
  h.push(turnId, ev.released(cp(2)))
  await settle()
  expect(h.turn(turnId)).toMatchObject({ state: 'ended', outcome: 'stopped' })
  // What a reload reads.
  const { results } = await env.DB.prepare("SELECT part_json FROM chat_messages WHERE turn_id = ? AND json_extract(part_json, '$.type') = 'memory' ORDER BY pos").bind(turnId).all<{ part_json: string }>()
  expect(results.map(r => JSON.parse(r.part_json))).toEqual([{ type: 'memory', rule: before }, { type: 'memory', rule: after }])
  for (const [rule, approved] of [[before, true], [after, false]] as const) {
    expect(await store.proposal(rule.key, rule.rev)).toMatchObject({ state: 'waiting' })
    expect(await store.setBrandApproved({ id: rule.key, approved, ifRev: rule.rev }, { actorId: ADMIN, nowMs: h.clock.now, requestId: fresh('req') })).toHaveProperty('ok')
    expect(await store.proposal(rule.key, rule.rev)).toMatchObject({ state: approved ? 'approved' : 'rejected' })
  }
}))
