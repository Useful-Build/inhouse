// What the turn that tells the agent an action's result runs on, when the mode changed since the asking turn. Ways it can
// fail, written first: it runs on what the mode is now; it is looked up by its model, so a mode sharing that model answers
// for it; it keeps a model the catalogue no longer has, which nothing can price.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { world } from '../../outbox/test-support.ts'
import { inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import { SETTINGS, asked, asksOf, db, finish, liveTurn, results, settled } from '../../testing/brand-agent/stop-kit.ts'

beforeEach(async () => { await world(db) })

describe('an action answered after Max moved from Fable 5.2 to Opus 5.6', () => {
  it.each([
    ['claude-fable-5-2', { model: 'claude-fable-5-2', effort: 'high' }],
    ['claude-gone-1-0', { model: 'claude-opus-5-6', effort: 'xhigh' }],
  ])('asked on %s: the result goes in as Max, on the model and effort it can finish with', (model, want) => inAgent(async h => {
    const { turnId, chat } = await liveTurn(h)
    const id = await asked(h, turnId, chat)
    await finish(h, turnId, 2)
    h.sql.exec("UPDATE turns SET model = ?, picker_id = 'fable', effort = 'high' WHERE turn_id = ?", model, turnId)
    await settled(id)
    const settings = vi.fn(async () => ({ ...SETTINGS, model: 'claude-opus-5-6', pickerId: 'fable', effort: 'xhigh' as const }))
    await asksOf(h, db, settings).deliver(id)
    await settle()
    expect(settings).toHaveBeenCalledWith('fable')
    expect(results(h, chat)).toEqual([expect.objectContaining({ ...want, picker_id: 'fable', side_model: 'claude-haiku-5-5' })])
  }))
})
