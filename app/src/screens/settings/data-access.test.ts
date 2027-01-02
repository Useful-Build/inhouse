// Data and privacy: how long things are kept and Export, as each kind of viewer sees them. Ways it can fail:
//  1. a Member gets a retention dropdown;
//  2. an Admin gets the periods as a dropdown;
//  3. a shorter period, which deletes what is older for good, is saved without asking, or a longer one asks;
//  4. a Member is offered Export (route 95 is Admins);
//  5. the product's Export builds a file in the page instead of starting the server's download, or the demo's reaches a
//     server or holds no sample;
//  5b. the product says the export is downloading before its check (route 96) passed, or a refusal (too big, a grant
//     that ended, storage down) shows nothing, or raw text, instead of a plain sentence;
//  6. the demo's sample isn't the product export's shape: no header first, no end line last, or counts that disagree.
import { SUPPORT_EMAIL, SUPPORT_NAME } from '../../../shared/support-contact'
import { describe, expect, it, vi } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import { CAN_KEYS } from '../../../shared/contract/keys'
import type { Can, Me, MemberRecord } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { testEnv } from './testing/env'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { exportRefused, settingsPage } = await import('./content')
const { allowance } = await import('./allowance')
const { demoExport } = await import('./demo-export')
type Env = Parameters<typeof settingsPage>[1]

const env = (over: Partial<Env> = {}) => testEnv(agent, over)
const rows = (e: Env) => settingsPage('team-data', e).sections.flatMap(s => s.rows)
const row = (e: Env, title: string) => {
  const r = rows(e).find(x => x.title === title)
  if (!r) throw new Error(`no row ${title}`)
  return r
}
/** A signed-in viewer with these `can` keys (the server's answers for each role, server/auth/matrix.test.ts). */
const viewer = (role: Me['role'], on: readonly string[]): Me => ({
  ...agent.me()!, role, can: Object.fromEntries(CAN_KEYS.map(k => [k, on.includes(k)])) as Can,
})
const ADMIN = viewer('admin', ['invite', 'changeRole', 'remove', 'editBrandSettings', 'editTechnical', 'approveMemory', 'exportData'])
const MEMBER = viewer('member', [])

describe('the retention row', () => {
  it('a Member reads both periods as text', () => {
    for (const title of ['Tasks', 'Activity']) {
      const r = row(env({ me: MEMBER }), title)
      expect(allowance(r, MEMBER.can, true), title).toBe(false)
    }
  })
  it('an Admin gets both dropdowns, with the five periods', () => {
    const me = ADMIN
    for (const title of ['Tasks', 'Activity']) {
      const r = row(env({ me }), title)
      expect(allowance(r, me.can, true), title).toBe(true)
      expect(r.options).toEqual(['3 months', '6 months', '12 months', '24 months', 'Until deleted'])
    }
  })
  it('a shorter period asks before it deletes what is older, for the period in force; a longer one or the same is saved at once', () => {
    const settings = { ...agent.getSnapshot().settings, 'd:chats': '6 months' }
    const ask = row(env({ agent: { ...agent.getSnapshot(), settings } }), 'Tasks').confirm!
    expect(ask('3 months')).toMatchObject({ title: 'Delete tasks older than 3 months?', text: expect.stringContaining("can't be undone"), action: 'Delete older tasks' })
    for (const v of ['6 months', '12 months', '24 months', 'Until deleted']) expect(ask(v), v).toBeNull()
    // Nothing saved yet is 12 months.
    const fresh = row(env({ agent: { ...agent.getSnapshot(), settings: {} } }), 'Activity')
    expect(fresh.value).toBe('12 months')
    expect([fresh.confirm!('6 months')?.action, fresh.confirm!('24 months')]).toEqual(['Delete older activity', null])
  })
})

describe('Download CSV in the product', () => {
  const download = (e: ReturnType<typeof env>) => settingsPage('team-audit', e).action!.onClick!()
  it.each([
    ['storage down', new AgentError('unavailable', 'x'), "The change history didn't download. Try again in a minute."],
    ['a refusal', new AgentError('forbidden', 'x'), "You can't download the change history."],
    ['no connection', new AgentError('offline', 'x'), "You're offline, so the change history didn't download. Try again once you're connected."],
  ])('says %s on the page', async (_, err, text) => {
    const toast = vi.fn()
    download(env({ exportFromServer: () => Promise.reject(err), toast }))
    await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce())
    expect(toast.mock.calls[0][0]).toBe(text)
  })
})

