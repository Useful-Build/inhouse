// The model catalogue and `resolveModel` (p3-design 4.9). Expected values are literals here. Ways it can fail, written
// down first:
//  1. a model switched off (`tm:<id>:on` = 'off') or unpriced still runs; or one that's on (missing key, 'on') is refused;
//  2. an unknown picker id is anything but `invalid`;
//  3. the effort ignores the brand's label, or a label maps to the wrong effort;
//  4. the background model is Haiku when Haiku is off or unpriced (it must fall back to the turn's model);
//  5. a turn that started on a former id has no entry or ceiling to finish with, or a new turn can still start on one;
//  6. a mode runs on, or thinks as, another than it ships with or an Admin gave it; a value nobody knows or that has no
//     price is run, or refuses a mode that could run on its own model.
import { describe, expect, it } from 'vitest'
import { MODES } from '../../shared/modes.ts'
import { CATALOG, TURN_CEILING_MICRO, modelByApiId, resolveModel, weakerModel } from './catalog.ts'
import type { CatalogModel, Price } from './catalog.ts'

const price: Price = { tiers: [{ uptoInputTokens: null, input: 1, output: 1, cacheWrite5m: 1, cacheWrite1h: 1, cacheRead: 1 }], fastModeMultiplier: null, geoMultipliers: {}, webSearchPerUse: 1 }
const priced: CatalogModel[] = CATALOG.map(m => ({ ...m, price }))
const resolve = (id: string, settings: Record<string, string | boolean | null> = {}, catalog: CatalogModel[] = priced) => resolveModel(id, settings, catalog)
const OFF = { refused: { code: 'forbidden', reason: 'model_off' } }

describe('the catalogue', () => {
  it('prices every model, so each one runs while it is on (W3 filled the prices)', () => {
    for (const m of CATALOG) expect(resolveModel(m.id, {}), m.id).toMatchObject({ mode: { id: m.id } })
  })
})

describe('former model ids (failure 5)', () => {
  it.each([['claude-opus-5-5', 'opus'], ['claude-sonnet-5-5', 'sonnet']])('%s belongs to the %s entry and has the same ceiling', (former, id) => {
    const entry = CATALOG.find(m => m.id === id)!
    expect(modelByApiId(former)).toBe(entry)
    expect(modelByApiId(entry.apiId)).toBe(entry)
    expect(TURN_CEILING_MICRO[former]).toBe(TURN_CEILING_MICRO[entry.apiId])
  })
  it('no new turn starts on one, and an id the catalogue never had has no entry', () => {
    const former = CATALOG.flatMap(m => m.formerApiIds ?? [])
    expect(former).toHaveLength(2)
    for (const m of CATALOG) for (const f of former) {
      expect(resolve(m.id, { [`tm:${m.id}:model`]: m.id })).toMatchObject({ model: { apiId: m.apiId } })
      expect(m.apiId).not.toBe(f)
      expect(resolve(f)).toEqual({ refused: { code: 'invalid' } })
    }
    for (const id of ['claude-sonnet-4-5', 'claude-sonnet-5-5x', '', undefined, null]) expect(modelByApiId(id)).toBeUndefined()
  })
})

describe('resolveModel (failures 1-4)', () => {
  it('on unless tm:<id>:on is exactly off', () => {
    expect(resolve('sonnet')).toMatchObject({ model: { id: 'sonnet' } })
    expect(resolve('sonnet', { 'tm:sonnet:on': 'on' })).toMatchObject({ model: { id: 'sonnet' } })
    expect(resolve('sonnet', { 'tm:sonnet:on': 'off' })).toEqual(OFF)
    expect(resolve('sonnet', { 'tm:opus:on': 'off' })).toMatchObject({ model: { id: 'sonnet' } })
  })
  it('refuses an unpriced model and an unknown id', () => {
    expect(resolve('opus', {}, priced.map(m => (m.id === 'opus' ? { ...m, price: null } : m)))).toEqual(OFF)
    for (const id of ['gpt', '', 'Sonnet', 'claude-sonnet-5-6']) expect(resolve(id), id).toEqual({ refused: { code: 'invalid' } })
  })
  it("uses the brand's effort label, else the default", () => {
    expect(resolve('fable')).toMatchObject({ effort: 'xhigh' })
    const cases: [string, string][] = [['Low', 'low'], ['Medium', 'medium'], ['High', 'high'], ['Extra high', 'xhigh'], ['Highest', 'max']]
    for (const [label, effort] of cases) expect(resolve('haiku', { 'tm:haiku:effort': label }), label).toMatchObject({ effort })
    expect(resolve('haiku', { 'tm:haiku:effort': 'Turbo' })).toMatchObject({ effort: 'low' })
    expect(resolve('haiku', { 'tm:sonnet:effort': 'Highest' })).toMatchObject({ effort: 'low' })
  })
  it('sends background calls to Haiku when it is on and priced, else to the turn model', () => {
    expect(resolve('opus')).toMatchObject({ sideApiId: 'claude-haiku-5-5' })
    expect(resolve('opus', { 'tm:haiku:on': 'off' })).toMatchObject({ sideApiId: 'claude-opus-5-6' })
    expect(resolve('opus', {}, priced.map(m => (m.id === 'haiku' ? { ...m, price: null } : m)))).toMatchObject({ sideApiId: 'claude-opus-5-6' })
  })
})

