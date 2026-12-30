// A refresh that brings back the data already held keeps those slices, so read() and the snapshot keep their identity
// (React sees no change); a refresh that changes the data replaces them.
import { describe, expect, test, vi } from 'vitest'
import * as format from '../../lib/format'
import { HttpAgent } from './client'
import { ME_ID, reads, record, server } from './testing/fake-server'

test("the brand settings' word on whether images can be made reaches read(), and a refresh that changes it replaces it", async () => {
  let brand: Record<string, unknown> = { items: [], imagesReady: false, imagesToday: 3 }
  const s = server({ ...reads(), 'GET /api/settings/brand': () => ({ body: brand }) })
  const agent = new HttpAgent({ fetch: s.fetch, now: () => 5000 })
  expect(agent.read().imagesReady).toBeUndefined()
  await agent.whenLoaded()
  expect(agent.read()).toMatchObject({ imagesReady: false, imagesToday: 3 })
  brand = { items: [], imagesReady: true, imagesToday: 4 }
  await agent.refresh('meta')
  expect(agent.read()).toMatchObject({ imagesReady: true, imagesToday: 4 })
})

test("a provider's refusal reaches read(), and goes with the refresh that no longer has it", async () => {
  let brand: Record<string, unknown> = { items: [], imagesReady: true, imageRefusal: 'credits' }
  const s = server({ ...reads(), 'GET /api/settings/brand': () => ({ body: brand }) })
  const agent = new HttpAgent({ fetch: s.fetch, now: () => 5000 })
  await agent.whenLoaded()
  expect(agent.read().imageRefusal).toBe('credits')
  brand = { items: [], imagesReady: true }
  await agent.refresh('meta')
  expect(agent.read().imageRefusal).toBeUndefined()
})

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

describe('the Activity split when the brand day or zone moves with the lines unchanged', () => {
  // 2026-11-21 00:00 in New York; Chicago reaches it an hour later.
  const MIDNIGHT = Date.UTC(2026, 10, 21, 5)
  const MINUTE = 60_000
  const at = { iso: new Date(MIDNIGHT - 20 * MINUTE).toISOString(), ms: MIDNIGHT - 20 * MINUTE }
  const line = { at, kind: 'read', text: 'Read the orders', who: 'Your Inhouse agent', why: 'Its time came', result: 'It finished', by: { text: 'Your Inhouse agent', times: {} } }
  async function loaded({ zone = 'America/New_York', activity = [line] } = {}) {
    const clock = { now: MIDNIGHT - 10 * MINUTE, zone, rev: 1 }
    const s = server({ ...reads({ activity }), 'GET /api/settings/brand': () => ({ body: { items: [record('g:tz', clock.zone, clock.rev)] } }) })
    const agent = new HttpAgent({ fetch: s.fetch, now: () => clock.now })
    await agent.whenLoaded()
    const split = () => ({ today: agent.read().activity.today.length, earlier: agent.read().activity.earlier.length })
    return { agent, clock, split }
  }
  test('a refresh within the day keeps read(); after midnight it moves today to earlier', async () => {
    const { agent, clock, split } = await loaded()
    const data = agent.read()
    expect(split()).toEqual({ today: 1, earlier: 0 })
    clock.now = MIDNIGHT - MINUTE
    await agent.refresh('activity')
    expect(agent.read()).toBe(data)
    clock.now = MIDNIGHT + MINUTE
    await agent.refresh('activity')
    expect(split()).toEqual({ today: 0, earlier: 1 })
  })
  test('repeated read() calls within a minute do no zone work', async () => {
    const { agent } = await loaded()
    const data = agent.read()
    const days = vi.spyOn(format, 'daysBefore')
    const zones = vi.spyOn(format, 'deviceTimeZone')
    expect([agent.read(), agent.read(), agent.read()]).toEqual([data, data, data])
    expect(days.mock.calls.length + zones.mock.calls.length).toBe(0)
    vi.restoreAllMocks()
  })
  // A newer server can save a zone an older browser lacks, and read() is the whole app's root read.
  test('a stored zone this browser refuses does not stop read() with no activity', async () => {
    const { split } = await loaded({ zone: 'Mars/Olympus', activity: [] })
    expect(split()).toEqual({ today: 0, earlier: 0 })
  })
  test('a stored zone this browser refuses splits the lines by the device zone', async () => {
    vi.spyOn(format, 'deviceTimeZone').mockReturnValue('America/New_York')
    const { clock, split } = await loaded({ zone: 'Mars/Olympus' })
    clock.now = MIDNIGHT + 10 * MINUTE
    expect(split()).toEqual({ today: 0, earlier: 1 })
    vi.restoreAllMocks()
  })
  test('a change of the brand zone alone splits again', async () => {
    const { agent, clock, split } = await loaded()
    clock.now = MIDNIGHT + 10 * MINUTE
    await agent.refresh('activity')
    expect(split()).toEqual({ today: 0, earlier: 1 })
    clock.zone = 'America/Chicago'
    clock.rev = 2
    await agent.refresh('meta')
    expect(split()).toEqual({ today: 1, earlier: 0 })
  })
})
