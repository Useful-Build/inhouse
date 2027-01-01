// The modes the client lists against what the server resolves with no settings (what it shows is what runs),
// and which models the picker and the Models page list.
import { describe, expect, test } from 'vitest'
import { resolveModel } from '../../../server/model/catalog'
import { MODEL_CATALOG, listedModels } from './models'
import { modeSub } from '../../../shared/modes'

describe('the catalogue the Models page lists', () => {
  test('matches the server\'s catalogue: ids, labels, names, lines and default efforts, strongest first', () => {
    expect(MODEL_CATALOG.map(m => [m.id, m.label])).toEqual([['fable', 'Max'], ['opus', 'Smart'], ['sonnet', 'Fast'], ['haiku', 'Instant']])
    for (const m of MODEL_CATALOG) {
      const r = resolveModel(m.id, {})
      if ('refused' in r) throw new Error(m.id)
      expect(m).toEqual({ id: r.mode.id, label: r.mode.label, model: r.model.name, sub: modeSub(r.mode, r.model.id), effort: r.effort })
    }
  })
})

describe('listedModels', () => {
  const served = { default: 'opus', modes: MODEL_CATALOG.filter(m => m.id !== 'fable' && m.id !== 'haiku').map(m => ({ ...m, effort: 'high' as const })) }
  test('nothing read yet lists nothing', () => { expect(listedModels(null, {})).toEqual([]) })
  test('the served models with the effort the server gave, in catalogue order', () => {
    expect(listedModels(served, {}).map(m => [m.id, m.effort])).toEqual([['opus', 'high'], ['sonnet', 'high']])
  })
  test('a model that is switched off and not served stays listed (so it can be switched on); an unserved one that is not off does not', () => {
    expect(listedModels(served, { 'tm:fable:on': 'off' }).map(m => m.id)).toEqual(['fable', 'opus', 'sonnet'])
    expect(listedModels(served, { 'tm:fable:on': 'on' }).map(m => m.id)).toEqual(['opus', 'sonnet'])
  })
  test('a model the server serves that this build doesn\'t know goes last', () => {
    const extra = { id: 'new', label: 'New', model: 'New 1', sub: 'x', effort: 'low' as const }
    expect(listedModels({ default: 'opus', modes: [...served.modes, extra] }, {}).map(m => m.id)).toEqual(['opus', 'sonnet', 'new'])
  })
})