describe('Export workspace data', () => {
  it('is offered to an Admin, never to a Member', () => {
    const r = row(env(), 'Export')
    expect(r.can).toBe('exportData')
    expect(allowance(r, ADMIN.can, true)).toBe(true)
    expect(allowance(r, MEMBER.can, true)).toBe(false)
  })
  it('in the product, starts the server download and says it can take a while once it has started; nothing is built here', async () => {
    let started!: () => void
    const server = vi.fn(() => new Promise<void>(r => { started = r })), download = vi.fn(), toast = vi.fn()
    row(env({ exportDataFromServer: server, download, toast }), 'Export').onClick!()
    expect(server).toHaveBeenCalledOnce()
    expect(download).not.toHaveBeenCalled()
    // The check hasn't answered yet: nothing claims a download.
    await Promise.resolve()
    expect(toast).not.toHaveBeenCalled()
    started()
    await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce())
    expect(toast.mock.calls[0][0]).toBe('Your export is downloading. Big brands can take a few minutes.')
  })
  it.each([
    ['too big for one download', new AgentError('conflict', 'x', { reason: 'too_large' }), `Your workspace has too much data for a single download. Email ${SUPPORT_NAME} at ${SUPPORT_EMAIL} to request an export.`],
    ['a refusal', new AgentError('forbidden', 'x'), "You can't export this brand's data."],
    ['storage down', new AgentError('unavailable', 'x'), "The export didn't start. Try again in a minute."],
    ['no connection', new AgentError('offline', 'x'), "The export didn't start. Try again in a minute."],
  ])('in the product, a check refused as %s says so plainly and never that it is downloading', async (_, err, text) => {
    const toast = vi.fn()
    row(env({ exportDataFromServer: () => Promise.reject(err), toast }), 'Export').onClick!()
    await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce())
    expect(toast.mock.calls[0][0]).toBe(text)
    expect(exportRefused(err)).toBe(text)
  })
  it('in the demo, downloads an invented sample in the export\'s shape and says so', () => {
    const download = vi.fn(), toast = vi.fn()
    row(env({ download, toast }), 'Export').onClick!()
    expect(download).toHaveBeenCalledOnce()
    const [file, text, type] = download.mock.calls[0] as [string, string, string]
    expect(file).toMatch(/^inhouse-export-\d{4}-\d{2}-\d{2}\.ndjson$/)
    expect(type).toBe('application/x-ndjson')
    const lines = text.trimEnd().split('\n').map(l => JSON.parse(l) as Record<string, unknown>)
    expect(lines[0]).toMatchObject({ format: 1, kind: 'brand', sample: true })
    expect(lines.at(-1)).toMatchObject({ end: true })
    expect(toast.mock.calls[0][0]).toBe('Sample export downloaded. The demo uses invented data.')
  })
})

describe('the demo sample (property)', () => {
  const member = fc.record({
    id: fc.stringMatching(/^m_[a-z]{1,8}$/), name: fc.string({ maxLength: 20 }), email: fc.constantFrom(null, 'a@example.test'), title: fc.constantFrom(null, 'Ops'),
    role: fc.constantFrom('admin' as const, 'member' as const), status: fc.constantFrom('active' as const, 'invited' as const, 'removed' as const), photo: fc.constant(null), rev: fc.integer({ min: 1, max: 9 }),
  }) as fc.Arbitrary<MemberRecord>
  test.prop([fc.array(member, { maxLength: 8 }), fc.dictionary(fc.stringMatching(/^[a-z]{1,3}:[a-z]{1,6}$/), fc.string({ maxLength: 12 })), fc.integer({ min: 0, max: 4e12 })])(
    'a header first, an end line last, a line per kept member and setting, and counts that agree', (members, settings, at) => {
      const lines = demoExport(members, settings, at).split('\n')
      expect(lines.pop()).toBe('')
      const parsed = lines.map(l => JSON.parse(l) as { store?: string; end?: boolean; counts?: Record<string, number>; format?: number })
      expect(parsed[0].format).toBe(1)
      const end = parsed.at(-1)!
      expect(end.end).toBe(true)
      const body = parsed.slice(1, -1)
      expect(body.every(l => l.store === 'members' || l.store === 'settings')).toBe(true)
      expect(end.counts).toEqual({ members: body.filter(l => l.store === 'members').length, settings: body.filter(l => l.store === 'settings').length })
      expect(end.counts!.members).toBe(members.filter(m => m.status !== 'removed').length)
      expect(end.counts!.settings).toBe(Object.keys(settings).length)
    })
})
