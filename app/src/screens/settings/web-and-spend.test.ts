// The web switches and the two spend fields on the Settings pages. Ways it can fail, written first:
//  1. a web switch saves under another key, or with the wrong fallback when no row is stored (search off so existing brands don't flip, reading pages on);
//  2. an Admin can't flip a web switch or edit the list of websites it may read (an Admin's), or a Member can (only
//     an Admin's mode opens every public website);
//  3. the Job budget field saves a value the server refuses (under the $0.25 start hold, over the $100 ceiling), or
//     refuses one it takes; its default isn't $25;
//  4. the Monthly cap is shown twice, or the Job budget sits on another page than the Monthly cap;
//  5. a Member gets a control on either spend field.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it, vi } from 'vitest'
import type { Can } from '../../agent/types'
import { testEnv } from './testing/env'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { checkField, settingsPage } = await import('./content')
const { allowance, mayEditWebsites } = await import('./allowance')
const { settingSpec } = await import('../../../shared/contract/settings')
const { CAN_KEYS } = await import('../../../shared/contract/keys')

const env = (product: boolean) => testEnv(agent, { product })
const rows = (tab: string, product: boolean) => settingsPage(tab, env(product)).sections.flatMap(s => s.rows)
const canOf = (on: readonly string[]): Can => Object.fromEntries(CAN_KEYS.map(k => [k, on.includes(k)])) as Can
/** What `me().can` says for each role (server/auth: an Admin edits brand and technical settings). */
const ADMIN = canOf(['editBrandSettings', 'editTechnical', 'invite'])
const MEMBER = canOf([])
const parses = (key: string, v: unknown) => settingSpec(key)!.value.safeParse(v).success

