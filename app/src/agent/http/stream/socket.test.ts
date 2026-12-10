// The chat socket over a fake WebSocket, fake timers and a fake reauth. Ways it could break what a person sees, written
// down before the tests:
//  - a re-attach from the last frame seen instead of the last contiguous seq (a hole stays for ever, or a frame shows twice);
//  - a re-attach loop: `attached` that says "more" when nothing new can come, or an unreadable frame that asks again;
//  - a close code that does the wrong thing: 4401 that doesn't ask the sign-in, 4409 that reconnects (it would loop on a server this build can't read), 1012 that doesn't hold and reconnect;
//  - a socket that is left open after the last run is detached, or after sign out, or that reconnects after either;
//  - a refused run that keeps being followed.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { resetBreadcrumbs, traceOf } from '../../../breadcrumbs'
import { ChatSocket, PREPARE_HOLD_MS } from './socket'
import { PREPARE_SOCKET_VERSION, SOCKET_VERSION } from '../client-shared'
import { CHAT_PROTOCOL_VERSION, PREPARE_VERSION } from '../../../../shared/contract/runs'
import type { SocketLike, SocketParts } from './socket'
import type { LinkState, LiveFrame, RunFrame } from '../../types'

class FakeSocket implements SocketLike {
  sent: { type: string; runId: string; fromSeq?: number }[] = []
  closedWith: number | null = null
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  send(data: string) { this.sent.push(JSON.parse(data)) }
  close(code?: number) { this.closedWith = code ?? 1000 }
  // The server's side.
  open() { this.onopen?.() }
  say(m: unknown) { this.onmessage?.({ data: JSON.stringify(m) }) }
  drop(code: number) { this.onclose?.({ code }) }
}

const RUN = 'r_AAAAAAAAAAAAAAAAAAAAAA'
const AT = { iso: '2026-11-20T10:00:00.000Z', ms: 1 }
const frame = (seq: number, o: Record<string, unknown> = {}) => ({ type: 'frame', frame: { v: 1, chatId: 'c1', runId: RUN, seq, at: AT, event: { type: 'notice', code: 'paused', n: seq }, ...o } })
const attached = (lastSeq: number, runId = RUN) => ({ type: 'attached', runId, lastSeq, live: true })

const parts: SocketParts = {
  accepts: v => v === 1,
  // An event is readable when it has a string type (a test makes one unreadable by dropping it).
  parseEvent: raw => (typeof raw === 'object' && raw !== null && typeof (raw as { type?: unknown }).type === 'string' ? (raw as never) : null),
  parseControl: raw => {
    const m = raw as { type?: string; runId?: string; lastSeq?: number; code?: string }
    if (m.type === 'attached') return { type: 'attached', runId: m.runId!, lastSeq: m.lastSeq! }
    if (m.type === 'refused') return { type: 'refused', runId: m.runId!, code: m.code as never }
    return null
  },
  parseNotice: raw => {
    const m = raw as { type?: string; lists?: string[]; runId?: string; chatId?: string }
    if (m.type === 'changed') return { type: 'changed', lists: m.lists! }
    if (m.type === 'run.started') return { type: 'run.started', runId: m.runId!, chatId: m.chatId! }
    return null
  },
  parseLive: raw => {
    const m = raw as { type?: string; runId?: string; frames?: LiveFrame[] }
    return m.type === 'live' && typeof m.runId === 'string' && Array.isArray(m.frames) ? { runId: m.runId, frames: m.frames } : null
  },
}

function rig(o: { reauth?: () => Promise<boolean>; prepares?: boolean; clock?: { now: number } } = {}) {
  const sockets: FakeSocket[] = []
  const timers: { fn: () => void; ms: number }[] = []
  const reauths: number[] = []
  const links: LinkState[] = []
  const notices: unknown[] = []
  let reopens = 0
  const troubles: { what: string; code?: unknown }[] = []
  const socket = new ChatSocket({
    open: () => { const s = new FakeSocket(); sockets.push(s); return s },
    parts: () => Promise.resolve(parts),
    ...(o.prepares === undefined ? {} : { prepares: o.prepares }),
    ...(o.clock === undefined ? {} : { now: () => o.clock!.now }),
    onReauth: () => { reauths.push(1); return o.reauth ? o.reauth() : Promise.resolve(true) },
    after: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    cancel: () => undefined,
    onNotice: n => notices.push(n),
    onReopen: () => { reopens++ },
    onTrouble: (what, e) => troubles.push({ what, code: (e as { code?: unknown }).code }),
  })
  socket.onLink(s => links.push(s))
  const got: number[] = []
  const attach = (fromSeq = 0, onRefused?: (c: string) => void) => socket.attach(RUN, (f: RunFrame) => got.push(f.seq), fromSeq, onRefused as never)
  /** Lets the chunk load and the socket open. */
  const settle = () => new Promise<void>(r => setTimeout(r, 0))
  return { socket, sockets, timers, reauths, links, got, attach, settle, notices, troubles, reopens: () => reopens }
}

