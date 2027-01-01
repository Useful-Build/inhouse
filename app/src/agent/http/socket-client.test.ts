// The real client's socket, with the real schemas and a fake WebSocket: what the app sees on each close code, written
// first (the socket's own mechanics are in stream/socket.test.ts):
//  - a frame that doesn't parse as an event reaching the app, or one that does being lost;
//  - 4401 that doesn't ask who is signed in, or that treats "offline" as signed out;
//  - sign out that leaves the socket open;
//  - a run's end that doesn't read the spending again.
import { describe, expect, test, vi } from 'vitest'
import type { RunFrame } from '../types'
import { HttpAgent } from './client'
import type { SocketLike } from './stream/socket'
import { chatRow, iso, reads, refusal, server, usage } from './testing/fake-server'
import type { Routes } from './testing/fake-server'

class FakeSocket implements SocketLike {
  sent: unknown[] = []
  closedWith: number | null = null
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  send(d: string) { this.sent.push(JSON.parse(d)) }
  close(code?: number) { this.closedWith = code ?? 1000 }
  say(m: unknown) { this.onmessage?.({ data: JSON.stringify(m) }) }
}
const RUN = 'r_AAAAAAAAAAAAAAAAAAAAAA'
const frame = (seq: number, event: unknown, v = 1) => ({ type: 'frame', frame: { v, chatId: 'c1', runId: RUN, seq, at: iso(seq * 1000), event } })
const settle = () => new Promise<void>(r => setTimeout(r, 0))

async function rig(routes: Routes = reads({ chats: [chatRow('c1')] }), memory?: unknown) {
  const sockets: FakeSocket[] = []
  const timers: (() => void)[] = []
  const s = server(memory ? { ...routes, 'GET /api/memory': { body: memory } } : routes)
  const agent = new HttpAgent({ fetch: s.fetch, now: () => 5000, origin: '', openSocket: () => { const w = new FakeSocket(); sockets.push(w); return w }, after: fn => timers.push(fn) })
  await agent.whenLoaded()
  const got: RunFrame[] = []
  const attach = (fromSeq = 0) => agent.attach(RUN, f => got.push(f), fromSeq)
  const open = async () => { attach(); await settle(); sockets[0].onopen?.() }
  return { agent, sockets, timers, got, attach, open, ...s }
}

describe('frames through the real schemas', () => {
  test('a readable event reaches the app as a run frame, an unreadable one is skipped, and the run\'s end reads the spending again', async () => {
    let total = 1000
    const t = await rig({ ...reads({ chats: [chatRow('c1')] }), 'GET /api/usage': () => ({ body: usage({ total: { minor: total, currency: 'USD' } }) }) })
    await t.open()
    expect(t.sockets[0].sent).toEqual([{ type: 'attach', runId: RUN, fromSeq: 0 }])
    t.sockets[0].say(frame(1, { type: 'run.started', runId: RUN, chatId: 'c1' }))
    t.sockets[0].say(frame(2, { type: 'something.new', x: 1 }))
    total = 4000
    const usageReads = () => t.calls.filter(c => c.path === '/api/usage').length
    const before = usageReads()
    t.sockets[0].say(frame(3, { type: 'run.finished', runId: RUN, turns: 1, durationMs: 10, cost: { minor: 3, currency: 'USD' } }))
    // The server's `usage` notice that every run's end sends: the one read of the spending.
    t.sockets[0].say({ type: 'changed', lists: ['usage'] })
    await settle(); await settle()
    expect(t.got.map(f => [f.seq, f.event.type])).toEqual([[1, 'run.started'], [3, 'run.finished']])
    expect(t.agent.read().usage.total.minor).toBe(4000)
    expect(usageReads() - before, 'read once, not by the run\'s end and its notice both').toBe(1)
  })

  test('a live part of a type this build does not know arrives as an unknown part; a known one with a bad shape, and an unknown one in a bad event, are still skipped', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const TURN = 't_AAAAAAAAAAAAAAAAAAAAAA'
    const t = await rig()
    await t.open()
    const part = (seq: number, p: unknown, o: object = {}) => t.sockets[0].say(frame(seq, { type: 'part', turnId: TURN, messageId: `${TURN}.${seq}`, part: p, model: 'sonnet', at: iso(seq * 1000), ...o }))
    part(1, { type: 'text', text: 'Saved for the team.' })
    part(2, { type: 'fromTheNextBuild', card: { id: 'x' } })
    part(3, { type: 'question', questionId: 7 })
    part(4, { card: { id: 'x' } })
    part(5, { type: 'fromTheNextBuild' }, { model: 7 })
    await settle()
    expect(t.got.map(f => [f.seq, f.event.type === 'part' && f.event.part])).toEqual([[1, { type: 'text', text: 'Saved for the team.' }], [2, { type: 'unknown' }]])
    vi.restoreAllMocks()
  })

  test('a frame of a version this build can\'t read puts the link in reload, and nothing after it is delivered', async () => {
    const t = await rig()
    await t.open()
    t.sockets[0].say(frame(1, { type: 'run.started', runId: RUN, chatId: 'c1' }, 3))
    t.sockets[0].say(frame(2, { type: 'run.started', runId: RUN, chatId: 'c1' }))
    expect(t.agent.link()).toBe('reload')
    expect(t.got).toEqual([])
  })

  test('a refused run calls onRefused with the code', async () => {
    const t = await rig()
    const refused: string[] = []
    t.agent.attach(RUN, () => undefined, 0, c => refused.push(c))
    await settle()
    t.sockets[0].onopen?.()
    t.sockets[0].say({ type: 'refused', runId: RUN, code: 'not_found' })
    expect(refused).toEqual(['not_found'])
  })
})

