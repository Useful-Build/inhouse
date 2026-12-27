// A refresh that brings back the data already held keeps those slices, so read() and the snapshot keep their identity
// (React sees no change); a refresh that changes the data replaces them.
import { describe, expect, test } from 'vitest'
import { HttpAgent } from './client'
import { ME_ID, reads, server } from './testing/fake-server'

describe('a refresh that brings back the same data', () => {
  test('keeps read() and the snapshot; a refresh with changed data replaces them', async () => {
    const member = (title: string | null) => ({ id: ME_ID, name: 'Sam Mercer', email: 'sam@example.test', title, role: 'admin', status: 'active', photo: null, rev: 1 })
    let members = { items: [member('Founder')], nextCursor: null }
    let memory = { team: [{ group: 'Brand', lines: [{ key: 'mem_AAAAAAAAAAAAAAAAAAAAAA', text: 'Ships Tuesdays', source: 'Sam', rev: 1 }] }], personal: [] }
    const s = server({
      ...reads(),
      'GET /api/members': () => ({ body: members }),
      'GET /api/memory': () => ({ body: memory }),
    })
    const agent = new HttpAgent({ fetch: s.fetch, now: () => 5000 })
    await agent.whenLoaded()
    const data = agent.read()
    const snap = agent.getSnapshot()
    expect(data.people.members.map(m => m.title)).toEqual(['Founder'])
    expect(data.memory.team[0]?.lines[0]?.text).toBe('Ships Tuesdays')

    await agent.refresh('members')
    await agent.refresh('memory')
    expect(agent.read(), 'equal data keeps the same read()').toBe(data)
    expect(agent.getSnapshot(), 'and the same snapshot').toBe(snap)

    members = { items: [member('Ops')], nextCursor: null }
    await agent.refresh('members')
    expect(agent.read()).not.toBe(data)
    expect(agent.read().people.members.map(m => m.title)).toEqual(['Ops'])
    memory = { team: [{ group: 'Brand', lines: [{ key: 'mem_AAAAAAAAAAAAAAAAAAAAAA', text: 'Ships Wednesdays', source: 'Sam', rev: 2 }] }], personal: [] }
    await agent.refresh('memory')
    expect(agent.read().memory.team[0]?.lines[0]?.text).toBe('Ships Wednesdays')
  })
})
