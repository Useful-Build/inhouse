// The web and image switches and the two spend fields on the Settings pages. Ways it can fail, written first:
//  1. a web switch saves under another key, or with the wrong fallback when no row is stored (search off so existing brands don't flip, reading pages on);
//  2. an Admin can't flip a web switch or edit the list of websites it may read (an Admin's), or a Member can (only
//     an Admin's mode opens every public website);
//  3. the Job budget field saves a value the server refuses (under the $0.25 start hold, over the $100 ceiling), or
//     refuses one it takes; its default isn't $25;
//  4. the monthly limit is shown twice, or the job limit sits on another page than it;
//  5. a Member gets a control on either spend field;
//  6. a limit nobody set reads as $0, with nothing to say that nothing runs.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it, vi } from 'vitest'
import type { Can } from '../../agent/types'
import { testEnv } from './testing/env'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { checkField, settingsPage } = await import('./content')
const { settingsTabs } = await import('./menu')
const { IMAGE_MODEL_FACTS } = await import('../../../shared/image-models')
const { allowance, mayEditWebsites } = await import('./allowance')
const { settingSpec } = await import('../../../shared/contract/settings')
const { CAN_KEYS } = await import('../../../shared/contract/keys')

const env = () => testEnv(agent)
/** A page's rows, a section's own switch included. */
const rowsOf = (page: ReturnType<typeof settingsPage>) => page.sections.flatMap(s => [...(s.action ? [s.action] : []), ...s.rows])
const rows = (tab: string) => rowsOf(settingsPage(tab, env()))
const canOf = (on: readonly string[]): Can => Object.fromEntries(CAN_KEYS.map(k => [k, on.includes(k)])) as Can
/** What `me().can` says for each role (server/auth: an Admin edits brand and technical settings). */
const ADMIN = canOf(['editBrandSettings', 'editTechnical', 'invite'])
const MEMBER = canOf([])
const parses = (key: string, v: unknown) => settingSpec(key)!.value.safeParse(v).success