describe('a mode and its model (failure 6)', () => {
  const ran = (id: string, settings: Record<string, string | boolean | null> = {}, catalog?: CatalogModel[]) => {
    const r = catalog ? resolve(id, settings, catalog) : resolveModel(id, settings)
    return 'refused' in r ? r : [r.mode.label, r.model.apiId, r.effort]
  }
  it('as they ship: Max on Opus at Extra high, Smart on Opus at Medium, Fast on Sonnet at Medium, Instant on Haiku at Low', () => {
    expect(MODES.map(m => ran(m.id))).toEqual([
      ['Max', 'claude-opus-5-6', 'xhigh'], ['Smart', 'claude-opus-5-6', 'medium'], ['Fast', 'claude-sonnet-5-6', 'medium'], ['Instant', 'claude-haiku-5-5', 'low'],
    ])
  })
  it('each mode runs on each model an Admin gives it, at its own effort and under that model\'s ceiling; the others keep theirs', () => {
    const api = { fable: 'claude-fable-5-2', opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5' }
    for (const m of MODES) for (const [key, apiId] of Object.entries(api)) {
      const settings = { [`tm:${m.id}:model`]: key }
      expect(ran(m.id, settings), `${m.label} on ${key}`).toEqual([m.label, apiId, m.effort])
      expect(TURN_CEILING_MICRO[apiId]).toBeGreaterThan(0)
      for (const other of MODES) if (other !== m) expect(ran(other.id, settings)).toEqual(ran(other.id))
    }
  })
  it('a value that is no model, or one with no price, leaves the mode on its own model', () => {
    for (const v of ['gone', 'claude-fable-5-2', 'Fable 5.2', '', null, true]) expect(ran('fable', { 'tm:fable:model': v }), String(v)).toEqual(['Max', 'claude-opus-5-6', 'xhigh'])
    const noFable = priced.map(m => (m.id === 'fable' ? { ...m, price: null } : m))
    expect(ran('fable', { 'tm:fable:model': 'fable' }, noFable)).toEqual(['Max', 'claude-opus-5-6', 'xhigh'])
  })
  it('its own model unpriced: refused, unless an Admin gave it one that has a price', () => {
    const noOpus = priced.map(m => (m.id === 'opus' ? { ...m, price: null } : m))
    expect(ran('fable', {}, noOpus)).toEqual(OFF)
    expect(ran('fable', { 'tm:fable:model': 'fable' }, noOpus)).toEqual(['Max', 'claude-fable-5-2', 'xhigh'])
  })
  it('a mode that is off is refused whatever its model, and one on the same model still runs', () => {
    for (const key of ['fable', 'opus']) expect(ran('fable', { 'tm:fable:on': 'off', 'tm:fable:model': key })).toEqual(OFF)
    expect(ran('opus', { 'tm:fable:on': 'off' })).toEqual(['Smart', 'claude-opus-5-6', 'medium'])
    expect(ran('fable', { 'tm:opus:on': 'off' })).toEqual(['Max', 'claude-opus-5-6', 'xhigh'])
  })
  it('an effort the brand saved stays, on the new model too', () => {
    expect(ran('fable', { 'tm:fable:effort': 'High' })).toEqual(['Max', 'claude-opus-5-6', 'high'])
    expect(ran('fable', { 'tm:fable:effort': 'High', 'tm:fable:model': 'sonnet' })).toEqual(['Max', 'claude-sonnet-5-6', 'high'])
  })
  it('weakerModel goes by the model, a former id as its entry', () => {
    expect(weakerModel('claude-haiku-5-5', 'claude-opus-5-5')).toBe(true)
    for (const [a, b] of [['claude-opus-5-6', 'claude-opus-5-5'], ['claude-haiku-5-5', 'claude-haiku-5-5'], ['claude-opus-5-6', 'claude-sonnet-5-6']]) expect(weakerModel(a!, b!), `${a} ${b}`).toBe(false)
  })
})