describe('following a run', () => {
  test('opens with the first run, attaches from the seq asked for once it is open, and hands each frame on once and in order', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    expect(t.sockets).toHaveLength(1)
    t.sockets[0].open()
    expect(t.sockets[0].sent).toEqual([{ type: 'attach', runId: RUN, fromSeq: 0 }])
    for (const seq of [1, 2, 2, 3, 1]) t.sockets[0].say(frame(seq))
    expect(t.got).toEqual([1, 2, 3])
  })

  test('a gap asks once for a re-attach from the last contiguous seq, and the frames that fill it come out in order', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    const ws = t.sockets[0]
    ws.open()
    for (const seq of [1, 2, 4, 5]) ws.say(frame(seq))
    expect(t.got).toEqual([1, 2])
    expect(ws.sent.slice(1)).toEqual([{ type: 'attach', runId: RUN, fromSeq: 2 }])
    ws.say(frame(3)); ws.say(frame(4)); ws.say(frame(5))
    expect(t.got).toEqual([1, 2, 3, 4, 5])
  })

  test('after a drop it connects again and attaches from the last contiguous seq, not from the last frame seen', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    t.sockets[0].open()
    for (const seq of [1, 2, 4]) t.sockets[0].say(frame(seq))
    t.sockets[0].drop(1006)
    expect(t.socket.link()).toBe('held')
    expect(t.timers.map(x => x.ms)).toEqual([500])
    t.timers[0].fn()
    expect(t.sockets).toHaveLength(2)
    t.sockets[1].open()
    expect(t.sockets[1].sent).toEqual([{ type: 'attach', runId: RUN, fromSeq: 2 }])
    expect(t.socket.link()).toBe('live')
    t.sockets[1].say(frame(3)); t.sockets[1].say(frame(4))
    expect(t.got).toEqual([1, 2, 3, 4])
  })

  test('a server that accepts and then closes (1012 after the open) gets a growing wait: an open alone does not start it again; the first answer does', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    const waits: number[] = []
    for (let i = 0; i < 7; i++) {
      t.sockets[i].open()
      t.sockets[i].drop(1012)
      waits.push(t.timers.at(-1)!.ms)
      t.timers.at(-1)!.fn()
    }
    expect(waits).toEqual([500, 1000, 2000, 4000, 8000, 10_000, 10_000])
    // The server answers something this time: the wait starts over.
    t.sockets[7].open()
    t.sockets[7].say(attached(0))
    t.sockets[7].drop(1012)
    expect(t.timers.at(-1)!.ms).toBe(500)
  })

  test('a 4401 after every open with the sign-in fine: the first reconnect is at once, then the wait grows', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    const waits: number[] = []
    for (let i = 0; i < 4; i++) {
      t.sockets[i].open()
      t.sockets[i].drop(4401)
      await t.settle()
      waits.push(t.timers.at(-1)!.ms)
      t.timers.at(-1)!.fn()
    }
    expect(waits).toEqual([0, 500, 1000, 2000])
  })

  test('a close before the socket ever opened asks the sign-in: gone is the signed-out state with nothing reconnecting; fine reconnects with the growing wait', async () => {
    const gone = rig({ reauth: () => Promise.resolve(false) })
    gone.attach(0)
    await gone.settle()
    gone.sockets[0].drop(1006)
    await gone.settle()
    expect(gone.reauths).toHaveLength(1)
    expect(gone.timers).toEqual([])
    expect(gone.socket.link()).toBe('live')

    const fine = rig()
    fine.attach(0)
    await fine.settle()
    const waits: number[] = []
    for (let i = 0; i < 3; i++) {
      fine.sockets[i].drop(1006)
      await fine.settle()
      waits.push(fine.timers.at(-1)!.ms)
      fine.timers.at(-1)!.fn()
    }
    expect(fine.reauths).toHaveLength(3)
    expect(waits).toEqual([500, 1000, 2000])
  })

  test('while the sign-in is being asked, a new attach does not connect; it connects once the answer is in', async () => {
    let answer!: (ok: boolean) => void
    const t = rig({ reauth: () => new Promise<boolean>(r => { answer = r }) })
    t.attach(0)
    await t.settle()
    t.sockets[0].open()
    t.sockets[0].drop(4401)
    t.socket.attach('r_BBBBBBBBBBBBBBBBBBBBBB', () => undefined, 0)
    await t.settle()
    expect(t.sockets).toHaveLength(1)
    answer(true)
    await t.settle()
    t.timers.at(-1)!.fn()
    expect(t.sockets).toHaveLength(2)
  })

  test('`attached` that says the server holds more than the feed has attaches again from the contiguous seq, and never twice from the same place', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    const ws = t.sockets[0]
    ws.open()
    for (const seq of [1, 2, 3]) ws.say(frame(seq))
    ws.say(attached(10))
    ws.say(attached(10))
    ws.say(attached(10))
    expect(ws.sent.slice(1)).toEqual([{ type: 'attach', runId: RUN, fromSeq: 3 }])
    // Progress (a page of the replay came) lets it ask from further on.
    for (const seq of [4, 5]) ws.say(frame(seq))
    ws.say(attached(10))
    expect(ws.sent.slice(1)).toEqual([{ type: 'attach', runId: RUN, fromSeq: 3 }, { type: 'attach', runId: RUN, fromSeq: 5 }])
  })

  test('an event it can\'t read is skipped without a re-attach, and the frames after it still come', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    const ws = t.sockets[0]
    ws.open()
    ws.say(frame(1)); ws.say(frame(2, { event: { nothing: true } })); ws.say(frame(3))
    expect(t.got).toEqual([1, 3])
    expect(ws.sent).toHaveLength(1)
  })

  test('a frame of a version this build can\'t read asks for a reload: the socket closes, nothing reconnects, nothing more is followed', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    const ws = t.sockets[0]
    ws.open()
    ws.say(frame(1)); ws.say(frame(2, { v: 2 })); ws.say(frame(3))
    expect(t.got).toEqual([1])
    expect(t.socket.link()).toBe('reload')
    expect(ws.closedWith).not.toBeNull()
    expect(t.timers).toEqual([])
    t.attach(0)
    await t.settle()
    expect(t.sockets).toHaveLength(1)
  })

  test('a refused run calls onRefused with the code and is followed no more; the last one closes the socket', async () => {
    const t = rig()
    const refused: string[] = []
    t.attach(0, c => refused.push(c))
    await t.settle()
    const ws = t.sockets[0]
    ws.open()
    ws.say({ type: 'refused', runId: RUN, code: 'not_found' })
    ws.say(frame(1))
    expect(refused).toEqual(['not_found'])
    expect(t.got).toEqual([])
    expect(ws.closedWith).not.toBeNull()
  })

  test('a second run on an open socket attaches at once; detaching sends detach, and the last detach closes the socket', async () => {
    const t = rig()
    const other = 'r_BBBBBBBBBBBBBBBBBBBBBB'
    const off1 = t.attach(0)
    await t.settle()
    const ws = t.sockets[0]
    ws.open()
    const off2 = t.socket.attach(other, () => undefined, 7)
    expect(ws.sent.at(-1)).toEqual({ type: 'attach', runId: other, fromSeq: 7 })
    off1()
    expect(ws.sent.at(-1)).toEqual({ type: 'detach', runId: RUN })
    expect(ws.closedWith).toBeNull()
    off2()
    expect(ws.closedWith).not.toBeNull()
    expect(t.timers).toEqual([])
  })

  test("live frames go to their run's onLive as they come, never through the feed: no seq, no re-attach, none after the detach", async () => {
    const t = rig()
    const live: LiveFrame[][] = []
    const words = (text: string, offset: number): LiveFrame => ({ kind: 'text', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', block: 0, offset, text })
    const off = t.socket.attach(RUN, (f: RunFrame) => t.got.push(f.seq), 0, undefined, frames => live.push(frames))
    await t.settle()
    const ws = t.sockets[0]
    ws.open()
    ws.say({ type: 'live', runId: RUN, frames: [words('Hel', 0)] })
    ws.say(frame(1))
    ws.say({ type: 'live', runId: 'r_BBBBBBBBBBBBBBBBBBBBBB', frames: [words('other', 0)] })
    ws.say({ type: 'live', runId: RUN, frames: [words('lo', 3)] })
    expect(live).toEqual([[words('Hel', 0)], [words('lo', 3)]])
    expect(t.got).toEqual([1])
    expect(ws.sent).toEqual([{ type: 'attach', runId: RUN, fromSeq: 0 }])
    off()
    ws.say({ type: 'live', runId: RUN, frames: [words('!', 5)] })
    expect(live).toHaveLength(2)
  })
})

