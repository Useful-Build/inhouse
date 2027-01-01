// The start's model check against the brand's real settings rows in D1 (#159 round 1, high 2a): the same rule route 29
// applies. Expected values are literals. Ways it can fail: a model switched off, unpriced or unknown reads as usable, or
// a priced model that's on reads as off; a waiting turn's helper on a former model id reads as unknown, so the start moves
// it to the turn's own, dearer model.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { openStores } from '../../db/stores.ts'
import { CATALOG } from '../../model/catalog.ts'
import { resetUsage, setSetting } from '../../usage/test-fixtures.ts'
import { modelUsable, recheckIds } from './model-check.ts'

const stores = openStores(env)
beforeEach(async () => { await resetUsage(null) })

describe('modelUsable over D1 settings', () => {
  it('a priced model that is on → true; switched off → false', async () => {
    expect((await modelUsable(stores)(['sonnet']))[0]).toBe(true)
    await setSetting('tm:sonnet:on', 'off')
    expect((await modelUsable(stores)(['sonnet']))[0]).toBe(false)
    expect((await modelUsable(stores)(['opus']))[0]).toBe(true)
  })

  it('one read answers for several ids, in order', async () => {
    await setSetting('tm:haiku:on', 'off')
    expect(await modelUsable(stores)(['sonnet', 'haiku', 'nope'])).toEqual([true, false, false])
  })

  it('an unpriced model → false; an unknown id → false', async () => {
    const unpriced = CATALOG.map(m => (m.id === 'sonnet' ? { ...m, price: null } : m))
    expect((await modelUsable(stores, unpriced)(['sonnet']))[0]).toBe(false)
    expect((await modelUsable(stores)(['nope']))[0]).toBe(false)
  })

  it('Smart off leaves Max on, though both run Opus; the cheapest mode counts as cheaper only on a weaker model', async () => {
    await setSetting('tm:opus:on', 'off')
    expect(await modelUsable(stores)(['fable', 'opus'])).toEqual([true, false])
    const cheaper = async () => modelUsable(stores)([{ cheaperThan: 'claude-opus-5-6' }, { cheaperThan: 'claude-haiku-5-5' }])
    expect(await cheaper()).toEqual([true, false])
    await setSetting('tm:haiku:model', 'fable')
    expect(await cheaper()).toEqual([false, false])
    await setSetting('tm:haiku:model', null)
    await setSetting('tm:haiku:on', 'off')
    expect(await cheaper()).toEqual([false, false])
  })
})

describe('the other models a start checks again', () => {
  it('a former id checks as its entry, an unknown one as off', () => {
    const turn = { turn_id: 't', model: 'claude-opus-5-5', side_model: 'claude-haiku-5-5', subagent_model: 'claude-sonnet-5-5' }
    expect(recheckIds(turn)).toEqual(['haiku', 'sonnet'])
    expect(recheckIds({ ...turn, subagent_model: 'claude-sonnet-4-5' })).toEqual(['haiku', 'unknown:claude-sonnet-4-5'])
  })
})
