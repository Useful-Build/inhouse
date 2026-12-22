// The resume turn of a change in a fix started from Today, through the real deliver. Ways it can fail:
//  1. the note leaves out the counts and the re-read once the last change has its result, or an ordinary task gets them.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { fixCountedText } from '../../prompt/fix.ts'
import { ASKER, fresh, outbox, requestCtx, tagArgs, world } from '../../outbox/test-support.ts'
import { d1Chat, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import { Asks } from './asks.ts'

const db = env.DB
const SETTINGS = { model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium' as const, sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: [], webSearch: false, subagentModel: 'claude-sonnet-5-6' }

beforeEach(async () => { await world(db) })

it.each([
  ['a fix', true, `The note. ${fixCountedText('1 change done.')}`],
  ['an ordinary task', false, 'The note.'],
])("%s: the last change's resume note", (_what, fix, text) => inAgent(async h => {
  const chat = `c_${fresh('note')}`
  await d1Chat(chat, ASKER)
  const sent = await h.submit(chat, 'key-asksfix', { member: ASKER })
  if ('refused' in sent) throw new Error(JSON.stringify(sent))
  await settle()
  const r = await outbox(db, () => h.clock.now).request(requestCtx({ nowMs: h.clock.now, chatId: chat }), { operation: 'shopify.order.tag_add', args: tagArgs(1) }, { mode: 'ask_only' })
  if (r.outcome !== 'waiting') throw new Error(r.outcome)
  await db.prepare("UPDATE outbox_actions SET state = 'sent', result_json = '{\"ref\":\"vip\"}', final_at_ms = 1, report = 'later', turn_id = NULL WHERE id = ?").bind(r.action.id).run()
  if (fix) await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_asks', 'late-orders', 'p_1', ?, ?, 1)").bind(chat, ASKER).run()
  await new Asks({ sql: h.sql, scheduler: h.sched, db, core: h.core, deps: { texts: { result: () => 'The note.' }, settings: async () => SETTINGS, defaultSettings: async () => SETTINGS }, now: () => h.clock.now }).deliver(r.action.id)
  expect(h.turns().filter(t => t.chat_id === chat && t.source === 'action').map(t => t.text)).toEqual([text])
}))