describe('what each close code does (design 4.10)', () => {
  test('4401 asks the sign-in; still signed in reconnects at once and re-attaches from the contiguous seq', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    t.sockets[0].open()
    t.sockets[0].say(frame(1))
    t.sockets[0].drop(4401)
    expect(t.reauths).toHaveLength(1)
    expect(t.socket.link()).toBe('held')
    await t.settle()
    expect(t.timers.map(x => x.ms)).toEqual([0])
    t.timers[0].fn()
    t.sockets[1].open()
    expect(t.sockets[1].sent).toEqual([{ type: 'attach', runId: RUN, fromSeq: 1 }])
  })

  test('4401 with the sign-in gone drops every run and does not reconnect', async () => {
    const t = rig({ reauth: () => Promise.resolve(false) })
    t.attach(0)
    await t.settle()
    t.sockets[0].open()
    t.sockets[0].drop(4401)
    await t.settle()
    expect(t.timers).toEqual([])
    expect(t.sockets).toHaveLength(1)
  })

  test('4409 asks for a reload and never reconnects', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    t.sockets[0].open()
    t.sockets[0].drop(4409)
    expect(t.socket.link()).toBe('reload')
    expect(t.timers).toEqual([])
  })

  test('1012 shows held, reconnects, and is live again once it is open', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    t.sockets[0].open()
    t.sockets[0].drop(1012)
    expect(t.links).toEqual(['held'])
    t.timers[0].fn()
    t.sockets[1].open()
    expect(t.links).toEqual(['held', 'live'])
  })

  test('sign out closes the socket first: nothing reconnects, and a drop that follows does nothing', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    const ws = t.sockets[0]
    ws.open()
    t.socket.close()
    expect(ws.closedWith).not.toBeNull()
    ws.drop(1006)
    expect(t.timers).toEqual([])
    expect(t.sockets).toHaveLength(1)
  })
})