describe('close codes', () => {
  test('4401 asks who is signed in: still signed in reconnects at once', async () => {
    const t = await rig()
    await t.open()
    t.sockets[0].onclose?.({ code: 4401 })
    await settle(); await settle()
    expect(t.calls.filter(c => c.path === '/api/me')).toHaveLength(2)
    expect(t.timers).toHaveLength(1)
    t.timers[0]()
    expect(t.sockets).toHaveLength(2)
  })

  test('4401 with a 401 on who is signed in is the signed-out state and does not reconnect; an offline answer is not signed out', async () => {
    let meCalls = 0
    const base = reads({ chats: [chatRow('c1')] })
    const t = await rig({ ...base, 'GET /api/me': () => (++meCalls === 1 ? base['GET /api/me'] as never : refusal(401, 'unauthorized')) })
    await t.open()
    t.sockets[0].onclose?.({ code: 4401 })
    await settle(); await settle()
    expect(t.agent.read().resources.meta).toMatchObject({ status: 'error', error: 'unauthorized' })
    expect(t.timers).toEqual([])
    expect(t.sockets).toHaveLength(1)

    // Offline: the fetch itself fails, so who is signed in isn't known to be gone: the socket tries again.
    const down = server(reads({ chats: [chatRow('c1')] }))
    let offline = false
    const sockets: FakeSocket[] = []
    const timers: (() => void)[] = []
    const agent = new HttpAgent({ fetch: (i, init) => (offline && String(i).endsWith('/api/me') ? Promise.reject(new TypeError('offline')) : down.fetch(i, init)), openSocket: () => { const w = new FakeSocket(); sockets.push(w); return w }, after: fn => timers.push(fn) })
    await agent.whenLoaded()
    agent.attach(RUN, () => undefined)
    await settle()
    sockets[0].onopen?.()
    offline = true
    sockets[0].onclose?.({ code: 4401 })
    await settle(); await settle()
    expect(agent.read().resources.meta.status).toBe('ready')
    expect(timers).toHaveLength(1)
  })

  test('sign out closes the socket first', async () => {
    const t = await rig()
    await t.open()
    t.agent.disconnect()
    expect(t.sockets[0].closedWith).not.toBeNull()
    t.sockets[0].onclose?.({ code: 1006 })
    expect(t.timers).toEqual([])
  })

  test('the link state follows: held on a drop, live once open again, and onLink tells each change once', async () => {
    const t = await rig()
    const seen: string[] = []
    t.agent.onLink(s => seen.push(s))
    await t.open()
    t.sockets[0].onclose?.({ code: 1012 })
    t.timers[0]()
    t.sockets[1].onopen?.()
    expect(seen).toEqual(['held', 'live'])
    expect(t.sockets[1].sent).toEqual([{ type: 'attach', runId: RUN, fromSeq: 0 }])
  })
})

