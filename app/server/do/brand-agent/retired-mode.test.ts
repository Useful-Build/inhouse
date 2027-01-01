// Work stored on the mode that is gone (Instant, on Haiku): it starts on the brand's default. Ways it can go wrong, written
// down first:
//  1. a queued message, an answered question or a claimed routine slot fails `model_off`, or starts on Haiku;
//  2. the move changes the stored request, so the caller's next try of the same send is `key_reused` (a routine's slot then
//     alerts on every tick);
//  3. the turn keeps a part of the old mode (its effort, its side model), or a turn sent without helpers gets some;
//  4. no model usable, or the settings unread, strands or wrongly ends the turn;
//  5. a turn on a mode that is still here, with Haiku beside it, is moved too.
import { describe, expect, it } from 'vitest'
import { END_KIND, submitOf } from '../../routines/render.ts'
import { DEFAULT_SETTINGS, MEMBER, d1Chat, ev, fullAnswer, inAgent, ok, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import type { SubmitTurn } from './ports.ts'
import { internalSubmit } from './task-ops.ts'

const HAIKU = 'claude-haiku-5-5'
const ON_DEFAULT = { model: 'claude-opus-5-6', picker_id: 'opus', effort: 'medium', side_model: 'claude-sonnet-5-6' }

/** A person's turn as route 29 stored it while Instant was there. */
const instantTurn = (chatId: string, key: string): SubmitTurn => ({
  chatId, by: { kind: 'person', memberId: MEMBER }, model: HAIKU, pickerId: 'haiku', effort: 'low', sideModel: HAIKU, maxTurns: 25, webFetchDomains: [], subagentModel: HAIKU,
  input: { clientTurnKey: key, text: `question ${key}`, priority: 'next', model: 'haiku', attachments: [] },
})
/** A stored turn as the version before left it: on Instant. */
const storedOnInstant = (h: Harness, turnId: string) =>
  h.sql.exec("UPDATE turns SET model = ?, picker_id = 'haiku', effort = 'low', side_model = ?, subagent_model = ? WHERE turn_id = ?", HAIKU, HAIKU, HAIKU, turnId)

describe('work stored on the mode that is gone', () => {
  it('a queued message starts on the default, whole, and the same send again is still the same turn (failures 1 to 3)', () => inAgent(async h => {
    const a = ok(await h.submit('c1', 'key-first01'))
    await settle()
    const b = ok(await h.core.submitTurn(instantTurn('c1', 'key-queued1')))
    expect(h.turn(b.turnId)).toMatchObject({ state: 'queued', picker_id: 'haiku' })
    const asked = h.turn(b.turnId).payload_hash
    h.push(a.turnId, ...fullAnswer('done', 2))
    await settle()
    expect(h.turn(b.turnId)).toMatchObject({ state: 'live', ...ON_DEFAULT, subagent_model: 'claude-sonnet-5-6', payload_hash: asked })
    expect(h.pool.calls.filter(c => c.method === 'place').at(-1)!.args[0]).toMatchObject({ runId: b.turnId, model: 'claude-opus-5-6', effort: 'medium', sideModel: 'claude-sonnet-5-6' })
    expect(h.events(b.runId).find(e => e.type === 'turn.started' && e.turnId === b.turnId)).toMatchObject({ model: 'opus' })
    expect(ok(await h.core.submitTurn(instantTurn('c1', 'key-queued1'))).turnId).toBe(b.turnId)
  }))

  it('an answered question carries on on the default (failure 1)', () => inAgent(async h => {
    await d1Chat('c-ask', MEMBER)
    const a = ok(await h.submit('c-ask', 'key-ask0001'))
    await settle()
    h.push(a.turnId, ev.started(), ev.text('asking'), ev.deferred(), ev.checkpoint(2, 'u2', 1), ev.success())
    h.push(a.turnId, ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
    await settle()
    storedOnInstant(h, a.turnId)
    const r = ok(await h.core.resumeDeferred('c-ask', 'allow', `q_${a.turnId.slice(2)}`))
    await settle()
    expect(h.turn(r.turnId)).toMatchObject({ state: 'live', ...ON_DEFAULT })
  }))

  it('a claimed routine slot runs on the default, and the tick sending it again finds its turn, never key_reused (failures 1 and 2)', () => inAgent(async h => {
    await d1Chat('rc-instant', 'm_system')
    const slot = {
      slot_key: 'now|routine-x|1', chat_id: 'rc-instant', client_key: 'rs_instant0001', prompt_text: 'Check the store.',
      submit_json: JSON.stringify({ model: HAIKU, pickerId: 'haiku', effort: 'low', sideModel: HAIKU, maxTurns: 25, webFetchDomains: null, priority: 'next' }),
    }
    const first = ok(await internalSubmit(h.core, h.sql, h.registry, submitOf(slot)))
    await settle()
    // No helpers were asked for, so it has none.
    expect(h.turn(first.turnId)).toMatchObject({ state: 'live', ...ON_DEFAULT, subagent_model: null })
    expect(ok(await internalSubmit(h.core, h.sql, h.registry, submitOf(slot))).turnId).toBe(first.turnId)
    expect(h.turns()).toHaveLength(1)
  }, { handlers: { [END_KIND]: async () => ({ done: true }) } }))

  it('no model usable: failed model_off; the settings unread: still starting, for the watchdog to try again (failure 4)', async () => {
    await inAgent(async h => {
      const a = ok(await h.core.submitTurn(instantTurn('c1', 'key-none001')))
      await settle()
      expect(h.turn(a.turnId)).toMatchObject({ state: 'ended', outcome: 'failed', failure: 'model_off' })
      expect(h.placed()).toEqual([])
    }, { defaultSettings: async () => ({ refused: { code: 'forbidden' } }) })
    await inAgent(async h => {
      const a = ok(await h.core.submitTurn(instantTurn('c1', 'key-unread1')))
      await settle()
      expect(h.turn(a.turnId)).toMatchObject({ state: 'starting', picker_id: 'haiku' })
    }, { defaultSettings: async () => { throw new Error('settings read failed') } })
  })

  it('a waiting turn on Smart with Haiku beside it keeps both (failure 5)', () => inAgent(async h => {
    const a = ok(await h.core.submitTurn({ ...instantTurn('c1', 'key-beside1'), ...DEFAULT_SETTINGS, sideModel: HAIKU, model: 'claude-opus-5-5' }))
    await settle()
    expect(h.turn(a.turnId)).toMatchObject({ state: 'live', model: 'claude-opus-5-5', picker_id: 'opus', side_model: HAIKU })
  }))
})