describe('kept open for live notices', () => {
  test('opens with no run followed, hands each notice on, and stays open when the last run detaches', async () => {
    const t = rig()
    t.socket.keep(true)
    await t.settle()
    expect(t.sockets).toHaveLength(1)
    const ws = t.sockets[0]
    ws.open()
    ws.say({ type: 'changed', lists: ['routines'] })
    ws.say({ type: 'run.started', runId: RUN, chatId: 'c1' })
    ws.say({ type: 'something_newer' })
    expect(t.notices).toEqual([{ type: 'changed', lists: ['routines'] }, { type: 'run.started', runId: RUN, chatId: 'c1' }])
    const off = t.attach(0)
    expect(ws.sent).toEqual([{ type: 'attach', runId: RUN, fromSeq: 0 }])
    off()
    expect(ws.sent.at(-1)).toEqual({ type: 'detach', runId: RUN })
    expect(ws.closedWith).toBeNull()
    // Let go with no run followed: it closes.
    t.socket.keep(false)
    expect(ws.closedWith).toBe(1000)
  })

  test('a drop reconnects without saying held (no run is followed) and says it reopened; the first open never does', async () => {
    const t = rig()
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].open()
    expect(t.reopens()).toBe(0)
    t.sockets[0].drop(1006)
    expect(t.links).toEqual([])
    expect(t.timers).toHaveLength(1)
    t.timers[0].fn()
    expect(t.sockets).toHaveLength(2)
    t.sockets[1].open()
    expect(t.reopens()).toBe(1)
  })

  test("a lease's end (4401) with the sign-in fine reconnects and reopens; with it gone nothing is kept", async () => {
    const fine = rig()
    fine.socket.keep(true)
    await fine.settle()
    fine.sockets[0].open()
    fine.sockets[0].drop(4401)
    await fine.settle()
    fine.timers[0].fn()
    fine.sockets[1].open()
    expect(fine.reopens()).toBe(1)

    const gone = rig({ reauth: () => Promise.resolve(false) })
    gone.socket.keep(true)
    await gone.settle()
    gone.sockets[0].open()
    gone.sockets[0].drop(4401)
    await gone.settle()
    expect(gone.timers).toEqual([])
    // A run followed later opens a socket for itself again: keeping was dropped with the sign-in, not the socket.
    gone.attach(0)
    await gone.settle()
    expect(gone.sockets).toHaveLength(2)
  })
})

