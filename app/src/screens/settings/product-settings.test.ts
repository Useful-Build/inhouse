// Which pages Settings has for each role, what they hold, and where Pause and the brand name live. Ways it can fail, written
// first:
//  1. a page loses a row, or shows a setting nothing reads any more (Language, Text size, Max steps, Display currency);
//  2. a menu, the palette or a deep link still offers Who approves what, Run limits or Stage and plan, or a role loses a page
//     it should have;
//  3. the monthly limit isn't on the page called Spending;
//  4. Pause is missing from General (nothing else in Settings can pause), or doesn't act at once;
//  5. the Brand name row is missing or writes under another key, the delete row deletes something instead of naming Inhouse
//     support, or the demo's sidebar ignores a saved Brand name (the product reads it from `b:name`, the demo must too);
//  7. a Member sees an enabled Pause button the server refuses (POST /api/pause and /api/resume: Admin only);
//  8. a Member lands on a workspace page, or an Admin on the page that stands in for them.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SUPPORT_EMAIL } from '../../../shared/support-contact'
import type { Can } from '../../agent/types'
import { testEnv } from './testing/env'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { settingsPage } = await import('./content')
const { TEAM_SETTINGS_TAB, menuFor, settingsTabs, tabFor } = await import('./menu')
const { settingRow } = await import('../../../shared/contract/settings-table')
const { allowance } = await import('./allowance')
const { mayPause } = await import('../../lib/product-flow')
const { CAN_KEYS } = await import('../../../shared/contract/keys')
type Env = Parameters<typeof settingsPage>[1]

const env = (over: Partial<Env> = {}) => testEnv(agent, over)
const rows = (tab: string, e: Env) => settingsPage(tab, e).sections.flatMap(s => s.rows)
const titles = (tab: string, e: Env) => rows(tab, e).map(r => r.title)

describe('what the pages hold (failure 1)', () => {
  it('Account, General and Data and privacy keep their rows, and no page has a setting that left', () => {
    expect(titles('you-general', env())).toEqual(['Photo', 'Name', 'Email', 'Role', 'Theme'])
    expect(titles('team-general', env())).toEqual(['Logo', 'Brand name', 'Time zone', 'Version', 'Pause Inhouse'])
    expect(titles('team-data', env())).toEqual(expect.arrayContaining(['Tasks', 'Activity', 'Export', 'Delete this workspace']))
    for (const tab of settingsTabs) for (const title of titles(tab, env())) expect(title, tab).not.toMatch(/Text size|Language|Max(imum)? steps|Display currency/i)
  })
})

describe('the version, where an Admin and a Member read it', () => {
  // Back to vitest.config.ts's values: unstubbing everything would also drop this file's localStorage.
  afterEach(() => { for (const name of ['__APP_VERSION__', '__RELEASE_SHA__']) vi.stubGlobal(name, 'test') })
  it.each([
    ['1.0.0', 'abc1234def5678900000000000000000000000ab', ['1.0.0 (abc1234)']],
    ['1.0.0', 'dev', ['1.0.0']],
    ['demo', 'abc1234def5678900000000000000000000000ab', []],
  ])('version %s built from %s reads %j', (version, sha, shown) => {
    vi.stubGlobal('__APP_VERSION__', version)
    vi.stubGlobal('__RELEASE_SHA__', sha)
    for (const tab of ['team-general', 'team-about']) {
      expect(rows(tab, env()).filter(r => r.title === 'Version').map(r => [r.kind, r.value]), tab).toEqual(shown.map(v => ['value', v]))
    }
  })
})

describe('the menu, the palette and the deep links (failures 2 and 3)', () => {
  const idsOf = (role: 'admin' | 'member') => menuFor(role).flatMap(s => s.pages).map(p => p.id)
  it('an Admin has every workspace page and a Member the one about it; no build has Who approves what, Run limits or Stage and plan', () => {
    expect(idsOf('admin')).toEqual(['you-general', 'you-permissions', 'team-general', 'team-members', 'team-modes', 'team-web', 'team-slack', 'team-spend', 'team-data', 'team-audit'])
    expect(idsOf('member')).toEqual(['you-general', 'you-permissions', 'team-about'])
    expect([...settingsTabs].sort()).toEqual([...new Set([...idsOf('admin'), ...idsOf('member')])].sort())
  })
  it("the page an Admin lands on from About this workspace is one each build has", () => {
    expect(settingsTabs).toContain(TEAM_SETTINGS_TAB)
  })
  it('Always allowed is in both builds (Stage 1 M2-H; the demo since its sample permissions)', () => {
    for (const role of ['admin', 'member'] as const) expect(idsOf(role), role).toContain('you-permissions')
    expect(settingsTabs).toContain('you-permissions')
  })
  it('the section that holds the Spending cap is called Spending, in both builds', () => {
    const pages = menuFor('admin').flatMap(s => s.pages).filter(p => rows(p.id, env()).some(r => r.key === 's:cap'))
    expect(pages.map(p => [p.label, settingsPage(p.id, env()).title])).toEqual([['Spending', 'Spending']])
  })
})

