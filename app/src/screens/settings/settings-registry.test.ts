// The settings registry (app/shared/contract/settings.ts) against the settings page that saves into it. Ways it can
// fail, written down first:
//  1. a key the page saves has no spec, so the product refuses a save the demo makes;
//  2. a role (`p:`) or grant (`d:support`) key the page saves is a setting, so a privilege could be written through the
//     settings routes;
//  3. an option or default the page offers doesn't parse, so a saved choice fails the contract;
//  4. the money field's saved text (checkField) doesn't parse.
// It lives beside the page, not the contract: the contract folder typechecks under the Worker configs, which can't load the app.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it, vi } from 'vitest'
import { settingSpec } from '../../../shared/contract/settings'
import { TIME_ZONE_IDS } from '../../../shared/contract/settings-table'
import { supportedTimeZones } from '../../lib/format'
import { testEnv } from './testing/env'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
// The app's agent (the demo one here): loading it also sets the clock the page reads.
const { agent } = await import('../../agent')
const { checkField, settingsPage } = await import('./content')
const { SETTINGS_PAGES } = await import('./menu')
type Row = ReturnType<typeof settingsPage>['sections'][number]['rows'][number]

/** Every row on every settings page, a section's own switch included. */
function allRows(): Row[] {
  const noop = () => {}
  const saved = () => Promise.resolve(true)
  const env = testEnv(agent, {
    // Slack notices as an Admin sees it, so its rows are checked too.
    notify: {
      status: 'ready', list: { rev: 1, channels: [{ channelId: 'C0DEMO0001', name: 'ops-alerts', alerts: true }], posting: { on: false } },
      available: [{ channelId: 'C0DEMO0002', name: 'warehouse' }], pickerError: null, pickerLoading: false, truncated: false, canEdit: true, busy: false, add: saved, remove: saved, setAlerts: saved, setSummary: saved, setPost: saved, retry: noop,
    },
  })
  return SETTINGS_PAGES.flatMap(({ id }) => settingsPage(id, env).sections.flatMap(s => [...(s.action ? [s.action] : []), ...s.rows]))
}
const rows = allRows()
/** Never settings: a role, a grant, the Slack notice channel list (saved by its own route, 75). */
const refused = (key: string) => key.startsWith('p:') || key === 'd:support' || key.startsWith('nc:')
const parses = (key: string, v: unknown) => settingSpec(key)!.value.safeParse(v).success

