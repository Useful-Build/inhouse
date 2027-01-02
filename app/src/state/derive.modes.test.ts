// What each mode runs on, as the message box and Settings > Models show it. Ways it can fail, written first: the picker
// says another model or effort than the saved settings; a saved model nobody knows blanks the line; Settings offers a model
// for a mode under the wrong key, or shows another than the picker does; a mode on another model still claims the cost of the
// one it ships on; a default saved under the top mode's old name falls to Smart, or is saved under a name an older version
// can't read.
import { describe, expect, test, vi } from 'vitest'
import { testEnv } from '../screens/settings/testing/env'
import { activeMode, defaultModeId, runsOn, thinkingModes } from './derive'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../agent')
const { settingsPage } = await import('../screens/settings/content')

const lines = (saved: Record<string, string>) => thinkingModes(agent.read(), saved).map(m => `${m.label}: ${runsOn(m)}`)

describe('what a mode runs on', () => {
  test('as it ships', () => {
    expect(lines({})).toEqual(['Expert: Opus 5.6 · Extra high', 'Smart: Opus 5.6 · Medium', 'Fast: Sonnet 5.6 · Medium'])
  })
  test('a model and an effort saved for Expert change its line alone; a model nobody knows leaves it', () => {
    expect(lines({ 'tm:fable:model': 'fable', 'tm:fable:effort': 'High' })).toEqual(['Expert: Fable 5.2 · High', 'Smart: Opus 5.6 · Medium', 'Fast: Sonnet 5.6 · Medium'])
    for (const gone of ['gone', 'haiku']) expect(lines({ 'tm:fable:model': gone })[0]).toBe('Expert: Opus 5.6 · Extra high')
  })
  test('the cost words hold for the model a mode ships on, and go with any other', () => {
    const subs = (saved: Record<string, string>) => thinkingModes(agent.read(), saved).map(m => m.sub)
    const shipped = ['Hard problems. Costs the most.', 'Best for everyday work.', 'Quick questions. Costs the least.']
    expect(subs({})).toEqual(shipped)
    expect(subs({ 'tm:fable:model': 'opus', 'tm:sonnet:model': 'sonnet' })).toEqual(shipped)
    expect(subs({ 'tm:fable:model': 'fable', 'tm:opus:model': 'fable', 'tm:sonnet:model': 'opus' }))
      .toEqual(['Hard problems.', 'Best for everyday work.', 'Quick questions.'])
    // Settings > Models says the same, with more room.
    const e = testEnv(agent)
    const cards = (settings: Record<string, string>) => settingsPage('team-modes', { ...e, agent: { ...e.agent, settings } }).sections[0]!.rows.flatMap(r => (r.mode ? [r.desc] : []))
    expect(cards({})).toEqual(['Hard problems and long jobs. Costs the most.', 'Best for everyday work.', 'Quick, simple questions. Costs the least.'])
    expect(cards({ 'tm:sonnet:model': 'fable' })[2]).toBe('Quick, simple questions.')
  })
  test('the Model column offers the three models under the mode\'s key and shows the one the picker does', () => {
    const e = testEnv(agent)
    const rows = (settings: Record<string, string>) => settingsPage('team-modes', { ...e, agent: { ...e.agent, settings } }).sections.flatMap(s => s.rows)
    const model = (settings: Record<string, string>, id: string) => rows(settings).find(r => r.mode?.id === id)!.mode!.model!
    expect(model({}, 'fable')).toMatchObject({ key: 'tm:fable:model', value: 'opus', options: ['fable', 'opus', 'sonnet'], labels: { fable: 'Fable 5.2', opus: 'Opus 5.6', sonnet: 'Sonnet 5.6' } })
    expect(model({ 'tm:fable:model': 'fable' }, 'fable').value).toBe('fable')
    expect(model({ 'tm:fable:model': 'fable' }, 'opus').value).toBe('opus')
    // An image model is one model: no such choice.
    expect(rows({}).find(r => r.mode?.id === 'flux')!.mode!.model).toBeUndefined()
  })
})

describe('the saved default', () => {
  const on = (saved: string) => defaultModeId(agent.read(), { 'g:mode': saved })
  test('"Max", the name it was saved under, and "Expert" are one mode; one that is gone falls to Smart, and so does a pick of it', () => {
    expect(['Max', 'Expert', 'Smart', 'Fast', 'Instant'].map(on)).toEqual(['fable', 'fable', 'opus', 'sonnet', 'opus'])
    expect(activeMode(agent.read(), {}, 'haiku')?.id).toBe('opus')
  })
  test('Settings shows Expert and saves it as "Max"', () => {
    const e = testEnv(agent)
    const row = settingsPage('team-modes', { ...e, agent: { ...e.agent, settings: { 'g:mode': 'Max' } } }).sections[0]!.rows.find(r => r.key === 'g:mode')!
    expect([row.value, row.labels![row.value], row.options]).toEqual(['Max', 'Expert', ['Max', 'Smart', 'Fast']])
  })
})
