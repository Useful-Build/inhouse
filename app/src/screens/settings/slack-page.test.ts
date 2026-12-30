// Settings, Notifications: which channel gets what, and the demo agent's save. The channels Inhouse may post in are on Slack's own
// page (tools/slack/SlackPage.test.ts). Ways it can fail:
//  1. the choice leaves out an open channel, or offers a shared or non-member one;
//  2. a pick saves another channel's id;
//  3. the page drops where alerts always go, who can read a channel, or the way to Slack's page;
//  4. it doesn't say that Slack isn't working or didn't answer, or offers nothing to do about it;
//  5. a brand without Slack is shown choices that can't work;
//  6. the demo saves a shared or non-member channel, or a stale save.
import { describe, expect, it, vi } from 'vitest'
import { testEnv } from './testing/env'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { settingsPage } = await import('./content')
const { hasSlack } = await import('./menu')
type Env = Parameters<typeof settingsPage>[1]
type View = Env['notify']
type Row = ReturnType<typeof settingsPage>['sections'][number]['rows'][number]

const LIST: NonNullable<View['list']> = { rev: 4, channels: [{ channelId: 'C0TEST0001', name: 'ops-alerts', alerts: true }, { channelId: 'C0TEST0002', name: 'general', alerts: false }], posting: { on: false } }
const AVAILABLE = [
  { channelId: 'C0TEST0001', name: 'ops-alerts' }, { channelId: 'C0TEST0002', name: 'general' }, { channelId: 'C0TEST0005', name: 'warehouse' },
  { channelId: 'C0TEST0003', name: 'partner', disabled: 'shared_channel' as const }, { channelId: 'C0TEST0006', name: 'design', disabled: 'not_member' as const },
]
function view(over: Partial<View> = {}) {
  const calls: string[] = []
  const said = (what: string) => (id: string | null) => { calls.push(`${what}:${id}`); return Promise.resolve(true) }
  const v: View = {
    status: 'ready', list: LIST, available: AVAILABLE, pickerError: null, pickerLoading: false, truncated: false, canEdit: true, busy: false,
    add: said('add'), remove: said('remove'), setAlerts: said('alerts'), setSummary: said('summary'), setPost: on => { calls.push(`post:${on}`); return Promise.resolve(true) }, retry: () => calls.push('retry'), ...over,
  }
  return { v, calls }
}
const env = (notify: View) => testEnv(agent, { notify })
const rows = (v: View) => settingsPage('team-slack', env(v)).sections.flatMap(s => s.rows)

describe('Slack notifications', () => {
  it('an Admin picks from every open channel, listed or not, for the alerts and for the summary', () => {
    const { v, calls } = view({ list: { ...LIST, posting: { on: true, perDay: 50 } } })
    const r = rows(v)
    for (const title of ['Alerts', 'Morning summary']) expect(r.find(x => x.title === title)!.options, title).toEqual(['Off', '#ops-alerts', '#general', '#warehouse'])
    const [alerts, summary] = ['Alerts', 'Morning summary'].map(t => r.find(x => x.title === t)!) as [Row, Row]
    expect([alerts.value, summary.value]).toEqual(['#ops-alerts', 'Off'])
    for (const pick of ['#general', '#warehouse', 'Off']) { void alerts.save!(pick); void summary.save!(pick) }
    expect(calls).toEqual(['alerts:C0TEST0002', 'summary:C0TEST0002', 'alerts:C0TEST0005', 'summary:C0TEST0005', 'alerts:null', 'summary:null'])
    // Whoever may change the list may use both.
    expect([alerts.can, summary.can]).toEqual(['editBrandSettings', 'editBrandSettings'])
  })

  it('says where alerts always go in every state, and beside the choices who can read a channel and where the rest is', () => {
    const opened: string[] = []
    for (const status of ['loading', 'error', 'ready'] as const) {
      const e = env(view({ status }).v)
      const p = settingsPage('team-slack', { ...e, open: { ...e.open, tool: k => opened.push(k) } })
      expect(p.lead, status).toContain('Approvals and problems always show under the bell.')
      const foot = p.sections.find(s => s.foot)
      expect(foot?.foot?.startsWith("Everyone in a channel can read what's posted, guests included."), status).toBe(status === 'ready' ? true : undefined)
      foot?.footLink?.onClick()
    }
    expect(opened).toEqual(['slack'])
  })

  it("says when the channels couldn't be read, with a way to try again, and offers no choice", () => {
    const { v, calls } = view({ status: 'error', list: null })
    const r = rows(v)
    expect(r.map(x => [x.title, x.value])).toEqual([["Couldn't load the channels", 'Try again']])
    r[0]!.onClick!()
    expect(calls).toEqual(['retry'])
    expect(rows(view({ status: 'loading', list: null }).v)).toEqual([])
  })

  it("says when Slack isn't working or didn't answer, and what to do about each; the listed channels stay to choose from", () => {
    const opened: string[] = []
    const of = (pickerError: View['pickerError']) => {
      const { v, calls } = view({ pickerError, available: null })
      const e = env(v)
      const r = settingsPage('team-slack', { ...e, open: { ...e.open, tool: k => opened.push(k) } }).sections.flatMap(s => s.rows)
      expect(r.find(x => x.title === 'Alerts')!.options).toEqual(['Off', '#ops-alerts', '#general'])
      r.at(-1)!.onClick!()
      return { said: [r.at(-1)!.title, r.at(-1)!.value], calls }
    }
    expect(of('disconnected')).toEqual({ said: ["Slack isn't working", 'Open Slack'], calls: [] })
    expect(opened).toEqual(['slack'])
    expect(of('unavailable')).toEqual({ said: ["Couldn't read your other channels", 'Try again'], calls: ['retry'] })
  })
})

