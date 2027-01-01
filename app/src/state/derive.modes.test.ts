// What each mode runs on, as the message box and Settings > Models show it. Ways it can fail, written first: the picker
// says another model or effort than the saved settings; a saved model nobody knows blanks the line; Settings offers a model
// for a mode under the wrong key, or shows another than the picker does; a mode on another model still claims the cost of the
// one it ships on.
import { describe, expect, test, vi } from 'vitest'
import { testEnv } from '../screens/settings/testing/env'
import { runsOn, thinkingModes } from './derive'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../agent')
const { settingsPage } = await import('../screens/settings/content')

const lines = (saved: Record<string, string>) => thinkingModes(agent.read(), saved).map(m => `${m.label}: ${runsOn(m)}`)

describe('what a mode runs on', () => {
  test('as it ships', () => {
    expect(lines({})).toEqual(['Max: Opus 5.6 · Extra high', 'Smart: Opus 5.6 · Medium', 'Fast: Sonnet 5.6 · Medium', 'Instant: Haiku 5.5 · Low'])
  })
  test('a model and an effort saved for Max change its line alone; a model nobody knows leaves it', () => {
    expect(lines({ 'tm:fable:model': 'fable', 'tm:fable:effort': 'High' })).toEqual(['Max: Fable 5.2 · High', 'Smart: Opus 5.6 · Medium', 'Fast: Sonnet 5.6 · Medium', 'Instant: Haiku 5.5 · Low'])
    expect(lines({ 'tm:fable:model': 'gone' })[0]).toBe('Max: Opus 5.6 · Extra high')
  })
  test('the cost words hold for the model a mode ships on, and go with any other', () => {
    const subs = (saved: Record<string, string>) => thinkingModes(agent.read(), saved).map(m => m.sub)
    const shipped = ['Complex problems and long jobs · Highest cost', 'Best for everyday work', 'Quick, reliable answers · Lower cost', 'Simple lookups and sorting · Lowest cost']
    expect(subs({})).toEqual(shipped)
    expect(subs({ 'tm:fable:model': 'opus', 'tm:haiku:model': 'haiku' })).toEqual(shipped)
    expect(subs({ 'tm:fable:model': 'haiku', 'tm:opus:model': 'fable', 'tm:sonnet:model': 'opus', 'tm:haiku:model': 'fable' }))
      .toEqual(['Complex problems and long jobs', 'Best for everyday work', 'Quick, reliable answers', 'Simple lookups and sorting'])
    // Settings > Models reads the same line.
    const e = testEnv(agent)
    const instant = settingsPage('team-modes', { ...e, agent: { ...e.agent, settings: { 'tm:haiku:model': 'fable' } } }).sections.flatMap(s => s.rows).find(r => r.mode?.id === 'haiku')!
    expect(instant.desc).toBe('Simple lookups and sorting')
  })
  test('the Model column offers the four models under the mode\'s key and shows the one the picker does', () => {
    const e = testEnv(agent)
    const rows = (settings: Record<string, string>) => settingsPage('team-modes', { ...e, agent: { ...e.agent, settings } }).sections.flatMap(s => s.rows)
    const model = (settings: Record<string, string>, id: string) => rows(settings).find(r => r.mode?.id === id)!.mode!.model!
    expect(model({}, 'fable')).toMatchObject({ key: 'tm:fable:model', value: 'opus', options: ['fable', 'opus', 'sonnet', 'haiku'], labels: { fable: 'Fable 5.2', opus: 'Opus 5.6', sonnet: 'Sonnet 5.6', haiku: 'Haiku 5.5' } })
    expect(model({ 'tm:fable:model': 'fable' }, 'fable').value).toBe('fable')
    expect(model({ 'tm:fable:model': 'fable' }, 'opus').value).toBe('opus')
    // An image model is one model: no such choice.
    expect(rows({}).find(r => r.mode?.id === 'flux')!.mode!.model).toBeUndefined()
  })
})
