// Route 29's model and settings resolution as one function (route 29 itself runs it: runs.test.ts). Every
// expected value is a literal from the catalogue's published ids and the settings keys. Ways it can fail:
// an unknown model isn't `invalid`; a switched-off model runs; the effort, side model, turn budget or WebFetch hosts
// don't follow the settings; a broken stored host list allows any host instead of none; a brand with no mode set
// reaches any public host (no mode is the list, so with no host listed it reaches none, never open), or `list` set
// on purpose with no host allows any (it allows none); web search is on without the brand's `t:websearch` switch; a fetch host is left
// while the brand's `t:webfetch_on` is off (both switches are brand settings, so both scopes are read); the helpers'
// model doesn't follow the cheaper-helper rule (Sonnet helpers for an Opus or Fable turn); open fetch mode isn't any public host, or a mode other than `open` widens it;
// typed links are on outside list mode, with reading off, or beside a host list that breaks the rule.
import { describe, expect, it, vi } from 'vitest'
import type { SettingRecord } from '../../shared/contract/settings.ts'
import { settingSpec } from '../../shared/contract/settings.ts'
import { resolveTurnSettings } from './runs.ts'

/** The settings store: each value listed under its own key's scope, as the real store lists them. */
const store = (values: Record<string, unknown>) => ({
  list: async (owner: string, scope: string) => {
    expect(owner).toBe('brand')
    expect(['brand', 'technical']).toContain(scope)
    return Object.entries(values).filter(([key]) => settingSpec(key)?.scope === scope).map(([key, value]): SettingRecord => ({ key, value: value as SettingRecord['value'], rev: 1, updatedAt: null, updatedBy: null }))
  },
})

