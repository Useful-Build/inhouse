// The card of a team rule the agent proposed, on the engine's real SQLite. Ways it can fail, written down first: a retried
// tool call shows the same proposal twice; new words for it show no card of their own; a card lands in a turn that ended.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { d1Chat, ev, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import { ASKER, fresh, world } from '../../outbox/test-support.ts'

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