describe("the demo agent's channel list", () => {
  it('saves open channels, refuses a shared or non-member one and a stale rev', async () => {
    const start = await agent.listNotifyChannels()
    const saved = await agent.saveNotifyChannels({ channelIds: ['C0DEMO0001', 'C0DEMO0002'], alertsChannelId: 'C0DEMO0001', ifRev: start.rev })
    // A fresh demo lists #ops-alerts, with the agent's posts switched on (issue 653).
    expect(start).toEqual({ rev: 0, channels: [{ channelId: 'C0DEMO0001', name: 'ops-alerts', alerts: false }], posting: { on: true, perDay: 50 } })
    // The demo's person is an admin, so their mark gives the alerts channel its standing permission, up to the posting limit.
    const permission = { id: expect.stringMatching(/^pg_/), scope: '#ops-alerts', perDay: 50 }
    expect(saved).toEqual({ rev: start.rev + 1, channels: [{ channelId: 'C0DEMO0001', name: 'ops-alerts', alerts: true, permission }, { channelId: 'C0DEMO0002', name: 'warehouse', alerts: false }], posting: { on: true, perDay: 50 } })
    await expect(agent.saveNotifyChannels({ channelIds: ['C0DEMO0003'], ifRev: saved.rev })).rejects.toMatchObject({ code: 'conflict', reason: 'shared_channel' })
    await expect(agent.saveNotifyChannels({ channelIds: ['C0DEMO0004'], ifRev: saved.rev })).rejects.toMatchObject({ code: 'conflict', reason: 'not_member' })
    await expect(agent.saveNotifyChannels({ channelIds: [], ifRev: start.rev })).rejects.toMatchObject({ code: 'conflict', current: { rev: saved.rev } })
    expect(await agent.listNotifyChannels()).toEqual(saved)
  })
})

describe('without Slack', () => {
  const at = (tools: { connected: string[]; channels: { key: string }[] }) => {
    const opened: string[] = []
    const e = env(view().v)
    return { page: settingsPage('team-slack', { ...e, data: { ...e.data, tools: { ...e.data.tools, ...tools } as typeof e.data.tools }, open: { ...e.open, tool: k => opened.push(k) } }), opened }
  }
  it('a brand without Slack is offered to connect it, and no channel; with it as a tool or a channel, the choices show', () => {
    const none = { connected: ['shopify'], channels: [] }
    expect(hasSlack(none)).toBe(false)
    const { page: p, opened } = at(none)
    const [connect, ...others] = p.sections.flatMap(s => s.rows)
    expect([connect!.title, connect!.value, others]).toEqual(["Slack isn't connected", 'Connect Slack', []])
    connect!.onClick!()
    expect(opened).toEqual(['slack'])
    for (const t of [{ connected: ['slack'], channels: [] }, { connected: [], channels: [{ key: 'slack' }] }]) {
      expect(hasSlack(t)).toBe(true)
      expect(at(t).page.sections.flatMap(s => s.rows).map(r => r.title)).toContain('Alerts')
    }
  })
  it("before the tools are read, says nothing of whether it's connected", () => {
    const e = env(view().v)
    const p = settingsPage('team-slack', { ...e, data: { ...e.data, resources: { ...e.data.resources, tools: { status: 'loading' } } } })
    expect(p.sections.map(s => [s.needs, s.rows])).toEqual([[['tools'], []]])
  })
})
