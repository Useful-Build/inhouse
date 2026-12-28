// Tools > Slack's store against a fake client. Ways it can fail, written first:
//  1. a save leaves out part of the choice (the other channels, the switch) or its rev;
//  2. a stale save keeps the old settings, or says nothing; a refused channel isn't named or loses its reason;
//  3. a read that left before a change lands over the change's answer; a failed change keeps settings it never read again;
//  4. a second press sends twice, or the button is live again while the browser leaves for Slack;
//  5. the picker stops at the first page, never stops, or hides that it stopped;
//  6. a failed re-read blanks a page that had settings.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AgentError } from '../../../agent/types'
import type { SlackClient, SlackTeammate } from '../../../agent/types'
import { SlackLinkOutcomeSchema } from '../../../../shared/contract/slack'
import { createSlackStore, MAX_PAGES } from './store'
import { ADDED, CHANGED, isLinked, LINK_ENDED, linkEnded, NOT_CONNECTED, REMOVED, SAVE_FAILED, TURNED_OFF } from './words'

const NOW: SlackTeammate = { state: 'on', working: true, rev: 4, channels: [{ id: 'C0TEST0001', name: 'ops' }, { id: 'C0TEST0002', name: 'general' }], me: { linked: false } }

function make(over: Partial<SlackClient> = {}, onUndo: (undo: (() => void) | undefined) => void = () => {}) {
  const saves: unknown[] = []
  const toasts: [string, boolean][] = []
  const left: string[] = []
  const client: SlackClient = {
    read: async () => NOW,
    channels: async () => ({ channels: [], nextCursor: null }),
    save: async input => { saves.push(input); return { ...NOW, rev: input.ifRev + 1 } },
    link: async () => 'https://slack.test/authorize',
    unlink: async () => NOW,
    ...over,
  }
  const store = createSlackStore({ slack: client, toast: (text, failed = false, undo?: () => void) => { toasts.push([text, failed]); onUndo(undo) }, leave: url => left.push(url) })
  return { store, saves, toasts, left }
}
const refuse = (...e: ConstructorParameters<typeof AgentError>) => () => Promise.reject(new AgentError(...e))

beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}) })
afterEach(() => { vi.restoreAllMocks() })

describe('saves', () => {
  test('a channel added or removed is said once it is saved, and a removed one can be put back', async () => {
    const names: Record<string, string> = { C0TEST0001: 'ops', C0TEST0002: 'general', C0TEST0005: 'design' }
    let undo: (() => void) | undefined
    const { store, toasts } = make({ save: async i => ({ ...NOW, rev: i.ifRev + 1, channels: i.channelIds.map(id => ({ id, name: names[id]! })) }) }, u => { undo = u })
    const shown = () => store.getSnapshot().slack!.channels.map(c => c.name)
    await store.read()
    await store.add({ id: 'C0TEST0005', name: 'design' })
    expect(undo).toBeUndefined()
    await store.remove('C0TEST0001')
    expect([shown(), toasts]).toEqual([['general', 'design'], [[ADDED('#design'), false], [REMOVED('#ops'), false]]])
    undo!()
    await vi.waitFor(() => expect(store.getSnapshot().busy).toBeNull())
    expect(shown()).toEqual(['general', 'design', 'ops'])
  })

  test('each sends the whole choice at the rev read, and shows the answer', async () => {
    const { store, saves } = make()
    await store.read()
    await store.add({ id: 'C0TEST0005', name: 'design' })
    expect(store.getSnapshot()).toMatchObject({ slack: { rev: 5 }, busy: null })
    await store.remove('C0TEST0001')
    await store.turn(false)
    expect(saves).toEqual([
      { on: true, channelIds: ['C0TEST0001', 'C0TEST0002', 'C0TEST0005'], ifRev: 4 },
      { on: true, channelIds: ['C0TEST0002'], ifRev: 5 },
      { on: false, channelIds: ['C0TEST0001', 'C0TEST0002'], ifRev: 6 },
    ])
  })

  test('a stale one shows the settings the answer carried, or reads them again, and says it changed', async () => {
    const latest: SlackTeammate = { ...NOW, state: 'off', rev: 9 }
    const a = make({ save: refuse('conflict', '', { current: latest }) })
    await a.store.read()
    await a.store.turn(false)
    expect([a.store.getSnapshot().slack, a.toasts]).toEqual([latest, [[CHANGED, true]]])
    let reads = 0
    const b = make({ save: refuse('conflict', ''), read: async () => (reads++ === 0 ? NOW : latest) })
    await b.store.read()
    await b.store.turn(false)
    expect([b.store.getSnapshot().slack, b.toasts]).toEqual([latest, [[CHANGED, true]]])
  })

  test('a refused channel is named with why; Slack turning the app away and any other failure say nothing was saved', async () => {
    const said = async (...e: ConstructorParameters<typeof AgentError>) => {
      const { store, toasts } = make({ save: refuse(...e) })
      await store.read()
      await store.add({ id: 'C0TEST0003', name: 'partner' })
      return toasts
    }
    expect(await said('conflict', '', { reason: 'shared_channel', current: { channelId: 'C0TEST0003' } })).toEqual([["#partner is shared with another company, so it can't be added.", true]])
    expect(await said('conflict', '', { reason: 'archived' })).toEqual([["#partner is archived, so it can't be added.", true]])
    expect(await said('conflict', '', { reason: 'not_public' })).toEqual([["#partner isn't public. Only public channels can be added.", true]])
    expect(await said('conflict', '', { reason: 'not_found' })).toEqual([["#partner isn't in Slack any more.", true]])
    expect(await said('unavailable', '', { reason: 'slack_not_connected' })).toEqual([[NOT_CONNECTED, true]])
    expect(await said('rate_limited', '')).toEqual([[SAVE_FAILED, true]])
  })

  test('one change at a time, and a read that left before it never lands over its answer', async () => {
    let answer = () => {}
    let save = () => {}
    let sent = 0
    const { store } = make({ save: input => new Promise(r => { sent++; save = () => r({ ...NOW, rev: input.ifRev + 1 }) }) })
    await store.read()
    const slow = make({ read: () => new Promise(r => { answer = () => r(NOW) }), unlink: async () => ({ ...NOW, rev: 7 }) })
    const reading = slow.store.read()
    await slow.store.unlink()
    answer()
    await reading
    expect(slow.store.getSnapshot().slack?.rev).toBe(7)

    const first = store.turn(false)
    await store.turn(false)
    expect([sent, store.getSnapshot().busy]).toEqual([1, 'save'])
    save()
    await first
    expect(store.getSnapshot().busy).toBeNull()
  })
})

