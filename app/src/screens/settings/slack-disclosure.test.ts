// Settings, Notifications: choosing where alerts go also gives an auto-approval to post there. Ways it can fail:
//  1. an admin can choose the alerts channel while posting is on without the page asking first, in words that say it lets
//     Inhouse post there without asking, up to the effective daily limit;
//  2. the limit shown isn't the one the server says is in force (the list's `posting.perDay`, or the permission's own);
//  3. while posting is off the page shows a limit as live, or doesn't say "once posting to Slack is turned on";
//  4. the page doesn't say whether an auto-approval exists now, or an admin can't reach Auto-approvals from it to remove it;
//  5. the morning summary is given a channel without a word on when it posts and under whose name, or with posting off.
import { describe, expect, it, vi } from 'vitest'
import { testEnv } from './testing/env'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { alertsDisclosure, settingsPage } = await import('./content')
type Env = Parameters<typeof settingsPage>[1]
type View = Env['notify']
type List = NonNullable<View['list']>

const saved = () => Promise.resolve(true)
const ON = { on: true, perDay: 20 } as const
const OFF = { on: false } as const
const PERMISSION = { id: 'pg_AAAAAAAAAAAAAAAAAAAAAA', scope: '#ops-alerts', perDay: 20 }
const list = (posting: List['posting'], permission = false): List => ({
  rev: 4, posting,
  channels: [{ channelId: 'C0TEST0001', name: 'ops-alerts', alerts: true, ...(permission ? { permission: PERMISSION } : {}) }, { channelId: 'C0TEST0002', name: 'general', alerts: false }],
})
const view = (l: List): View => ({
  status: 'ready', list: l, available: [], pickerError: null, pickerLoading: false, truncated: false, canEdit: true, busy: false,
  add: saved, remove: saved, setAlerts: saved, setSummary: saved, retry: () => {},
})
function page(l: List) {
  const opened: string[] = []
  const data = agent.read()
  const e = testEnv(agent, { data: { ...data, tools: { ...data.tools, connected: ['slack'] } }, open: { settings: t => opened.push(t), usage: () => {}, tool: () => {} }, notify: view(l) })
  return { rows: settingsPage('team-slack', e).sections.flatMap(s => s.rows), opened }
}
const row = (l: List, title: string) => page(l).rows.find(r => r.title === title)
const TAKE_BACK = 'You can take that back in Auto-approvals.'
const N27 = (n: number) => `Everyone in #general can read them. Inhouse can also post there without asking, up to ${n} messages a day. ${TAKE_BACK}`

describe('setting the alerts channel (failures 1 and 2)', () => {
  it('an admin is asked before a channel gets the alerts, in words with the effective limit; Off is saved at once', () => {
    const alerts = row(list(ON), 'Alerts')!
    expect([alerts.value, alerts.options]).toEqual(['#ops-alerts', ['Off', '#ops-alerts', '#general']])
    // It gives something, so the question's action is a normal one, not the destructive colour.
    expect(alerts.confirm!('#general')).toEqual({ title: 'Send alerts to #general?', text: N27(20), action: 'Send alerts there', gives: true })
    expect(alerts.confirm!('Off')).toBeNull()
  })
  it('the limit is the one the list says (the smaller of the permission and the ceiling, worked out by the server)', () => {
    for (const perDay of [1, 50, 1200]) expect(row(list({ on: true, perDay }), 'Alerts')!.confirm!('#general')!.text).toBe(N27(perDay))
  })
})

describe('while posting is off (failure 3)', () => {
  it('says "once posting to Slack is turned on", and shows no number', () => {
    const { rows } = page(list(OFF))
    const asked = rows.find(r => r.title === 'Alerts')!.confirm!('#general')!.text
    expect(asked).toBe(`Everyone in #general can read them. Inhouse can also post there without asking once posting to Slack is turned on. ${TAKE_BACK}`)
    expect(asked).toBe(alertsDisclosure('#general', OFF))
    for (const r of rows) expect(`${r.title} ${r.desc}`, r.title).not.toMatch(/\d/)
  })
})

describe("the alerts channel's row (failure 4)", () => {
  it('with an auto-approval: says so with its limit, and an admin gets a way to Auto-approvals', () => {
    const { rows, opened } = page(list(ON, true))
    const held = rows.find(r => r.title === 'Post there without asking')!
    expect([held.kind, held.value, held.desc]).toEqual(['button', 'See auto-approvals', 'On. Inhouse can also send its own messages to #ops-alerts, up to 20 a day.'])
    held.onClick!()
    expect(opened).toEqual(['you-permissions'])
  })
  it('without one: says Inhouse asks first while posting is on, and nothing while it is off', () => {
    const asks = row(list(ON), 'Post there without asking')!
    expect([asks.kind, asks.value, asks.desc]).toEqual(['value', 'Asks first', 'Off. Inhouse asks before it sends its own messages to #ops-alerts.'])
    expect(row(list(OFF), 'Post there without asking')).toBeUndefined()
  })
})

describe('the morning summary', () => {
  const summary = (l: List) => row(l, 'Morning summary')!
  const picked = (on: boolean, posting: List['posting'] = ON): List => { const l = list(posting); return { ...l, channels: l.channels.map(c => (c.name === 'general' ? { ...c, summary: { on } } : c)) } }
  it('says when it posts and under whose name before a channel is picked, and asks first', () => {
    const r = summary(list(ON))
    expect([r.value, r.options]).toEqual(['Off', ['Off', '#ops-alerts', '#general']])
    expect(r.desc).toContain('once a day after the first store check')
    expect(r.confirm!('#general')).toMatchObject({ title: 'Post the morning summary in #general?', text: expect.stringContaining("once a day without asking, as Inhouse, or under the name of whoever connected Slack if Inhouse can't post there"), gives: true })
    expect(r.confirm!('Off')).toBeNull()
  })
  it("says when it can't post: its permission ended, or Slack posting is off (then only None is offered)", () => {
    expect(summary(picked(true)).value).toBe('#general')
    expect(summary(picked(true)).desc).not.toContain("isn't posting")
    expect(summary(picked(false)).desc).toContain("isn't posting now")
    const off = summary(list(OFF))
    expect(off.options).toEqual(['Off'])
    expect(off.desc).toContain("can't post until posting to Slack is turned on")
    // One picked before posting went off can still be turned off.
    expect([summary(picked(true, OFF)).value, summary(picked(true, OFF)).options]).toEqual(['#general', ['Off', '#general']])
  })
})
