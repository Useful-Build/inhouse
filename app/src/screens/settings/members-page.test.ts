// The Members page, and what the pages beside it read. Ways it can fail:
//  1. a member reads as anything but Admin or Member (an "Approver" label, a note about approval rules);
//  2. a page reads a list it doesn't show, or shows one it never asked for;
//  3. an invited person isn't marked on the Members list, or on what a Member reads of the team;
//  4. taking Admin away doesn't say that the person's own tools go with it.
import { describe, expect, it, vi } from 'vitest'
import { testEnv } from './testing/env'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { settingsPage } = await import('./content')
const { readParts } = await import('./read-text')
const { pageResources } = await import('./allowance')
type Env = Parameters<typeof settingsPage>[1]

const env = (over: Partial<Env> = {}) => testEnv(agent, over)
const rows = (tab: string, e: Env) => settingsPage(tab, e).sections.flatMap(s => s.rows)

describe('a member as text', () => {
  it('reads Admin or Member, whether or not the member is named on an approval rule', () => {
    const members = rows('team-members', env()).filter(r => r.key?.startsWith('p:'))
    // Dana is named on a sample rule: she is a Member all the same.
    expect(readParts(members.find(r => r.title === 'Dana Kim')!, false)).toBe('Member')
    expect(readParts(members.find(r => r.title === 'Sam Mercer')!, false)).toBe('Admin')
    for (const r of members) expect(['Admin', 'Member'], r.title).toContain(readParts(r, false))
  })
  it('puts no separator before the role of a person with no job title', () => {
    const page = (title: string | null) => {
      const data = agent.read()
      const people = data.people.members.map(m => (m.id === data.meta.currentUser.id ? { ...m, title } : m))
      const e = env({ data: { ...data, people: { ...data.people, members: people }, meta: { ...data.meta, currentUser: { ...data.meta.currentUser, title: title ?? '' } } } })
      const account = rows('you-general', e)
      return [account.find(r => r.title === 'Role')!.value, account.find(r => r.title === 'Photo')!.desc]
    }
    // The job title stands under the name; the role has a row of its own.
    expect(page('Head of Ops')).toEqual(['Admin', 'Head of Ops'])
    expect(page(null)).toEqual(['Admin', ''])
  })
})

describe('taking Admin away asks first', () => {
  it('says the tools connected for "Just me" go too, for yourself and for someone else; a promotion asks nothing', () => {
    const data = agent.read()
    const members = data.people.members.map(m => (m.name === 'Dana Kim' ? { ...m, role: 'admin' as const } : m))
    const people = rows('team-members', env({ data: { ...data, people: { ...data.people, members } } }))
    const ask = (name: string, to: string) => people.find(r => r.title === name)!.confirm?.(to)
    expect(ask('Sam Mercer', 'Member')?.text).toContain('tools you connected for "Just me" are removed')
    expect(ask('Dana Kim', 'Member')?.text).toContain('tools they connected for "Just me" are removed')
    expect(ask('Dana Kim', 'Admin')).toBeNull()
  })
})

describe('what a page reads', () => {
  it('Data and privacy reads no list; About this workspace reads the team and the models it names', () => {
    expect(pageResources('team-data')).toEqual([])
    expect(pageResources('team-about')).toEqual(['members', 'models'])
  })
})

describe('an invited member', () => {
  it('shows an Invited tag, and nobody else does', async () => {
    await agent.inviteMember({ name: 'Robin Lee', email: 'robin@example.test', role: 'member' })
    const members = rows('team-members', env({ data: agent.read(), agent: agent.getSnapshot() })).filter(r => r.key?.startsWith('p:'))
    expect(members.find(r => r.title === 'Robin Lee')?.tag).toBe('Invited')
    expect(members.filter(r => r.tag === 'Invited')).toHaveLength(1)
    const read = rows('team-about', env({ data: agent.read(), agent: agent.getSnapshot() })).filter(r => r.tag === 'Invited')
    expect(read.map(r => [r.title, r.kind])).toEqual([['Robin Lee', 'value']])
  })
})