describe('resolveTurnSettings (F)', () => {
  it('a typed link may be read only in list mode with reading on and a list that parses (empty included)', async () => {
    for (const on of [{}, { 't:webfetch': '' }, { 't:webfetch': 'example.com' }, { 't:webfetch_mode': 'list', 't:webfetch_on': true }]) {
      expect(await resolveTurnSettings(store(on), 'sonnet'), JSON.stringify(on)).toMatchObject({ webFetchTyped: true })
    }
    for (const off of [{ 't:webfetch_mode': 'open' }, { 't:webfetch_on': false }, { 't:webfetch': 'example.com', 't:webfetch_on': 'off' }, { 't:webfetch': 'not a list!' }]) {
      expect(await resolveTurnSettings(store(off), 'sonnet'), JSON.stringify(off)).toMatchObject({ webFetchTyped: false })
    }
  })

  // A host list stored as valid JSON of another type is broken, never "missing" (which would read
  // as the empty list, list mode, and issue typed links).
  it.each([true, false, 0, 7, ['example.com'], { hosts: 'example.com' }])('a host list stored as %j refuses: no host and no typed link', async (v) => {
    expect(await resolveTurnSettings(store({ 't:webfetch': v }), 'sonnet')).toMatchObject({ webFetchDomains: [], webFetchTyped: false })
    expect(await resolveTurnSettings(store({ 't:webfetch': v, 't:webfetch_mode': 'list', 't:webfetch_on': true }), 'sonnet')).toMatchObject({ webFetchDomains: [], webFetchTyped: false })
    // Beside `open` too, no website (the egress refuses the same row), never any public host.
    expect(await resolveTurnSettings(store({ 't:webfetch': v, 't:webfetch_mode': 'open' }), 'sonnet')).toMatchObject({ webFetchDomains: [], webFetchTyped: false })
  })

  it('a host list reset to null reads as never set: the empty list in list mode, with typed links; open in open mode', async () => {
    expect(await resolveTurnSettings(store({ 't:webfetch': null }), 'sonnet')).toMatchObject({ webFetchDomains: [], webFetchTyped: true })
    expect(await resolveTurnSettings(store({ 't:webfetch': null, 't:webfetch_mode': 'open' }), 'sonnet')).toMatchObject({ webFetchDomains: null, webFetchTyped: false })
    expect(await resolveTurnSettings(store({ 't:webfetch': null, 't:webfetch_on': false }), 'sonnet')).toMatchObject({ webFetchDomains: [], webFetchTyped: false })
  })

  it('defaults: the catalogue effort, Haiku as the side model, 100 turns, no WebFetch host until an Admin lists one, web search off without a row', async () => {
    expect(await resolveTurnSettings(store({}), 'sonnet')).toEqual({
      model: 'claude-sonnet-5-6', pickerId: 'sonnet', effort: 'medium', sideModel: 'claude-haiku-5-5', maxTurns: 100, webFetchDomains: [], webFetchOn: true, webFetchTyped: true, webSearch: false,
      subagentModel: 'claude-sonnet-5-6',
    })
    // A brand that never set a list or a mode reaches no host (never open): no row, or a value reset to null.
    for (const list of [{ 't:webfetch': null }, { 't:webfetch': null, 't:webfetch_mode': null }, { 't:webfetch_mode': null }])
      expect(await resolveTurnSettings(store(list), 'sonnet'), JSON.stringify(list)).toMatchObject({ webFetchDomains: [], webSearch: false })
    // An Admin's list with no mode set is exactly that list.
    expect(await resolveTurnSettings(store({ 't:webfetch': 'example.com' }), 'sonnet')).toMatchObject({ webFetchDomains: ['example.com'] })
    // A list saved empty on purpose ("Leave empty to block all websites") stays blocked with no mode set, as with a null mode.
    for (const list of [{ 't:webfetch': '' }, { 't:webfetch': '', 't:webfetch_mode': null }])
      expect(await resolveTurnSettings(store(list), 'sonnet'), JSON.stringify(list)).toMatchObject({ webFetchDomains: [], webSearch: false })
    // An Admin can still keep a brand to no host: `list` set on purpose with an empty or missing list.
    for (const list of [{ 't:webfetch': '' }, {}]) expect(await resolveTurnSettings(store({ ...list, 't:webfetch_mode': 'list' }), 'sonnet'), JSON.stringify(list)).toMatchObject({ webFetchDomains: [] })
    // A host list that breaks the rule is a list, not "no list": none, fail closed.
    expect(await resolveTurnSettings(store({ 't:webfetch': 'not a list!' }), 'sonnet')).toMatchObject({ webFetchDomains: [] })
  })

  it('web search is on only when t:websearch is stored true; missing, reset, false or any other value is off', async () => {
    expect(await resolveTurnSettings(store({ 't:websearch': true }), 'sonnet')).toMatchObject({ webSearch: true })
    for (const v of [undefined, null, false, 'true', 'on', 1]) expect(await resolveTurnSettings(store(v === undefined ? {} : { 't:websearch': v }), 'sonnet'), String(v)).toMatchObject({ webSearch: false })
  })

  it('reading web pages off leaves no fetch host whatever the list; on, reset or missing lets the list decide', async () => {
    const hosts = 'example.com\ndocs.example.org'
    for (const v of [false, 'false', 0, 'off']) expect(await resolveTurnSettings(store({ 't:webfetch': hosts, 't:webfetch_on': v }), 'sonnet'), String(v)).toMatchObject({ webFetchDomains: [], webFetchOn: false })
    for (const v of [true, null, undefined]) expect(await resolveTurnSettings(store({ 't:webfetch': hosts, ...(v === undefined ? {} : { 't:webfetch_on': v }) }), 'sonnet'), String(v)).toMatchObject({ webFetchDomains: ['example.com', 'docs.example.org'], webFetchOn: true })
    // v9's web line tells the two empty lists apart: switched off, and switched on with no site listed.
    expect(await resolveTurnSettings(store({ 't:webfetch': '', 't:webfetch_on': true }), 'sonnet')).toMatchObject({ webFetchDomains: [], webFetchOn: true })
  })

  it('open fetch mode: any public host (null) while reading is on, whatever the list; off leaves none; any other mode is the list', async () => {
    const hosts = 'example.com\ndocs.example.org'
    for (const list of [{}, { 't:webfetch': '' }, { 't:webfetch': hosts }, { 't:webfetch': 'not a list!' }])
      expect(await resolveTurnSettings(store({ ...list, 't:webfetch_mode': 'open' }), 'sonnet'), JSON.stringify(list)).toMatchObject({ webFetchDomains: null })
    for (const v of [false, 'off']) expect(await resolveTurnSettings(store({ 't:webfetch_mode': 'open', 't:webfetch_on': v }), 'sonnet'), String(v)).toMatchObject({ webFetchDomains: [] })
    for (const v of ['list', null, 'OPEN', 'any', true]) expect(await resolveTurnSettings(store({ 't:webfetch': hosts, 't:webfetch_mode': v }), 'sonnet'), String(v)).toMatchObject({ webFetchDomains: ['example.com', 'docs.example.org'] })
    // With no host listed, a mode that isn't `open` or missing (a bad stored value) is the empty list, never open.
    for (const v of ['list', 'OPEN', 'any', true]) expect(await resolveTurnSettings(store({ 't:webfetch_mode': v }), 'sonnet'), String(v)).toMatchObject({ webFetchDomains: [] })
  })

  it('follows the settings: effort label, Haiku off, the turn budget and a host list', async () => {
    expect(await resolveTurnSettings(store({ 'tm:opus:effort': 'Highest', 'tm:haiku:on': 'off', 't:max_turns': '100', 't:webfetch': 'example.com\ndocs.example.org', 't:websearch': false }), 'opus')).toEqual({
      model: 'claude-opus-5-6', pickerId: 'opus', effort: 'max', sideModel: 'claude-opus-5-6', maxTurns: 100, webFetchDomains: ['example.com', 'docs.example.org'], webFetchOn: true, webFetchTyped: true, webSearch: false,
      subagentModel: 'claude-sonnet-5-6',
    })
  })

  // The helpers' model. Ways it could fail: an Opus or Fable turn's helpers stay on the dearer model
  // while Sonnet is on, move to Sonnet while it's off, or a Sonnet or Haiku turn's helpers move to another model.
  it('the helpers\' model: Sonnet for an Opus or Fable turn while Sonnet is on, else the turn\'s own model', async () => {
    const onFable = { 'tm:fable:model': 'fable' }
    for (const picker of ['opus', 'fable']) {
      expect(await resolveTurnSettings(store(onFable), picker), picker).toMatchObject({ subagentModel: 'claude-sonnet-5-6' })
      const off = await resolveTurnSettings(store({ ...onFable, 'tm:sonnet:on': 'off' }), picker)
      expect(off, picker).toMatchObject({ subagentModel: picker === 'opus' ? 'claude-opus-5-6' : 'claude-fable-5-2' })
    }
    expect(await resolveTurnSettings(store({}), 'sonnet')).toMatchObject({ subagentModel: 'claude-sonnet-5-6' })
    expect(await resolveTurnSettings(store({}), 'haiku')).toMatchObject({ subagentModel: 'claude-haiku-5-5' })
  })

  // The rule is the turn's model's, not its mode's; the two helpers are always Sonnet and Haiku. Ways it could fail: Instant
  // given Opus keeps its helpers on Opus, Max on Haiku moves them up to Sonnet, or a mode's model becomes every turn's helper.
  it('a mode given another model: the turn is that mode\'s, on that model, and its helpers follow the model', async () => {
    expect(await resolveTurnSettings(store({ 'tm:haiku:model': 'opus' }), 'haiku')).toMatchObject({ pickerId: 'haiku', model: 'claude-opus-5-6', effort: 'low', subagentModel: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5' })
    expect(await resolveTurnSettings(store({ 'tm:fable:model': 'haiku' }), 'fable')).toMatchObject({ pickerId: 'fable', model: 'claude-haiku-5-5', effort: 'xhigh', subagentModel: 'claude-haiku-5-5', sideModel: 'claude-haiku-5-5' })
    expect(await resolveTurnSettings(store({ 'tm:sonnet:model': 'fable', 'tm:haiku:model': 'fable' }), 'opus')).toMatchObject({ pickerId: 'opus', model: 'claude-opus-5-6', subagentModel: 'claude-sonnet-5-6', sideModel: 'claude-haiku-5-5' })
  })

  it('refuses an unknown model and a switched-off one', async () => {
    expect(await resolveTurnSettings(store({}), 'gpt')).toEqual({ refused: { code: 'invalid' } })
    expect(await resolveTurnSettings(store({ 'tm:sonnet:on': 'off' }), 'sonnet')).toEqual({ refused: { code: 'forbidden', reason: 'model_off' } })
    expect(await resolveTurnSettings(store({ 't:max_turns': '7' }), 'sonnet')).toMatchObject({ maxTurns: 100 })
  })
})

// A stored list that stops parsing turned every site off with no trace. Written first: nothing is logged.
describe('a stored t:webfetch list that no longer parses (#891)', () => {
  it('is logged with its size only (never a host), and a good or missing list logs nothing', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await resolveTurnSettings(store({ 't:webfetch': 'docs.example.com\n10.0.0.1' }), 'sonnet')
      await resolveTurnSettings(store({ 't:webfetch': true }), 'sonnet')
      expect(spy.mock.calls).toEqual([
        [{ event: 'webfetch_list_unparsed', type: 'string', lines: 2 }],
        [{ event: 'webfetch_list_unparsed', type: 'boolean', lines: null }],
      ])
      spy.mockClear()
      await resolveTurnSettings(store({ 't:webfetch': 'docs.example.com' }), 'sonnet')
      await resolveTurnSettings(store({}), 'sonnet')
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })
})
