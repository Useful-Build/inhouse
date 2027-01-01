// When the Library is read, by the requests it costs: every page of it, on every open tab, was read at the app's start, on
// each `library` notice, on focus and on a reconnect, though only its own page shows it. Ways it could go wrong, written first:
//  - a tab that doesn't show the Library reads it (or an earlier month's spending) anyway;
//  - the page opens on a list from before a change nobody read, or on nothing, or shows as loading over a list it holds;
//  - following a running answer after a reload waits for the Library's pages;
//  - the page closed or reopened during a read loses the read, or a change made while it was out;
//  - a connection that drops mid-read empties the list, or leaves the page loading for good;
//  - a Delete's conflict or an Undo pressed from another page reads the whole list.
import { describe, expect, test, vi } from 'vitest'
import { LIBRARY_TEXT_HEADER } from '../../../shared/contract/files'
import { HttpAgent } from './client'
import type { SocketLike } from './stream/socket'
import { chatRow, iso, openLibrary, reads, refusal, server, usage } from './testing/fake-server'

const F = (k: string) => `f_${k.padEnd(22, 'x')}`
const file = (k: string, rev = 1) => ({
  id: F(k), name: `${k}.csv`, type: 'CSV', kind: 'documents', place: 'chats', from: 'From a task by Ann Lee', by: 'Inhouse agent', madeByAgent: true,
  size: '4 B', at: iso(1000), rev, canDelete: true,
})
class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  send() {}
  close() {}
  say(m: unknown) { this.onmessage?.({ data: JSON.stringify(m) }) }
}
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 0)) }
const RUN = 'r_AAAAAAAAAAAAAAAAAAAAAA', TURN = 't_AAAAAAAAAAAAAAAAAAAAAA'
const ids = (agent: HttpAgent) => agent.listFiles().map(f => f.id)

/** A signed-in tab over a Library of `w.pages`, one file named per page, whose reads the test can count, hold and cut. */
async function tab() {
  const w = { pages: [['a'], ['b'], ['c']] as string[][], now: 1_000_000, cut: null as string | null }
  const page = (n: number) => () => ({ body: { items: (w.pages[n] ?? []).map(k => file(k)), nextCursor: n + 1 < w.pages.length ? `c${n + 1}` : null } })
  const months = ['2026-11', '2026-10', '2026-09']
  const s = server({
    ...reads({ chats: [chatRow('c1')], usage: usage({ months }) }),
    ...Object.fromEntries(months.map(m => [`GET /api/usage?month=${m}`, { body: usage({ monthKey: m }) }])),
    'GET /api/library?limit=100': page(0), 'GET /api/library?limit=100&cursor=c1': page(1), 'GET /api/library?limit=100&cursor=c2': page(2),
    'GET /api/runs/active': { body: { runs: [] } },
    'POST /api/library/delete': refusal(409, 'conflict', { current: { items: [file('a', 2)] } }),
  })
  let gate: Promise<void> | null = null
  let release = () => {}
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://x.test')
    const res = await s.fetch(input, init)
    if (url.pathname !== '/api/library') return res
    // Every page is asked for without the files' text, by a header an older Worker ignores (its query is strict).
    expect(new Headers(init?.headers).get(LIBRARY_TEXT_HEADER)).toBe('none')
    if (w.cut !== null && (url.searchParams.get('cursor') ?? '') === w.cut) throw new TypeError('Failed to fetch')
    if (gate) await gate
    return res
  }
  const sockets: FakeSocket[] = []
  const agent = new HttpAgent({ fetch, now: () => w.now, origin: '', openSocket: () => { const x = new FakeSocket(); sockets.push(x); return x }, after: fn => { fn(); return 0 } })
  agent.live({ runStarted() {}, caughtUp() {}, filesMarked() {}, trouble() {} })
  const library = () => s.calls.filter(c => c.method === 'GET' && c.path.startsWith('/api/library')).length
  return {
    agent, w, sockets, calls: s.calls,
    /** The Library's pages asked for while `act` runs and settles. */
    async reads(act: () => unknown) { const before = library(); await act(); await settle(); return library() - before },
    hold() { gate = new Promise<void>(r => { release = r }) },
    release() { gate = null; release() },
    saved: () => sockets.at(-1)!.say({ type: 'changed', lists: ['library', 'activity'] }),
  }
}