describe('the page and the registry (failures 1 to 3)', () => {
  const keys = new Set(rows.flatMap(r => [r.key, r.mode?.switchKey, r.mode?.model?.key]).filter((k): k is string => !!k))

  it('sees every kind of key, so the checks below are not empty', () => {
    for (const k of ['g:name', 'g:tz', 'tm:fable:effort', 'tm:fable:on', 'tm:fable:model', 't:webfetch_on', 't:websearch', 't:images', 'im:default', 'im:muse:on', 'im:vector:on', 'im:gpt:quality', 'im:sunburst:on', 'im:sunburst:quality', 'im:sunburst25:quality', 'im:nano:quality', 'im:day', 's:job_cap', 'p:m_sam']) expect(keys).toContain(k)
    // The support switch (`d:support`) left with support grants (one door); the key stays refused as a setting.
    expect(keys).not.toContain('d:support')
  })

  it('has a spec for every key the page saves, and none for a role or a grant', () => {
    for (const k of keys) expect(settingSpec(k) === null, k).toBe(refused(k))
  })

  it('parses every option, default and switch value the page offers', () => {
    for (const r of rows) {
      const { switchKey, model } = r.mode ?? {}
      if (model) for (const o of [model.value, ...model.options!]) expect(parses(model.key!, o), `${model.key} ${o}`).toBe(true)
      if (switchKey) for (const v of ['off', 'on']) expect(parses(switchKey, v), `${switchKey} ${v}`).toBe(true)
      // The web choice is two settings (Settings.tsx `setWeb`): a mode and a switch.
      if (r.key === 't:webfetch_on') for (const o of r.options!) expect(o === 'none' ? parses('t:webfetch_on', false) : parses('t:webfetch_mode', o) && parses('t:webfetch_on', true), `web ${o}`).toBe(true)
      // A row that saves some way of its own never writes its value under its key.
      if (!r.key || refused(r.key) || r.save) continue
      if (r.kind === 'toggle') for (const v of [true, false]) expect(parses(r.key, v), `${r.key} ${v}`).toBe(true)
      if (r.kind === 'select' || r.kind === 'mode') for (const o of r.options ?? []) expect(parses(r.key, o), `${r.key} ${o}`).toBe(true)
      if (r.kind === 'select' || r.kind === 'mode' || r.kind === 'text') expect(parses(r.key, r.value), `${r.key} ${r.value}`).toBe(true)
    }
  })

  it('never saves a role or a photo as a setting: those rows run on their own calls, and there is no support switch (one door)', () => {
    expect(rows.some(r => r.key === 'd:support')).toBe(false)
    const roles = rows.filter(r => r.key?.startsWith('p:'))
    expect(roles.length).toBeGreaterThan(0)
    for (const r of roles) expect(typeof r.save, `${r.key} saves through setMemberRole`).toBe('function')
    const saved = agent.getSnapshot()
    for (const k of [...Object.keys(saved.settings), ...Object.keys(saved.toggles)]) expect(refused(k), `${k} was saved`).toBe(false)
  })

  it('offers every member Admin or Member, and no row is labelled Approver', () => {
    const members = rows.filter(r => r.key?.startsWith('p:'))
    expect(members.length).toBeGreaterThan(0)
    for (const r of members) { expect(r.options, r.key).toEqual(['Admin', 'Member']); expect(['Admin', 'Member'], r.key).toContain(r.display ?? r.value) }
  })

  it('puts each key in the scope section 6 names', () => {
    const scope = (k: string) => settingSpec(k)?.scope
    expect(['g:name', 'g:theme', 'n:wait', 'm:learn'].map(scope)).toEqual(['personal', 'personal', 'personal', 'personal'])
    expect(['g:tz', 'm:ask', 's:cap', 'a:3'].map(scope)).toEqual(['brand', 'brand', 'brand', 'brand'])
    expect(['stage', 't:webfetch_mode', 'g:mode', 'tm:x:on', 'l:x', 'd:chats'].map(scope)).toEqual(['technical', 'technical', 'technical', 'technical', 'technical', 'technical'])
    expect(['g:name', 'g:mode'].map(k => settingSpec(k)!.auditSafe)).toEqual([false, false])
  })

  it('redacts the free-text choices, and still takes every option the page offers for them', () => {
    // `g:mode` (model modes) is free text until the server holds a closed list.
    for (const key of ['g:mode']) {
      expect(settingSpec(key)!.auditSafe, key).toBe(false)
      expect(parses(key, ''), `${key} empty`).toBe(false)
      expect(parses(key, 'x'.repeat(81)), `${key} too long`).toBe(false)
    }
    const row = rows.find(r => r.key === 'g:mode')
    expect(row?.options?.length).toBeGreaterThan(0)
    for (const o of [...row!.options!, row!.value]) expect(parses('g:mode', o), `g:mode ${o}`).toBe(true)
  })
})

describe('the money field (failure 4)', () => {
  test.prop([fc.integer({ min: 1, max: 10_000_000 })])('what checkField saves parses', cents => {
    const r = checkField('money', (cents / 100).toFixed(2))
    expect('value' in r && parses('s:cap', r.value)).toBe(true)
  })
})

describe('the time zone picker and save validation (S-36)', () => {
  const buildGeneralPage = (storedTz?: string) => {
    const snap = agent.getSnapshot()
    const settings = storedTz ? { ...snap.settings, 'g:tz': storedTz } : snap.settings
    return settingsPage('team-general', testEnv(agent, { agent: { ...snap, settings } })).sections.flatMap(s => s.rows).find(r => r.key === 'g:tz')!
  }

  it('lists the nine labelled zones first, includes UTC and any stored zone, and falls back cleanly when supportedValuesOf is missing', () => {
    const normal = buildGeneralPage('Asia/Kolkata')
    expect(normal.options!.slice(0, TIME_ZONE_IDS.length)).toEqual([...TIME_ZONE_IDS])
    expect(normal.options).toContain('UTC')
    expect(normal.options).toContain('Asia/Kolkata')

    // Old browsers without supportedValuesOf: the nine labelled zones, UTC, and the stored zone still render.
    expect(supportedTimeZones('Asia/Kolkata', null)).toEqual([...TIME_ZONE_IDS, 'UTC', 'Asia/Kolkata'])
  })

  it('saves Asia/Kolkata and Asia/Calcutta on the client and refuses a bogus zone', async () => {
    for (const tz of ['Asia/Kolkata', 'Asia/Calcutta', 'UTC']) {
      await expect(agent.setSetting('g:tz', tz)).resolves.toBeUndefined()
      expect(agent.getSnapshot().settings['g:tz']).toBe(tz)
    }
    await expect(agent.setSetting('g:tz', 'Mars/Olympus')).rejects.toThrow()
    await agent.setSetting('g:tz', null)
  })
})
