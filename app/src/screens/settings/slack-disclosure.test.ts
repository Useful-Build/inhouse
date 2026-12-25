// Settings, Slack notifications: before `slack.channel.post` opens, the page says that setting a channel as the alerts
// channel turns on an auto-approval to post there. Ways it can fail:
//  1. an admin can set the alerts channel while posting is on without the page saying, in the page's words and before the
//     save, that it lets the agent post there without asking, up to the effective daily limit;
//  2. the limit shown isn't the one the server says is in force (the list's `posting.perDay`, or the permission's own);
//  3. while posting is off the page shows a limit as live, or doesn't say "once Slack posting is turned on";
//  4. the alerts channel's row doesn't say whether an auto-approval exists now, or an admin can't reach Auto-approvals from it
//     to remove it (or someone who can't remove it there is sent there).
import { describe, expect, it, vi } from 'vitest'
import type { Me } from '../../../shared/contract/me'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { alertsDisclosure, settingsPage } = await import('./content')
type Env = Parameters<typeof settingsPage>[1]
type View = Env['notify']
type List = NonNullable<View['list']>

const noop = () => {}
const ON = { on: true, perDay: 20 } as const
const OFF = { on: false } as const
const PERMISSION = { id: 'pg_AAAAAAAAAAAAAAAAAAAAAA', scope: '#ops-alerts', perDay: 20 }
const list = (posting: List['posting'], permission = false): List => ({
  rev: 4, posting,
  channels: [{ channelId: 'C0TEST0001', name: 'ops-alerts', alerts: true, ...(permission ? { permission: PERMISSION } : {}) }, { channelId: 'C0TEST0002', name: 'general', alerts: false }],
})
const view = (l: List, canEdit = true): View => ({
  status: 'ready', list: l, available: [], pickerError: null, pickerLoading: false, truncated: false, canEdit, busy: false,
  add: noop, remove: noop, setAlerts: noop, setSummary: noop, retry: noop,
})
const meAs = (role: Me['role']): Me => ({ ...agent.me()!, role })
function page(v: View, role: Me['role'], product = true) {
  const opened: string[] = []
  const e: Env = {
    agent: agent.getSnapshot(), data: { ...agent.read(), tools: { ...agent.read().tools, connected: ['slack'] } }, spent: agent.read().usage.total, phone: false,
    openPop: noop, openSettings: t => opened.push(t), newChat: noop, goSkills: noop, togglePause: noop,
    theme: 'system', setTheme: noop, toast: noop, forget: noop, download: noop, setRole: noop,
    me: meAs(role), invite: noop, removeMember: noop, product, loadingMore: false, loadMore: noop, exportFromServer: null, exportDataFromServer: null, notify: v,
  }
  const p = settingsPage('team-slack', e)
  return { rows: p.sections.flatMap(s => s.rows), opened }
}
const ALERTS = 'Where approvals, questions and issues are posted.'
const N27 = (n: number) => `${ALERTS} Picking a channel also turns on auto-approval for up to ${n} messages a day there.`

describe('setting the alerts channel (failures 1 and 2)', () => {
  it('an admin reads the words with the effective limit beside the choice, and is asked before a new channel saves', () => {
    const { rows } = page(view(list(ON)), 'admin')
    const alerts = rows.find(r => r.title === 'Alerts channel')!
    expect(alerts.desc).toBe(N27(20))
    // It gives something, so the question's action is a normal one, not the destructive colour.
    expect(alerts.confirm!('#general')).toEqual({ title: 'Set #general as your alerts channel?', text: N27(20), action: 'Set alerts channel', gives: true })
    // Keeping the channel where it is, or taking it off, gives nothing: no question.
    expect(alerts.confirm!('#ops-alerts')).toBeNull()
    expect(alerts.confirm!('None')).toBeNull()
  })
  it('the limit is the one the list says (the smaller of the permission and the ceiling, worked out by the server)', () => {
    for (const perDay of [1, 50, 1200]) expect(page(view(list({ on: true, perDay })), 'admin').rows.find(r => r.title === 'Alerts channel')!.desc).toBe(N27(perDay))
  })
})