describe('the web switches (failures 1 and 2)', () => {
  it('each sits on its own page with its key and default', () => {
    const at = (tab: string, key: string) => { const x = rows(tab).find(r => r.key === key)!; return [x.title, x.kind, x.def] }
    expect(at('team-web', 't:websearch')).toEqual(['Search the web', 'toggle', false])
    expect(at('team-modes', 't:images')).toEqual(['Make images', 'toggle', true])
    // Reading pages is one choice with how far it reaches (hosts-field.test.ts).
    expect(at('team-web', 't:webfetch_on')).toEqual(['Websites Inhouse may open', 'select', undefined])
    for (const k of ['t:websearch', 't:webfetch_on', 't:images']) expect(settingSpec(k)!.scope, k).toBe('brand')
  })
  /** The section of the image models, with the switch this way and the images as the server says they stand. */
  const images = (on: boolean | undefined, data: Pick<ReturnType<typeof env>['data'], 'imagesReady' | 'imageRefusal'>) => {
    const e = env()
    const sections = settingsPage('team-modes', { ...e, agent: { ...e.agent, toggles: on === undefined ? {} : { 't:images': on } }, data: { ...e.data, ...data } }).sections
    const at = sections.findIndex(x => x.action?.key === 't:images')
    return { warn: sections[at]!.warn, models: sections[at]!.rows.filter(r => r.mode).map(r => r.title), under: sections[at + 1]!.rows.map(r => r.title) }
  }
  it('the Make images row says when it is switched off, and when it is on but nothing is set up to make them', () => {
    // Not known (an older server) is never told as a fault.
    for (const imagesReady of [true, undefined]) for (const on of [true, undefined]) {
      expect(images(on, { imagesReady })).toEqual({ warn: undefined, models: ['Muse Image 2.0', ...IMAGE_MODEL_FACTS.map(m => m.name).filter(n => n !== 'Muse Image 2.0')], under: ['Images a day', 'Background removal'] })
    }
    for (const on of [true, undefined]) expect(images(on, { imagesReady: false }).warn).toEqual({ title: "Inhouse can't make images right now.", text: expect.stringMatching(/^Image making isn't set up for this workspace yet\. Write to Inhouse support/) })
    // Off, there is nothing to say of the models or of what is wrong with them.
    for (const imagesReady of [true, false, undefined]) expect(images(false, { imagesReady })).toEqual({ warn: undefined, models: [], under: [] })
  })
  it('the Make images row says the provider refused, why and who to write to, unless it is off or not set up at all', () => {
    const says = (imageRefusal: 'credits' | 'login' | 'access', imagesReady = true, on = true) => images(on, { imagesReady, imageRefusal }).warn?.text
    expect(says('credits')).toMatch(/^The image provider says there are no credits left\. Write to Inhouse support/)
    expect(says('login')).toMatch(/^The image provider didn't accept the login\. Write to Inhouse support/)
    expect(says('access')).toMatch(/^The image provider doesn't allow it for this workspace\. Write to Inhouse support/)
    expect(says('credits', false)).toMatch(/^Image making isn't set up/)
    expect(says('credits', true, false)).toBeUndefined()
  })
  it('the image rows show what was saved: the default, what is on, each quality with its price, the limit and what was made today', () => {
    const e = env()
    const page = (settings: Record<string, string>, imagesToday?: number) => rowsOf(settingsPage('team-modes', { ...e, agent: { ...e.agent, settings, toggles: {} }, data: { ...e.data, imagesToday } })).filter(r => r.mode?.switchKey.startsWith('im:') || r.key?.startsWith('im:'))
    const models = (settings: Record<string, string>) => page(settings).filter(r => r.mode).map(r => [r.mode!.id, r.mode!.isDefault, r.mode!.on, r.mode!.price, r.value])
    expect(models({})).toEqual([['muse', false, true, '$0.01', ''], ['flux', true, true, 'from $0.015', ''], ['gpt', false, true, 'about $0.02', 'low'], ['sunburst', false, true, 'about $0.02', 'low'], ['sunburst25', false, true, 'about $0.006', 'low'], ['nano', false, true, 'about $0.04', '1K'], ['vector', false, false, '$0.08', '']])
    expect(models({ 'im:default': 'gpt', 'im:flux:on': 'off', 'im:gpt:quality': 'high', 'im:sunburst:quality': 'max', 'im:nano:quality': '4K' })).toEqual([['muse', false, true, '$0.01', ''], ['flux', false, false, 'from $0.015', ''], ['gpt', true, true, 'about $0.05', 'high'], ['sunburst', false, true, 'about $0.21', 'max'], ['sunburst25', false, true, 'about $0.006', 'low'], ['nano', false, true, 'about $0.12', '4K'], ['vector', false, false, '$0.08', '']])
    expect(models({ 'im:vector:on': 'on' }).at(-1)).toEqual(['vector', false, true, '$0.08', ''])
    const day = (settings: Record<string, string>, made?: number) => { const r = page(settings, made).find(x => x.key === 'im:day')!; return [r.kind, r.value, r.desc] }
    expect(day({}, 12)).toEqual(['select', '500', 'For the whole team, cut-outs included. 12 made today.'])
    expect(day({ 'im:day': '200' })).toEqual(['select', '200', 'For the whole team, cut-outs included.'])
    for (const gone of ['50', '100']) expect(day({ 'im:day': gone })[1], gone).toBe('500')
    expect(page({}).find(x => x.key === 'im:day')!.options).toEqual(['200', '500', '1,000'])
    for (const r of page({})) {
      expect(allowance(r, ADMIN, true), r.title).toBe(true)
      expect(allowance(r, MEMBER, true), r.title).toBe(false)
    }
  })
  it('an Admin flips both and edits the website list, a Member none', () => {
    const control = (tab: string, key: string, can: Can) => allowance(rows(tab).find(x => x.key === key)!, can, true)
    for (const [tab, key] of [['team-web', 't:websearch'], ['team-web', 't:webfetch_on'], ['team-modes', 't:images']] as const) {
      expect(control(tab, key, ADMIN), `admin ${key}`).toBe(true)
      expect(control(tab, key, MEMBER), `member ${key}`).toBe(false)
    }
    // The website list is its own part (WebsiteList.tsx), not a row: its Add and Remove follow the same brand-setting rule.
    expect(mayEditWebsites(ADMIN, true)).toBe(true)
    expect(mayEditWebsites(MEMBER, true)).toBe(false)
    expect(mayEditWebsites(undefined, true), 'no `me()` yet: fail closed').toBe(false)
  })
  it('Web access holds the website list as saved, in the section of the choice that uses it, and never as a text field', () => {
    const e = env()
    const { sections } = settingsPage('team-web', { ...e, agent: { ...e.agent, settings: { ...e.agent.settings, 't:webfetch': 'a.test\nb.test' } } })
    expect(sections.filter(x => x.websites !== undefined).map(x => [x.websites, x.rows.map(r => r.key)])).toEqual([['a.test\nb.test', ['t:webfetch_on']]])
    expect(sections.flatMap(x => x.rows).some(r => r.key === 't:webfetch')).toBe(false)
  })
})

describe('the spend fields (failures 3 to 5)', () => {
  it('the Spending cap page holds one Monthly cap and the Job budget, $25 by default; no other page has either', () => {
    const r = rows('team-spend')
    expect(r.filter(x => x.key === 's:cap').map(x => [x.title, x.type])).toEqual([['Monthly limit', 'money']])
    const job = r.filter(x => x.key === 's:job_cap')
    expect(job.map(x => [x.title, x.kind, x.type, x.defaultValue])).toEqual([['Limit for one background job', 'text', 'jobBudget', '$25']])
    expect(job[0].desc).toContain('Up to $100.')
    for (const tab of settingsTabs.filter(t => t !== 'team-spend')) expect(rows(tab).some(x => x.key === 's:cap' || x.key === 's:job_cap'), tab).toBe(false)
  })
  it('an Admin changes both, a Member neither', () => {
    const r = rows('team-spend')
    for (const key of ['s:cap', 's:job_cap']) {
      const row = r.find(x => x.key === key)!
      expect(allowance(row, ADMIN, true), key).toBe(true)
      expect(allowance(row, MEMBER, true), key).toBe(false)
    }
  })
  it('without the usage, a saved limit and alert can still be changed, and the ones in force wait for it', () => {
    const e = env()
    const limits = (settings: Record<string, string>) => settingsPage('team-spend', {
      ...e, agent: { ...e.agent, settings }, data: { ...e.data, resources: { ...e.data.resources, usage: { status: 'error' } } },
    }).sections.flatMap(s => s.rows).map(r => [r.title, r.value])
    expect(limits({})).toEqual([['Limit for one background job', '$25']])
    expect(limits({ 's:cap': '$300', 's:alert': '70%' }))
      .toEqual([['Monthly limit', '$300'], ['Alert', '70%'], ['Limit for one background job', '$25']])
  })
  it('the spend bar is the first thing on the Spending cap page: this month\'s spend and the cap', () => {
    const page = () => settingsPage('team-spend', env()).sections
    const bar = page()[0]!.spend!
    expect(page()[0]!.rows).toEqual([])
    expect(bar).toEqual({ month: 'November', spent: expect.stringMatching(/^\$/), cap: '$250', alertAt: 80, alert: '$200', pace: expect.stringContaining('limit'), meter: { fill: expect.any(Number), reached: false } })
    // The alert's mark follows the limit and the share saved here.
    const e = env()
    const moved = settingsPage('team-spend', { ...e, agent: { ...e.agent, settings: { ...e.agent.settings, 's:cap': '$1000', 's:alert': '50%' } } }).sections[0]!.spend!
    expect([moved.cap, moved.alertAt, moved.alert]).toEqual(['$1,000', 50, '$500'])
  })
  it("the bar shows the cap reached when the usage read says so for the same cap, not for a cap changed since (A3)", () => {
    const e = env()
    const settings = { ...e.agent.settings }
    delete (settings as Record<string, string>)['s:cap']
    const usage = e.data.usage
    const bar = (capReached: boolean, cap = usage.cap) => settingsPage('team-spend', { ...e, spent: { ...usage.total, minor: 0 }, agent: { ...e.agent, settings }, data: { ...e.data, usage: { ...usage, cap, capReached } } }).sections[0]!.spend!.meter
    expect(bar(false).reached).toBe(false)
    expect(bar(true).reached).toBe(true)
    // A cap typed since the read: the read's capReached was about another cap.
    const typed = { ...e, spent: { ...usage.total, minor: 0 }, agent: { ...e.agent, settings: { ...settings, 's:cap': '$9999' } }, data: { ...e.data, usage: { ...usage, capReached: true } } }
    expect(settingsPage('team-spend', typed).sections[0]!.spend!.meter.reached).toBe(false)
  })
  it('no limit set says so and what it means, with an empty field, and never $0', () => {
    const e = env()
    const settings = { ...e.agent.settings }
    delete (settings as Record<string, string>)['s:cap']
    const none = { ...e.data.usage.total, minor: 0 }
    const unset: typeof e = { ...e, spent: none, agent: { ...e.agent, settings }, data: { ...e.data, usage: { ...e.data.usage, total: none, cap: none, capReached: true } } }
    const { sections } = settingsPage('team-spend', unset)
    const row = sections.flatMap(s => s.rows).find(r => r.key === 's:cap')!
    expect([row.value, row.desc]).toEqual(['', "There's no limit yet, so nothing runs. Set one to start."])
    expect(sections[0]!.spend).toMatchObject({ cap: null, pace: 'No monthly limit is set' })
  })
  test.prop([fc.integer({ min: 1, max: 20_000 })])('the Job budget saves exactly what the server takes: $0.25 to $100', cents => {
    const r = checkField('jobBudget', (cents / 100).toFixed(2))
    const inRange = cents >= 25 && cents <= 10_000
    expect('value' in r, String(cents)).toBe(inRange)
    if ('value' in r) expect(parses('s:job_cap', r.value)).toBe(true)
    else expect(r.error).toBe('Enter an amount from $0.25 to $100.')
    // The server's own rule agrees on the same amount, in the field's saved form.
    expect(parses('s:job_cap', `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`)).toBe(inRange)
  })
  it('the edges and the typed forms', () => {
    expect(checkField('jobBudget', '$100')).toEqual({ value: '$100' })
    expect(checkField('jobBudget', '0.25')).toEqual({ value: '$0.25' })
    expect(checkField('jobBudget', '25')).toEqual({ value: '$25' })
    for (const bad of ['$100.01', '$0.24', '$0', '1e2', '-5', '', '$1,000']) expect('error' in checkField('jobBudget', bad), bad).toBe(true)
    // The monthly cap keeps its own bounds.
    expect(checkField('money', '$1,000')).toEqual({ value: '$1000' })
  })
})

describe('the spending alert row', () => {
  it('promises a post to the alerts channel only when one is set, and never an email', () => {
    const desc = (alertsChannel?: boolean) => {
      const e = env()
      return settingsPage('team-spend', { ...e, data: { ...e.data, usage: { ...e.data.usage, alertsChannel } } }).sections.flatMap(x => x.rows).find(x => x.key === 's:alert')!.desc
    }
    expect(desc(true)).toContain('your alerts channel gets a post')
    for (const d of [desc(false), desc()]) expect(d).not.toContain('channel')
    for (const d of [desc(true), desc(false)]) expect(d).toMatch(/^Admins hear about it(?!.*[Ee]mail)/)
  })
})