describe('the socket\'s address', () => {
  test('opens /api/socket?v=2 on the page\'s origin with ws for http and wss for https', async () => {
    const urls: string[] = []
    class W extends FakeSocket { constructor(u: string) { super(); urls.push(u) } }
    const g = globalThis as unknown as { WebSocket?: unknown }
    const had = g.WebSocket
    g.WebSocket = W
    try {
      for (const origin of ['http://app.test', 'https://app.test']) {
        const s = server(reads())
        const agent = new HttpAgent({ fetch: s.fetch, origin })
        await agent.whenLoaded()
        agent.attach(RUN, () => undefined)
        await settle()
      }
    } finally { g.WebSocket = had }
    expect(urls).toEqual(['ws://app.test/api/socket?v=2', 'wss://app.test/api/socket?v=2'])
  })
})

describe('live notices', () => {
  async function live(routes: Routes = reads({ chats: [chatRow('c1')] }), through: (f: typeof fetch) => typeof fetch = f => f) {
    let clock = 5000
    const sockets: FakeSocket[] = []
    const timers: (() => void)[] = []
    const s = server(routes)
    const agent = new HttpAgent({ fetch: through(s.fetch), now: () => clock, origin: '', openSocket: () => { const w = new FakeSocket(); sockets.push(w); return w }, after: fn => timers.push(fn) })
    await agent.whenLoaded()
    const started: { runId: string; chatId: string }[] = []
    let caughtUp = 0
    const marked: { ids: string[]; deleted: boolean }[] = []
    const stop = agent.live({ runStarted: r => started.push(r), caughtUp: () => { caughtUp++ }, filesMarked: f => marked.push(f), trouble: () => undefined })
    await settle()
    const count = (path: string) => s.calls.filter(c => c.method === 'GET' && c.path === path).length
    return { agent, sockets, timers, started, marked, caughtUp: () => caughtUp, stop, count, tick: (ms: number) => { clock += ms }, ...s }
  }

  test('live() keeps a socket open with no run followed, and stopping it closes the socket', async () => {
    const t = await live()
    expect(t.sockets).toHaveLength(1)
    t.sockets[0].onopen?.()
    expect(t.sockets[0].sent).toEqual([])
    expect(t.agent.link()).not.toBe('held')
    t.stop()
    expect(t.sockets[0].closedWith).not.toBeNull()
  })

  test('a changed notice reads each named list once, skips names it doesn\'t know, and tells Approvals', async () => {
    const t = await live()
    t.sockets[0].onopen?.()
    let approvals = 0
    t.agent.onApprovalsChanged(() => { approvals++ })
    const routines = t.count('/api/routines')
    const chats = t.count('/api/chats?limit=50')
    const memory = t.count('/api/memory')
    t.sockets[0].say({ type: 'changed', lists: ['routines', 'chat', 'nope', 'approvals'] })
    await settle(); await settle()
    expect(t.count('/api/routines')).toBe(routines + 1)
    expect(t.count('/api/chats?limit=50')).toBe(chats + 1)
    expect(t.count('/api/memory')).toBe(memory)
    expect(approvals).toBe(1)
  })

  test('a notice that names the Library files deleted or restored hands them on, and reads nothing for it; one that names none hands on nothing', async () => {
    const t = await live()
    t.sockets[0].onopen?.()
    const reads = t.calls.length
    const files = { ids: ['f_AAAAAAAAAAAAAAAAAAAAAA'], deleted: true }
    t.sockets[0].say({ type: 'changed', lists: ['library'], files })
    t.sockets[0].say({ type: 'changed', lists: ['library'] })
    t.sockets[0].say({ type: 'changed', lists: ['library'], files: { ...files, deleted: false } })
    await settle(); await settle()
    expect(t.marked).toEqual([files, { ...files, deleted: false }])
    expect(t.calls.slice(reads).filter(c => /^\/api\/(chats|library)/.test(c.path))).toEqual([])
  })

  test('a page that keeps its own copy of a list is told once per notice; the spending and a person\'s own settings are read again here', async () => {
    const t = await live()
    t.sockets[0].onopen?.()
    const told = { permissions: 0, both: 0, audit: 0, stopped: 0 }
    t.agent.onChanged(['permissions'], () => { told.permissions++ })
    t.agent.onChanged(['permissions', 'channels'], () => { told.both++ })
    t.agent.onChanged(['audit'], () => { told.audit++ })
    t.agent.onChanged(['permissions'], () => { told.stopped++ })()
    const usage = t.count('/api/usage')
    const me = t.count('/api/me')
    t.sockets[0].say({ type: 'changed', lists: ['channels', 'permissions', 'usage'] })
    await settle(); await settle()
    // The audit log has a line for a change to what the team shares, so its page reads again too.
    expect(told).toEqual({ permissions: 1, both: 1, audit: 1, stopped: 0 })
    expect(t.count('/api/usage')).toBe(usage + 1)
    expect(t.count('/api/me')).toBe(me)
    // A person's own lists: their settings come with `me`, and the audit log holds nothing of them.
    t.sockets[0].say({ type: 'changed', lists: ['personal'] })
    await settle(); await settle()
    expect(t.count('/api/me')).toBe(me + 1)
    expect(told).toEqual({ permissions: 1, both: 1, audit: 1, stopped: 0 })
  })

  test('the audit log read again puts new lines on top and keeps the pages already read', async () => {
    const line = (id: number) => ({ id, at: iso(id * 1000), actorId: 'm_Sam', who: 'Sam Mercer', what: `Change ${id}`, detail: '' })
    let first = { items: [line(4), line(3)], nextCursor: 'older' as string | null }
    const t = await live({ ...reads(), 'GET /api/audit': () => ({ body: first }), 'GET /api/audit?cursor=older': { body: { items: [line(2), line(1)], nextCursor: null } } })
    await t.agent.loadMore('audit')
    expect(t.agent.read().auditLog.map(l => l.id)).toEqual([4, 3, 2, 1])
    first = { items: [line(5), line(4)], nextCursor: 'older2' }
    await t.agent.refresh('audit')
    expect(t.agent.read().auditLog.map(l => l.id)).toEqual([5, 4, 3, 2, 1])
    expect(t.agent.read().more.audit).toBe(false)
    // A whole page of new lines may have a gap behind it: the log starts over from that page.
    first = { items: [line(9), line(8)], nextCursor: 'older3' }
    await t.agent.refresh('audit')
    expect(t.agent.read().auditLog.map(l => l.id)).toEqual([9, 8])
    expect(t.agent.read().more.audit).toBe(true)
  })

  test('a chat deleted in another tab leaves the list on the chat notice; one only on a later page stays', async () => {
    // The first page holds c1 and c2, with a later page behind it that holds c0 (older than both).
    let page: { items: unknown[]; nextCursor: string | null } = { items: [chatRow('c2', { at: iso(3000) }), chatRow('c1', { at: iso(2000) })], nextCursor: 'more' }
    const t = await live({
      ...reads(), 'GET /api/chats?limit=50': () => ({ body: page }),
      'GET /api/chats?cursor=more&limit=50': { body: { items: [chatRow('c0', { at: iso(1000) })], nextCursor: null } },
    })
    await t.agent.listChats({ cursor: 'more', limit: 50 })
    expect(t.agent.read().chat.chats.map(c => c.id)).toEqual(['c2', 'c1', 'c0'])
    t.sockets[0].onopen?.()
    // c2 is deleted elsewhere: the first page now holds c1 alone, c0 still behind it.
    page = { items: [chatRow('c1', { at: iso(2000) })], nextCursor: 'more' }
    t.sockets[0].say({ type: 'changed', lists: ['chat'] })
    await settle(); await settle()
    expect(t.agent.read().chat.chats.map(c => c.id)).toEqual(['c1', 'c0'])
  })

  // The page reads its newest chats ahead, so a chat just deleted elsewhere often has a read of its own still out: answered
  // before the delete, landing whenever the network brings it.
  describe('a chat deleted elsewhere while an answer about that chat from before the delete is out', () => {
    const LIST = '/api/chats?limit=50'
    const page = (o: Record<string, unknown> = {}) => ({ chat: chatRow('c2', { at: iso(3000), ...o }), messages: [], files: [], nextCursor: null, runs: [] })
    /** c2 and c1 on screen; an answer to a held path is made as its request arrives, and lands on `release`. */
    async function deleting(routes: Routes = {}) {
      const gates = new Map<string, () => void>()
      const holds = new Set<string>()
      let items: unknown[] = [chatRow('c2', { at: iso(3000) }), chatRow('c1', { at: iso(2000) })]
      const t = await live({ ...reads(), [`GET ${LIST}`]: () => ({ body: { items, nextCursor: null } }), 'GET /api/chats/c2': { body: page() }, 'POST /api/chats/c2/opened': { body: chatRow('c2', { at: iso(3000) }) }, ...routes }, f => async (input, init) => {
        const answer = await f(input, init)
        const path = String(input)
        if (holds.has(path)) await new Promise<void>(r => { gates.set(path, r) })
        return answer
      })
      t.sockets[0].onopen?.()
      return {
        ...t,
        hold: (path: string) => { holds.add(path) },
        release: async (path: string) => { holds.delete(path); gates.get(path)!(); await settle(); await settle() },
        deleteElsewhere: async () => { items = [chatRow('c1', { at: iso(2000) })]; t.sockets[0].say({ type: 'changed', lists: ['chat'] }); await settle(); await settle() },
        /** The server lists it again, at `rev`; the notice that says so is still on its way. */
        restoreElsewhere: (rev: number) => { items = [chatRow('c2', { at: iso(3000), rev }), chatRow('c1', { at: iso(2000) })] },
        shown: () => t.agent.read().chat.chats.map(c => c.id),
      }
    }

    test('the answer lands while the list is read again: the chat goes with that list', async () => {
      const t = await deleting()
      t.hold('/api/chats/c2'); t.hold(LIST)
      const ahead = t.agent.getChat('c2')
      await settle()
      await t.deleteElsewhere()
      await t.release('/api/chats/c2')
      await ahead
      await t.release(LIST)
      expect(t.shown()).toEqual(['c1'])
    })

    test.each([
      ['a read of its page', '/api/chats/c2', (a: HttpAgent) => a.getChat('c2')],
      ['the answer to opening it', '/api/chats/c2/opened', (a: HttpAgent) => a.openedChat('c2')],
    ] as const)('%s lands after the list dropped the chat: it doesn\'t bring the chat back', async (_what, path, ask) => {
      const t = await deleting()
      t.hold(path)
      const out = ask(t.agent)
      await settle()
      await t.deleteElsewhere()
      expect(t.shown()).toEqual(['c1'])
      await t.release(path)
      await out
      expect(t.shown()).toEqual(['c1'])
    })

    test('a chat written since stays: a newer rev lands while the list is read, or after it dropped the chat (restored)', async () => {
      const during = await deleting({ 'GET /api/chats/c2': { body: page({ rev: 3 }) } })
      during.hold(LIST)
      await during.deleteElsewhere()
      await during.agent.getChat('c2')
      await during.release(LIST)
      expect(during.shown()).toEqual(['c2', 'c1'])

      const after = await deleting({ 'GET /api/chats/c2': { body: page({ rev: 3 }) } })
      after.hold('/api/chats/c2')
      const read = after.agent.getChat('c2')
      await settle()
      await after.deleteElsewhere()
      after.restoreElsewhere(3)
      await after.release('/api/chats/c2')
      await read
      expect(after.shown()).toEqual(['c2', 'c1'])
    })
  })

  test.each(['personal', 'brand'] as const)('Undo after a forget still works once the forget\'s own notice has read the %s list without the line', async scope => {
    const line = { key: 'mem_BBBBBBBBBBBBBBBBBBBBBB', text: 'Sort order tables by date', source: 'Sam told your Inhouse agent in a task', at: iso(2), scope: scope === 'brand' ? 'brand' : 'person' }
    // The server: only a line in use is listed, and a team line brought back waits for an Admin's OK, so it isn't.
    const row = { rev: 1, forgotten: false, waiting: false }
    const listed = () => (row.forgotten || row.waiting ? [] : [{ ...line, rev: row.rev }])
    const sent: unknown[] = []
    const t = await live({
      ...reads(),
      'GET /api/memory': () => ({ body: scope === 'brand' ? { team: listed().map(l => ({ group: 'Shared with the team', lines: [l] })), personal: [] } : { team: [], personal: listed() } }),
      [`PUT /api/memory/${scope}/${line.key}/forgotten`]: r => {
        const b = JSON.parse(r.body!) as { forgotten: boolean; ifRev: number }
        sent.push(b)
        if (b.ifRev !== row.rev) return refusal(409, 'conflict', { current: { ...line, rev: row.rev } })
        Object.assign(row, { rev: row.rev + 1, forgotten: b.forgotten, waiting: scope === 'brand' && !b.forgotten })
        return { body: { ...line, rev: row.rev, ...(row.forgotten ? { forgotten: true } : {}), ...(row.waiting ? { waiting: true } : {}) } }
      },
    })
    const keys = () => { const m = t.agent.read().memory; return [...m.team.flatMap(g => g.lines), ...m.personal].map(l => l.key) }
    t.sockets[0].onopen?.()
    await t.agent.forgetMemory(line.key, true)
    t.sockets[0].say({ type: 'changed', lists: ['memory'] })
    await settle(); await settle()
    expect(keys()).toEqual([])
    await t.agent.forgetMemory(line.key, false)
    expect(sent).toEqual([{ forgotten: true, ifRev: 1 }, { forgotten: false, ifRev: 2 }])
    expect(t.agent.getSnapshot().forgot).toEqual({})
    expect(keys(), 'a person\'s own line is back; a team line waits under Pending approval').toEqual(scope === 'brand' ? [] : [line.key])
  })

  test('an approvals notice hands the app the chats it names; one that names none, and a reconnect, name none', async () => {
    const t = await live()
    t.sockets[0].onopen?.()
    const heard: (readonly string[] | undefined)[] = []
    t.agent.onChanged(['approvals'], chats => { heard.push(chats) })
    t.sockets[0].say({ type: 'changed', lists: ['approvals', 'notifications'], chats: ['c1'] })
    t.sockets[0].say({ type: 'changed', lists: ['approvals'], chats: [] })
    t.sockets[0].say({ type: 'changed', lists: ['approvals'] })
    await settle(); await settle()
    expect(heard).toEqual([['c1'], [], undefined])
    t.sockets[0].onclose?.({ code: 1006 })
    t.timers.forEach(fn => fn())
    t.sockets[1].onopen?.()
    await settle(); await settle()
    expect(heard).toEqual([['c1'], [], undefined, undefined])
  })

  test('the bell is read once on its notice and once on a reconnect, and a chat job is never read here: its page reads it on the chat notice or a reconnect only', async () => {
    const t = await live()
    t.sockets[0].onopen?.()
    let jobReads = 0
    t.agent.onChanged(['chat'], () => { jobReads++ })
    const bell = t.count('/api/notifications')
    const timers = t.timers.length
    // No timer asks meanwhile: a quiet socket makes no read at all.
    await settle(); await settle()
    expect([t.count('/api/notifications'), jobReads, t.timers.length]).toEqual([bell, 0, timers])
    t.sockets[0].say({ type: 'changed', lists: ['notifications'] })
    await settle(); await settle()
    expect([t.count('/api/notifications'), jobReads]).toEqual([bell + 1, 0])
    // A job's state moves behind the chat notice.
    t.sockets[0].say({ type: 'changed', lists: ['chat'] })
    await settle(); await settle()
    expect(jobReads).toBe(1)
    // The socket was down: everything that may have changed is read once on reopen.
    t.sockets[0].onclose?.({ code: 1006 })
    t.timers.forEach(fn => fn())
    t.sockets[1].onopen?.()
    await settle(); await settle()
    expect([t.count('/api/notifications'), jobReads]).toEqual([bell + 2, 2])
  })

  test('run.started hands the run to the app', async () => {
    const t = await live()
    t.sockets[0].onopen?.()
    t.sockets[0].say({ type: 'run.started', runId: RUN, chatId: 'c1' })
    expect(t.started).toEqual([{ runId: RUN, chatId: 'c1' }])
  })

  test('catchUp reads every list at most once per 30 seconds, counted from the first load; a reopen after a drop catches up at once', async () => {
    const t = await live()
    t.sockets[0].onopen?.()
    const routines = t.count('/api/routines')
    // The first open isn't a reopen, and the focus a new page gets right after its load reads nothing more.
    t.agent.catchUp()
    await settle(); await settle()
    expect(t.count('/api/routines')).toBe(routines)
    expect(t.caughtUp()).toBe(0)
    // A catch-up makes every list stale: each page with its own copy is told once, and `me` is read once (not once for
    // the team's settings and once for the person's).
    let pages = 0
    t.agent.onChanged(['permissions', 'channels', 'audit'], () => { pages++ })
    const me = t.count('/api/me')
    t.tick(30_000)
    t.agent.catchUp()
    await settle(); await settle()
    expect(t.count('/api/routines')).toBe(routines + 1)
    expect(t.caughtUp()).toBe(1)
    expect(pages).toBe(1)
    expect(t.count('/api/me')).toBe(me + 1)
    t.tick(29_000)
    t.agent.catchUp()
    expect(t.caughtUp()).toBe(1)
    t.tick(1_000)
    t.agent.catchUp()
    expect(t.caughtUp()).toBe(2)
    // The lease ends (or the network drops): the socket comes back, and what changed meanwhile is read again.
    t.sockets[0].onclose?.({ code: 1006 })
    t.timers.forEach(fn => fn())
    t.sockets[1].onopen?.()
    expect(t.caughtUp()).toBe(3)
  })
})