describe('whose page a link opens (failure 8)', () => {
  const WORKSPACE = ['team-general', 'team-members', 'team-modes', 'team-web', 'team-slack', 'team-spend', 'team-data', 'team-audit']
  it('a Member on any workspace page reads about the workspace instead; an Admin stays', () => {
    for (const tab of WORKSPACE) expect([tabFor(tab, 'member'), tabFor(tab, 'admin')], tab).toEqual(['team-about', tab])
  })
  it("an Admin on About this workspace gets General, and a person's own pages are everyone's", () => {
    expect([tabFor('team-about', 'admin'), tabFor('team-about', 'member')]).toEqual(['team-general', 'team-about'])
    for (const tab of ['you-general', 'you-permissions']) expect([tabFor(tab, 'member'), tabFor(tab, 'admin')], tab).toEqual([tab, tab])
  })
  it('what a Member lands on is only read: no control on it, for either role', () => {
    for (const r of rows('team-about', env())) expect(r.kind, r.title).toBe('value')
  })
})

describe('Pause Inhouse agent (failure 4)', () => {
  const PAUSED = { iso: '2026-11-16T12:00:00.000Z', ms: Date.parse('2026-11-16T12:00:00Z') }
  it('is on General and on no other page', () => {
    const at = settingsTabs.filter(tab => rows(tab, env()).some(r => r.title === 'Pause Inhouse'))
    expect(at).toEqual(['team-general'])
    expect(rows('team-general', env()).find(r => r.title === 'Pause Inhouse')!.kind).toBe('button')
  })
  it('does what the old row did: Pause or Resume at once', () => {
    let toggled = 0
    const togglePause = () => { toggled++ }
    const pause = rows('team-general', env({ togglePause })).find(r => r.title === 'Pause Inhouse')!
    expect([pause.value, pause.ariaLabel, pause.confirm]).toEqual(['Pause', 'Pause Inhouse', undefined])
    pause.onClick!()
    expect(toggled).toBe(1)
    const paused = rows('team-general', env({ togglePause, agent: { ...agent.getSnapshot(), paused: PAUSED } })).find(r => r.title === 'Inhouse is paused')!
    expect([paused.value, paused.ariaLabel, paused.warn]).toEqual(['Resume', 'Resume Inhouse', true])
    paused.onClick!()
    expect(toggled).toBe(2)
  })
})

describe('Pause row permissions (failure 7)', () => {
  const canOf = (on: string[]) => Object.fromEntries(CAN_KEYS.map(k => [k, on.includes(k)])) as Can
  it('shows for the role the server lets pause (Admin) and not for a Member; the demo allows it', () => {
    const pause = rows('team-general', env()).find(r => r.title === 'Pause Inhouse')!
    // `editBrandSettings` is the can key with the same class and allow list as pause and resume (access-matrix rows 10, 36, 37;
    // server/auth/pause-can.test.ts fails if they drift).
    expect(pause.can).toBe('editBrandSettings')
    expect(allowance(pause, canOf(['editBrandSettings']), true)).toBe(true)
    expect(allowance(pause, canOf(['invite']), true)).toBe(false)
    expect(allowance(pause, canOf([]), true)).toBe(false)
    expect(allowance(pause, undefined, false)).toBe(true)
  })
  it("the top bar's Pause and Resume button follows the same key: Admin and Inhouse yes, a Member and an unknown person in the product no", () => {
    expect(mayPause(canOf(['editBrandSettings']), true)).toBe(true)
    expect(mayPause(canOf([]), true)).toBe(false)
    expect(mayPause(undefined, true)).toBe(false)
    expect(mayPause(undefined, false)).toBe(true)
  })
})

describe('Brand name (failure 5)', () => {
  it('the demo shows a saved Brand name in the sidebar data (trimmed), and the sample name when none or blank', async () => {
    const sample = agent.read().meta.brand.name
    await agent.setSetting('b:name', '  Trailhead Supply  ')
    expect(agent.read().meta.brand.name).toBe('Trailhead Supply')
    await agent.setSetting('b:name', null)
    expect(agent.read().meta.brand.name).toBe(sample)
  })
  it('is an Admin-editable brand setting on General', () => {
    const row = rows('team-general', env()).find(r => r.title === 'Brand name')!
    expect([row.key, row.kind]).toEqual(['b:name', 'text'])
    expect(settingRow('b:name')).toMatchObject({ scope: 'brand', rule: { t: 'text', min: 1, max: 80 }, auditSafe: false })
  })
  it("shows the brand's name, and the delete row deletes nothing: it asks, then copies Inhouse support's address", () => {
    const copied: string[] = []
    const e = env({ copy: text => { copied.push(text) } })
    const name = e.data.meta.brand.name
    expect(name).not.toBe('')
    expect(rows('team-general', e).find(r => r.title === 'Brand name')!.value).toBe(name)
    const del = rows('team-data', e).find(r => r.title === 'Delete this workspace')!
    expect([del.kind, del.value]).toEqual(['button', 'Ask support'])
    expect(del.confirm!('')).toMatchObject({ text: expect.stringContaining(SUPPORT_EMAIL), action: 'Copy the address' })
    del.onClick!()
    expect(copied).toEqual([SUPPORT_EMAIL])
  })
})