describe('linking', () => {
  test("leaves for Slack's page and stays busy until the page is back", async () => {
    const { store, left, toasts } = make()
    await store.link()
    expect([left, toasts, store.getSnapshot().busy]).toEqual([['https://slack.test/authorize'], [], 'link'])
    store.restored()
    expect(store.getSnapshot().busy).toBeNull()
  })

  test('with no page to open it is linked at once: it says so and shows the name', async () => {
    const linked: SlackTeammate = { ...NOW, me: { linked: true, name: 'Ada', at: { iso: '2026-11-20T10:00:00.000Z', ms: 1 } } }
    const { store, left, toasts } = make({ link: async () => null, read: async () => linked })
    await store.link()
    expect([left, toasts, store.getSnapshot().slack?.me]).toEqual([[], [[LINK_ENDED.linked, false]], linked.me])
  })

  test('turned off meanwhile, it says an admin turns it on', async () => {
    const { store, toasts } = make({ link: refuse('conflict', '') })
    await store.link()
    expect([toasts, store.getSnapshot().busy]).toEqual([[[TURNED_OFF, true]], null])
  })

  test('every outcome has its own sentence, and a mangled one reads as a sign-in that did not finish', () => {
    const lines = SlackLinkOutcomeSchema.options.map(linkEnded)
    expect(new Set(lines).size).toBe(SlackLinkOutcomeSchema.options.length)
    for (const line of lines) expect(line).toMatch(/^[A-Z][^.]*\.$/)
    for (const odd of ['', 'toString', '<b>']) expect([linkEnded(odd), isLinked(odd)]).toEqual([LINK_ENDED.failed, false])
    expect(SlackLinkOutcomeSchema.options.filter(isLinked)).toEqual(['linked'])
  })
})

describe('reads', () => {
  test('a failed first read says so and a later one brings the page; a failed re-read keeps what was shown', async () => {
    let up = false
    const { store } = make({ read: async () => { if (!up) throw new AgentError('unavailable', ''); return NOW } })
    await store.read()
    expect(store.getSnapshot()).toMatchObject({ slack: null, failed: true })
    up = true
    await store.read()
    up = false
    await store.read()
    expect(store.getSnapshot()).toMatchObject({ slack: NOW, failed: false })
  })

  test('the picker reads every page, stops at its limit and says so; a failed read is an error', async () => {
    const page = (n: number) => ({ id: `C1TEST${String(n).padStart(4, '0')}`, name: `c${n}`, shared: false })
    const pages = (last: number) => {
      const cursors: (string | undefined)[] = []
      const m = make({ channels: async cursor => { cursors.push(cursor); const n = Number(cursor ?? 0); return { channels: [page(n)], nextCursor: n + 1 < last ? String(n + 1) : null } } })
      return { ...m, cursors }
    }
    const two = pages(2)
    await two.store.loadChannels()
    expect([two.cursors, two.store.getSnapshot().picker]).toEqual([[undefined, '1'], { status: 'ready', channels: [page(0), page(1)], truncated: false }])
    const many = pages(Infinity)
    await many.store.loadChannels()
    expect([many.cursors.length, many.store.getSnapshot().picker.truncated]).toEqual([MAX_PAGES, true])
    const down = make({ channels: refuse('unavailable', '') })
    await down.store.loadChannels()
    expect(down.store.getSnapshot().picker.status).toBe('error')
  })
})