describe('a notice while the page loads', () => {
  test("a list whose first read is still out is read again once it lands; one whose first read failed waits for its Retry", async () => {
    const s = server(reads({ chats: [chatRow('c1')] }))
    const held = new Map<string, () => void>()
    // The routines and skills first reads wait until the test lets them land; every other read answers at once.
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const path = String(input)
      if (held.size < 2 && (path === '/api/routines' || path === '/api/skills') && ![...held.keys()].includes(path)) {
        await new Promise<void>(r => held.set(path, r))
        if (path === '/api/skills') throw new TypeError('offline')
      }
      return s.fetch(input, init)
    }
    const sockets: FakeSocket[] = []
    const agent = new HttpAgent({ fetch, now: () => 5000, origin: '', openSocket: () => { const w = new FakeSocket(); sockets.push(w); return w }, after: () => undefined })
    const loaded = agent.whenLoaded()
    agent.live({ runStarted: () => undefined, caughtUp: () => undefined, filesMarked: () => undefined, trouble: () => undefined })
    await vi.waitFor(() => expect(sockets).toHaveLength(1))
    sockets[0].onopen?.()
    const count = (path: string) => s.calls.filter(c => c.method === 'GET' && c.path === path).length
    expect(agent.read().resources.routines.status).toBe('loading')
    sockets[0].say({ type: 'changed', lists: ['routines', 'skills'] })
    await settle()
    expect(count('/api/routines'), 'nothing read while the first read is out').toBe(0)
    held.get('/api/routines')!()
    held.get('/api/skills')!()
    await loaded
    await settle(); await settle()
    expect(count('/api/routines'), 'the first read, then the one the notice asked for').toBe(2)
    expect(agent.read().resources.skills.status).toBe('error')
    expect(count('/api/skills')).toBe(0)
  })
})