describe('the web switches (failures 1 and 2)', () => {
  for (const product of [true, false]) {
    it(`sit on the Inhouse agent page with their keys and defaults (${product ? 'product' : 'demo'})`, () => {
      const r = rows('team-agent', product)
      const search = r.find(x => x.title === 'Search the web')!
      const read = r.find(x => x.title === 'Read web pages')!
      expect([search.kind, search.key, search.def]).toEqual(['toggle', 't:websearch', false])
      expect([read.kind, read.key, read.def]).toEqual(['toggle', 't:webfetch_on', true])
      const images = r.find(x => x.title === 'Make images')!
      expect([images.kind, images.key, images.def]).toEqual(['toggle', 't:images', true])
      for (const k of ['t:websearch', 't:webfetch_on', 't:images']) {
        expect(settingSpec(k)!.scope, k).toBe('brand')
      }
    })
  }
  it('the Make images row says when it is switched off, and when it is on but nothing is set up to make them', () => {
    const e = env(true)
    const desc = (on: boolean | undefined, imagesReady: boolean | undefined) => settingsPage('team-agent', {
      ...e, agent: { ...e.agent, toggles: on === undefined ? {} : { 't:images': on } }, data: { ...e.data, imagesReady },
    }).sections.flatMap(s => s.rows).find(r => r.key === 't:images')!.desc
    // Not known (an older server) is never told as a fault.
    for (const ready of [true, undefined]) for (const on of [true, undefined]) expect(desc(on, ready)).toMatch(/^Allow your Inhouse agent to make and edit images\./)
    for (const on of [true, undefined]) expect(desc(on, false)).toMatch(/^Switched on, but image making isn't set up for this workspace yet\. Write to Inhouse support/)
    for (const ready of [true, false, undefined]) expect(desc(false, ready)).toMatch(/^Switched off\./)
  })
  it('the Make images row says the provider refused, why and who to write to, unless it is off or not set up at all', () => {
    const e = env(true)
    const desc = (imageRefusal: 'credits' | 'login' | 'access', imagesReady = true, on = true) => settingsPage('team-agent', {
      ...e, agent: { ...e.agent, toggles: { 't:images': on } }, data: { ...e.data, imagesReady, imageRefusal },
    }).sections.flatMap(s => s.rows).find(r => r.key === 't:images')!.desc
    expect(desc('credits')).toMatch(/^On, but not working: the image provider says there are no credits left\. Write to Inhouse support/)
    expect(desc('login')).toMatch(/^On, but not working: the image provider didn't accept the login\. Write to Inhouse support/)
    expect(desc('access')).toMatch(/^On, but not working: the image provider doesn't allow it for this workspace\. Write to Inhouse support/)
    expect(desc('credits', false)).toMatch(/^Switched on, but image making isn't set up/)
    expect(desc('credits', true, false)).toMatch(/^Switched off\./)
  })
  it('an Admin flips both and edits the website list, a Member none', () => {
    const r = rows('team-agent', true)
    const control = (title: string, can: Can) => allowance(r.find(x => x.title === title)!, can, true)
    for (const title of ['Search the web', 'Read web pages', 'Make images']) {
      expect(control(title, ADMIN), `admin ${title}`).toBe(true)
      expect(control(title, MEMBER), `member ${title}`).toBe(false)
    }
    // The website list is its own section (WebsiteList.tsx), not a row: its Add and Remove follow the same brand-setting rule.
    expect(mayEditWebsites(ADMIN, true)).toBe(true)
    expect(mayEditWebsites(MEMBER, true)).toBe(false)
    expect(mayEditWebsites(undefined, true), 'no `me()` yet: fail closed').toBe(false)
  })
  it('the Inhouse agent page draws the website list as a section after the web switches, with the saved list and whether any site is open', () => {
    for (const product of [true, false]) {
      const sections = settingsPage('team-agent', env(product)).sections
      const at = sections.findIndex(x => x.websites)
      expect(at, 'the list has a section').toBeGreaterThan(sections.findIndex(x => x.rows.some(r => r.key === 't:webfetch_on')))
      expect(sections[at]!.rows).toEqual([])
      expect(sections[at]!.websites).toEqual({ saved: expect.any(String), open: false })
      expect(sections.flatMap(x => x.rows).some(r => r.key === 't:webfetch'), 'no textarea row any more').toBe(false)
    }
  })
})

describe('the spend fields (failures 3 to 5)', () => {
  it('the Spending cap page holds one Monthly cap and the Job budget, $25 by default; no other page has either', () => {
    for (const product of [true, false]) {
      const r = rows('team-spend', product)
      expect(r.filter(x => x.key === 's:cap').map(x => [x.title, x.type])).toEqual([['Monthly spending limit', 'money']])
      const job = r.filter(x => x.key === 's:job_cap')
      expect(job.map(x => [x.title, x.kind, x.type, x.defaultValue])).toEqual([['Per-job limit', 'text', 'jobBudget', '$25']])
      expect(job[0].desc).not.toMatch(/[–—]/)
      for (const tab of ['team-agent', 'team-data', 'you-general']) expect(rows(tab, product).some(x => x.key === 's:cap' || x.key === 's:job_cap'), tab).toBe(false)
    }
  })
  it('an Admin changes both, a Member neither', () => {
    const r = rows('team-spend', true)
    for (const key of ['s:cap', 's:job_cap']) {
      const row = r.find(x => x.key === key)!
      expect(allowance(row, ADMIN, true), key).toBe(true)
      expect(allowance(row, MEMBER, true), key).toBe(false)
    }
  })
  it('without the usage, a saved limit and alert can still be changed, and the ones in force wait for it', () => {
    const e = env(true)
    const limits = (settings: Record<string, string>) => settingsPage('team-spend', {
      ...e, agent: { ...e.agent, settings }, data: { ...e.data, resources: { ...e.data.resources, usage: { status: 'error' } } },
    }).sections.find(s => s.label === 'Limits and currency')!.rows.map(r => [r.title, r.value])
    expect(limits({})).toEqual([['Per-job limit', '$25'], ['Display currency', 'USD ($)']])
    expect(limits({ 's:cap': '$300', 's:alert': '70%' }))
      .toEqual([['Monthly spending limit', '$300'], ['Per-job limit', '$25'], ['Spending alert', '70%'], ['Display currency', 'USD ($)']])
  })
  it('the spend bar is the first thing on the Spending cap page: this month\'s spend and the cap', () => {
    const page = () => settingsPage('team-spend', env(true)).sections
    const bar = page()[0]!.spend!
    expect(page()[0]!.rows).toEqual([])
    expect(Object.keys(bar).sort()).toEqual(['cap', 'meter', 'month', 'spent'])
    expect(Object.keys(bar.meter).sort()).toEqual(['fill', 'reached'])
  })
  it("the bar shows the cap reached when the usage read says so for the same cap, not for a cap changed since (A3)", () => {
    const e = env(true)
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
      const e = env(true)
      return settingsPage('team-spend', { ...e, data: { ...e.data, usage: { ...e.data.usage, alertsChannel } } }).sections.flatMap(x => x.rows).find(x => x.title === 'Spending alert')!.desc
    }
    expect(desc(true)).toContain('posts to your alerts channel')
    for (const d of [desc(false), desc()]) expect(d).not.toContain('channel')
    for (const d of [desc(true), desc(false)]) expect(d).toMatch(/^Notifies admins(?!.*[Ee]mail)/)
  })
})