describe('while posting is off (failure 3)', () => {
  it('says "once Slack posting is turned on", shows no number and asks nothing', () => {
    const { rows } = page(view(list(OFF)), 'admin')
    const alerts = rows.find(r => r.title === 'Alerts channel')!
    expect(alerts.desc).toBe(`${ALERTS} Picking a channel turns on auto-approval once Slack posting is turned on.`)
    expect(alerts.confirm).toBeUndefined()
    const row = rows.find(r => r.title === '#ops-alerts')!
    expect(row.desc).toContain('until Slack posting is turned on')
    for (const r of rows) expect(`${r.title} ${r.desc}`, r.title).not.toMatch(/\d+ messages a day/)
    expect(alertsDisclosure(OFF)).not.toMatch(/\d/)
  })
})

describe("the alerts channel's row (failure 4)", () => {
  it('with an auto-approval: says so with its limit, and an admin gets a way to Auto-approvals', () => {
    const { rows, opened } = page(view(list(ON, true)), 'admin')
    expect(rows.find(r => r.title === '#ops-alerts')!.desc).toBe('Alerts channel. Auto-approval is on: your Inhouse agent can post here without asking, up to 20 messages a day. Approvals, questions and issues also post here.')
    const held = rows.find(r => r.title === 'Auto-approval')!
    expect([held.kind, held.value, held.desc]).toEqual(['button', 'Open auto-approvals', 'Your Inhouse agent can post to #ops-alerts without asking. Remove this in Auto-approvals.'])
    held.onClick!()
    expect(opened).toEqual(['you-permissions'])
  })
  it("a member reads that it exists, with no button to a list they can't remove it from", () => {
    const held = page(view(list(ON, true)), 'member').rows.find(r => r.title === 'Auto-approval')!
    expect([held.kind, held.desc]).toEqual(['value', 'Your Inhouse agent can post to #ops-alerts without asking. Ask an admin to remove it.'])
  })
  it('without one: says the agent asks first while posting is on; no Auto-approval row', () => {
    const { rows } = page(view(list(ON)), 'member')
    expect(rows.find(r => r.title === '#ops-alerts')!.desc).toBe('Alerts channel. Approvals, questions and issues post here. Your Inhouse agent asks before posting other messages.')
    expect(rows.some(r => r.title === 'Auto-approval')).toBe(false)
    expect(rows.find(r => r.title === 'Agent messages')!.desc).toContain('unless auto-approval is on')
  })
})

describe('the morning summary', () => {
  const row = (l: List) => page(view(l), 'admin').rows.find(r => r.title === 'Morning summary')!
  const picked = (on: boolean): List => { const l = list(ON); return { ...l, channels: l.channels.map(c => (c.name === 'general' ? { ...c, summary: { on } } : c)) } }
  it('says when it posts and under whose name before a channel is picked, and asks first', () => {
    const r = row(list(ON))
    expect([r.value, r.options]).toEqual(['None', ['None', '#ops-alerts', '#general']])
    expect(r.desc).toContain("once a day without asking, as Inhouse, or under the name of whoever connected Slack if Inhouse can't post there")
    expect(r.confirm!('#general')).toMatchObject({ title: 'Post the morning summary in #general?', text: expect.stringContaining("as Inhouse, or under the name of whoever connected Slack if Inhouse can't post there"), gives: true })
    expect(r.confirm!('None')).toBeNull()
  })
  it("says when it can't post: its permission ended, or Slack posting is off (then only None is offered)", () => {
    expect(row(picked(true)).value).toBe('#general')
    expect(row(picked(false)).desc).toContain("isn't posting now")
    const off = row(list(OFF))
    expect(off.options).toEqual(['None'])
    expect(off.desc).toContain("can't post until Slack posting is turned on")
  })
})

describe('the demo (failure 6)', () => {
  it("says what the product says, for every posting state, permission and viewer: the product's disclosure, the limit and the way to Auto-approvals", () => {
    const words = (l: List, role: Me['role'], product: boolean) => page(view(l), role, product).rows.map(r => [r.title, r.desc, r.kind, r.value, r.confirm?.('#general') ?? null])
    for (const posting of [ON, OFF]) for (const permission of [false, true]) for (const role of ['admin', 'member'] as const) {
      expect(words(list(posting, permission), role, false), `${posting.on} ${permission} ${role}`).toEqual(words(list(posting, permission), role, true))
    }
    const { rows } = page(view(list(ON, true)), 'admin', false)
    expect(rows.find(r => r.title === 'Alerts channel')!.desc).toContain('up to 20 messages a day')
    expect(rows.find(r => r.title === 'Auto-approval')!.value).toBe('Open auto-approvals')
  })
})