describe('what a client error report learns from the socket', () => {
  beforeEach(() => { resetBreadcrumbs(); vi.stubGlobal('location', { hash: '#/today' }) })

  test('breadcrumbs for the attach, the open, a drop with its close code and a close before any open', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    t.sockets[0].open()
    t.sockets[0].drop(1012)
    await t.settle()
    t.timers.at(-1)!.fn()
    t.sockets[1].drop(1006)
    expect(traceOf().crumbs.map(({ k, n, id }) => ({ k, n, id }))).toEqual([
      { k: 'run.attach', n: undefined, id: RUN },
      { k: 'socket.open', n: undefined, id: undefined },
      { k: 'socket.close', n: 1012, id: undefined },
      { k: 'socket.error', n: 1006, id: undefined },
    ])
    vi.unstubAllGlobals()
  })

  test('a crumb for the run that is let go, once', async () => {
    const t = rig()
    const detach = t.attach(0)
    await t.settle()
    t.sockets[0].open()
    detach()
    detach()
    expect(traceOf().crumbs.map(({ k, id }) => ({ k, id })).filter(c => c.k === 'run.detach')).toEqual([{ k: 'run.detach', id: RUN }])
    vi.unstubAllGlobals()
  })

  test('a refused run is troubled with the server\'s code', async () => {
    const t = rig()
    t.attach(0)
    await t.settle()
    t.sockets[0].open()
    t.sockets[0].say({ type: 'refused', runId: RUN, code: 'not_found' })
    expect(t.troubles).toEqual([{ what: 'the server refused to follow the run', code: 'not_found' }])
    vi.unstubAllGlobals()
  })
})

// A new chat's page says its id ahead (`prepare`, the server's `SESSION_PRESTART`): on an open socket at once, on one not
// open yet when it opens (the newest only, within PREPARE_HOLD_MS); never opens a socket, never sent by an older version's socket.
describe("a new chat's prepare", () => {
  test('the plain file keeps the contract: the socket opens at the chat version, which reads prepare', () => {
    expect(SOCKET_VERSION).toBe(CHAT_PROTOCOL_VERSION)
    expect(PREPARE_SOCKET_VERSION).toBe(PREPARE_VERSION)
  })

  test('goes on an open socket, with the id and model only', async () => {
    const t = rig({ prepares: true })
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].open()
    expect(t.socket.prepare('chat-new-a-1', 'sonnet')).toBe(true)
    expect(t.sockets[0].sent).toEqual([{ type: 'prepare', chatId: 'chat-new-a-1', model: 'sonnet' }])
  })

  test('with no open socket it is held and sent when the socket opens; none is opened for it', async () => {
    const t = rig({ prepares: true })
    expect(t.socket.prepare('chat-new-a-1', 'sonnet')).toBe(true)
    await t.settle()
    expect(t.sockets).toEqual([])
    t.socket.keep(true)
    await t.settle()
    expect(t.sockets[0].sent).toEqual([])
    t.sockets[0].open()
    expect(t.sockets[0].sent).toEqual([{ type: 'prepare', chatId: 'chat-new-a-1', model: 'sonnet' }])
  })

  test('the newest held one is the one sent, and one held too long is dropped', async () => {
    const clock = { now: 1_000 }
    const t = rig({ prepares: true, clock })
    t.socket.prepare('chat-new-a-1', 'sonnet')
    t.socket.prepare('chat-new-b-2', 'opus')
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].open()
    expect(t.sockets[0].sent).toEqual([{ type: 'prepare', chatId: 'chat-new-b-2', model: 'opus' }])

    const late = rig({ prepares: true, clock })
    late.socket.prepare('chat-new-a-1', 'sonnet')
    clock.now += PREPARE_HOLD_MS + 1
    late.socket.keep(true)
    await late.settle()
    late.sockets[0].open()
    expect(late.sockets[0].sent).toEqual([])
  })

  test('a held one goes nowhere after sign-out', async () => {
    const t = rig({ prepares: true })
    t.socket.prepare('chat-new-a-1', 'sonnet')
    t.socket.close()
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].open()
    expect(t.sockets[0].sent).toEqual([])
  })

  test("a socket of a version the server doesn't read it at (v1) never sends it", async () => {
    for (const prepares of [false, undefined]) {
      const t = rig({ prepares })
      t.socket.keep(true)
      await t.settle()
      t.sockets[0].open()
      expect(t.socket.prepare('chat-new-a-1', 'sonnet')).toBe(false)
      expect(t.sockets[0].sent).toEqual([])
    }
  })
})
