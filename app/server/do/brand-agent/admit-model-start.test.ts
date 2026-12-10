// The turn's own models and web search switch, settled when the turn starts (`ADMIT_ONE_CALL`; the one check then keeps
// them for the turn). Ways it can go wrong, written down first:
//  1. a turn that waited (parked on a question, or queued) keeps web search, the side model or the helpers' model an
//     Admin turned off meanwhile, so its calls go through for as long as it lasts;
//  2. a model now off doesn't fall to the turn's own model (as route 29 picks it), so the turn's helpers lose their model;
//  3. with the switch off the start changes the turn's settings (the egress reads them live then, as before).
import { describe, expect, it } from 'vitest'
import type { SendTurnResult } from '../../../shared/contract/runs.ts'
import { admitModel } from './admit-model.ts'
import type { ModelAdmitAnswer, Refusal, SubmitTurn } from './ports.ts'
import { MEMBER, d1Chat, ev, fullAnswer, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import type { Harness } from '../../testing/brand-agent/core-harness.ts'
import { hashOf, partsOf } from '../../testing/brand-agent/admit-parts.ts'

const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}
const HAIKU = 'claude-haiku-5-5'
const SONNET = 'claude-sonnet-5-5'
const OPUS = 'claude-opus-5-5'

/** A person's turn on Opus as route 29 resolves it with everything on: Haiku beside it, Sonnet for its helpers, search on. */
const opusTurn = (h: Harness, chatId: string, key: string) => {
  const t: SubmitTurn = {
    chatId, by: { kind: 'person', memberId: MEMBER }, model: OPUS, pickerId: 'opus', effort: 'medium', sideModel: HAIKU,
    maxTurns: 25, webFetchDomains: null, webSearch: true, subagentModel: SONNET,
    input: { clientTurnKey: key, text: `question ${key}`, priority: 'next', model: 'opus', attachments: [] },
  }
  return h.core.submitTurn(t)
}

/** Runs a turn to a question: its checkpoint leaves the chat waiting. */
const park = (h: Harness, turnId: string) => {
  h.push(turnId, ev.started(), ev.text('asking'), ev.deferred(), ev.checkpoint(2, 'u2', 1), ev.success())
  h.push(turnId, ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
}
const qid = (turnId: string) => `q_${turnId.slice(2)}`

/** The one check as the egress asks it before a count: the token, the model and the search switch, no money. */
const check = (h: Harness, turnId: string, model: string, searches: boolean): Promise<ModelAdmitAnswer> =>
  admitModel(partsOf(h), { tokenHash: hashOf(h, turnId), callId: 'c1', model, searches, call: { kind: 'check' } })

const settings = (h: Harness, turnId: string) =>
  h.sql.exec<{ side_model: string; subagent_model: string | null; web_search: string | null }>(
    'SELECT side_model, subagent_model, web_search FROM turns WHERE turn_id = ?', turnId).one()

describe('settled at the start (failures 1 and 2)', () => {
  it('web search, Haiku and Sonnet turned off while the turn waits on a question: the resumed turn\'s calls get 400 and 403', () => {
    const brand = { webSearch: true }
    return inAgent(async h => {
      await d1Chat('c-park', MEMBER)
      const a = ok(await opusTurn(h, 'c-park', 'key-park01'))
      await settle()
      // Before: all three were on, and the turn may use them.
      expect(settings(h, a.turnId)).toEqual({ side_model: HAIKU, subagent_model: SONNET, web_search: 'on' })
      expect(await check(h, a.turnId, HAIKU, true)).toMatchObject({ count: true })
      expect(await check(h, a.turnId, SONNET, false)).toMatchObject({ count: true })
      park(h, a.turnId)
      await settle()
      // An Admin turns them off while the chat waits on the question.
      brand.webSearch = false
      h.modelsOff.add('haiku')
      h.modelsOff.add('sonnet')
      const r = ok(await h.core.resumeDeferred('c-park', 'allow', qid(a.turnId)))
      await settle()
      expect(h.turn(r.turnId).state).toBe('live')
      // Off for the resumed turn: each falls to the turn's own model, and its search is off, on its row and its grant.
      expect(settings(h, r.turnId)).toEqual({ side_model: OPUS, subagent_model: OPUS, web_search: null })
      expect(h.core.checkRunToken(hashOf(h, r.turnId), 'model')).toMatchObject({ model: OPUS, sideModel: OPUS, subagentModel: OPUS })
      expect(await check(h, r.turnId, OPUS, true)).toEqual({ searchOff: true })
      expect(await check(h, r.turnId, HAIKU, false)).toEqual({ wrongModel: true })
      expect(await check(h, r.turnId, SONNET, false)).toEqual({ wrongModel: true })
      expect(await check(h, r.turnId, OPUS, false)).toMatchObject({ count: true })
      // The runner is told too: no search for the resumed turn, its side model the turn's own.
      const start = h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as Record<string, unknown>).find(s => s.runId === r.turnId)!
      expect(start).not.toHaveProperty('webSearch')
      expect(start.sideModel).toBe(OPUS)
    }, { webSearchOn: async () => brand.webSearch })
  })

  it('a queued turn: turned on again before it starts, it starts with them on (the start reads them, nothing else)', () => {
    const brand = { webSearch: false }
    return inAgent(async h => {
      const a = ok(await opusTurn(h, 'c-q1', 'key-q00001'))
      await settle()
      expect(settings(h, a.turnId)).toEqual({ side_model: HAIKU, subagent_model: SONNET, web_search: null })
      // The next turn in the chat waits behind the live one; search is turned on before it starts.
      const b = ok(await opusTurn(h, 'c-q1', 'key-q00002'))
      expect(b.position).toBe('queued')
      brand.webSearch = true
      h.push(a.turnId, ...fullAnswer('done', 2))
      await settle()
      expect(h.turn(b.turnId).state).toBe('live')
      expect(settings(h, b.turnId)).toEqual({ side_model: HAIKU, subagent_model: SONNET, web_search: 'on' })
      expect(await check(h, b.turnId, OPUS, true)).toMatchObject({ count: true })
    }, { webSearchOn: async () => brand.webSearch })
  })

  it('the settings read failing leaves the turn starting (the watchdog requeues it), as the model read does', () => inAgent(async h => {
    const a = ok(await opusTurn(h, 'c-fail', 'key-fail01'))
    await settle()
    expect(h.turn(a.turnId).state).toBe('starting')
    expect(h.sql.exec('SELECT 1 FROM run_tokens WHERE turn_id = ?', a.turnId).toArray()).toEqual([])
  }, { webSearchOn: async () => { throw new Error('settings read failed') } }))
})

describe('with the switch off (failure 3)', () => {
  it('the turn keeps what it was sent with: the egress reads the switches live on each call, as before', () => {
    const brand = { webSearch: false }
    return inAgent(async h => {
      h.core.admitOneCall = false
      h.modelsOff.add('haiku')
      const a = ok(await opusTurn(h, 'c-off', 'key-off001'))
      await settle()
      expect(h.turn(a.turnId).state).toBe('live')
      expect(settings(h, a.turnId)).toEqual({ side_model: HAIKU, subagent_model: SONNET, web_search: 'on' })
    }, { webSearchOn: async () => brand.webSearch })
  })
})