describe('what a tab reads of the Library', () => {
  test('nothing while its page is closed; all of it as the page opens, and on each change while it shows', async () => {
    const t = await tab()
    const focus = () => { t.w.now += 60_000; t.agent.catchUp() }
    const reconnect = async () => { t.sockets.at(-1)!.onclose?.({ code: 1006 }); await settle(); t.sockets.at(-1)!.onopen?.() }
    const savedByRun = () => {
      const frame = (seq: number, event: unknown) => t.sockets.at(-1)!.say({ type: 'frame', frame: { v: 1, chatId: 'c1', runId: RUN, seq, at: iso(seq), event } })
      t.agent.attach(RUN, () => {})
      frame(1, { type: 'file', turnId: TURN, fileId: F('a'), name: 'a.csv', bytes: 5, contentType: 'text/csv' })
      frame(2, { type: 'run.finished', runId: RUN, turns: 1, durationMs: 10, cost: { minor: 3, currency: 'USD' } })
    }
    const closed = {
      start: await t.reads(async () => { await t.agent.whenLoaded(); await settle(); t.sockets[0]!.onopen?.() }),
      focus: await t.reads(focus), notice: await t.reads(t.saved), reconnect: await t.reads(reconnect), run: await t.reads(savedByRun),
    }
    expect(closed).toEqual({ start: 0, focus: 0, notice: 0, reconnect: 0, run: 0 })
    expect(t.calls.filter(c => c.path.startsWith('/api/usage?month=')), 'an earlier month is read when it is picked').toEqual([])
    let close = () => {}
    // One read, not one more for the notices heard before it.
    expect(await t.reads(() => { close = t.agent.showLibrary() })).toBe(3)
    expect(ids(t.agent)).toEqual([F('a'), F('b'), F('c')])
    expect({ focus: await t.reads(focus), notice: await t.reads(t.saved), reconnect: await t.reads(reconnect) }).toEqual({ focus: 3, notice: 3, reconnect: 3 })
    close()
    expect({ focus: await t.reads(focus), notice: await t.reads(t.saved) }).toEqual({ focus: 0, notice: 0 })
  })

  test('a second visit shows the list it holds at once, never as loading, and what changed since once the read is in', async () => {
    const t = await tab()
    ;(await openLibrary(t.agent))()
    t.w.pages = [['new'], ['a']]
    t.saved()
    t.agent.showLibrary()
    expect(t.agent.read().resources.library).toEqual({ status: 'ready' })
    expect(ids(t.agent)).toEqual([F('a'), F('b'), F('c')])
    await settle()
    expect(ids(t.agent)).toEqual([F('new'), F('a')])
  })

  test('the page asks for the visit\'s read, not for one of its own: after it ended, or before the app says the page shows', async () => {
    const t = await tab()
    let close = () => {}
    expect(await t.reads(() => { close = t.agent.showLibrary() })).toBe(3)
    expect(await t.reads(() => t.agent.libraryVisit()), 'its code arrived after the read ended').toBe(0)
    close()
    expect(await t.reads(() => { void t.agent.libraryVisit(); close = t.agent.showLibrary() }), 'the next visit, its code already here').toBe(3)
    close()
  })

  test('the app started on the Library reads it once, after `me`, and the runs to follow are asked for while it is still out', async () => {
    const t = await tab()
    t.hold()
    t.agent.showLibrary()
    await t.agent.activeRuns()
    expect(t.calls[0]!.path).toBe('/api/me')
    expect(t.agent.read().resources.library.status).toBe('loading')
    expect(await t.reads(t.release)).toBe(2)
    expect(ids(t.agent)).toEqual([F('a'), F('b'), F('c')])
  })

  test('a Delete that meets a conflict reads the list again only while the page shows', async () => {
    const t = await tab()
    const close = await openLibrary(t.agent)
    const refused = () => expect(t.agent.deleteFiles([F('a')])).rejects.toMatchObject({ code: 'conflict' })
    expect(await t.reads(refused)).toBe(3)
    close()
    expect(await t.reads(refused)).toBe(0)
  })
})

describe('a read the page does not sit out', () => {
  test.each([['the first', false], ['a later', true]])('%s read still out when the page closes finishes, and a change during it is read when the page opens again', async (_, visited) => {
    const t = await tab()
    await t.agent.whenLoaded()
    if (visited) (await openLibrary(t.agent))()
    t.hold()
    const close = t.agent.showLibrary()
    await settle()
    close()
    t.w.pages = [['new']]
    t.saved()
    t.agent.showLibrary()
    expect(await t.reads(t.release), 'the rest of the old read, then the change').toBe(2)
    expect(ids(t.agent)).toEqual([F('new')])
  })

  test('changes heard after the page closed never start another read', async () => {
    const t = await tab()
    await t.agent.whenLoaded()
    t.hold()
    const close = t.agent.showLibrary()
    await settle()
    close()
    t.saved()
    expect(await t.reads(t.release), 'its two other pages').toBe(2)
    expect(t.agent.read().resources.library).toEqual({ status: 'ready' })
    expect(ids(t.agent)).toEqual([F('a'), F('b'), F('c')])
  })

  test('a connection that drops mid-read: the first says so and the next visit reads again; a later one keeps the list, and the reconnect reads it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const t = await tab()
      await t.agent.whenLoaded()
      await settle()
      t.sockets[0]!.onopen?.()
      t.w.cut = 'c1'
      const close = await openLibrary(t.agent)
      expect(t.agent.read().resources.library.status).toBe('error')
      close()
      t.w.cut = null
      t.agent.showLibrary()
      expect(t.agent.read().resources.library.status).toBe('loading')
      await settle()
      expect(ids(t.agent)).toEqual([F('a'), F('b'), F('c')])
      t.w.cut = 'c2'
      t.w.pages = [['new'], ['a'], ['b']]
      t.saved()
      await settle()
      expect(ids(t.agent), 'never half a list').toEqual([F('a'), F('b'), F('c')])
      expect(t.agent.read().resources.library).toEqual({ status: 'ready' })
      t.w.cut = null
      t.sockets.at(-1)!.onclose?.({ code: 1006 })
      await settle()
      t.sockets.at(-1)!.onopen?.()
      await settle()
      expect(ids(t.agent)).toEqual([F('new'), F('a'), F('b')])
    } finally { warn.mockRestore() }
  })
})
