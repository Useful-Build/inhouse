// The chat socket's heartbeat, over a fake WebSocket and its own fake timer. Ways it could fail, written first:
//  - a socket that died without a close (a laptop's sleep, a network change) stays "open" for ever: no notice can
//    arrive, nothing reconnects, and the page shows old rows until a reload;
//  - a quiet but healthy socket (its ping answered, or any frame or notice arriving) is dropped;
//  - the drop isn't a reopen, so what was missed while it was dead is never read again;
//  - a heartbeat outlives its socket (a close, a sign out) and pings or drops the next one;
//  - a server that doesn't answer pings at all (one from before the heartbeat, after a rollback) has every tab's socket
//    dropped every 35 seconds, each time reading every list again;
//  - a server rolled back while a tab is open (it answered once, then never again) has that tab's sockets dropped
//    every 35 seconds for as long as the tab stays open;
//  - a socket that dies before its first ping is answered (a lid closed soon after the page loaded) is taken for that
//    old server, and stays "open" with no notices;
//  - the same after the page had heard answers on an earlier socket: the lid closes again before the new socket's first
//    answer, and the page, taking that for a rolled-back server, keeps a dead socket for good;
//  - a tab in the background, whose timers run a minute late, is taken for one that slept, and an older server's socket
//    is dropped every time.
import { describe, expect, test } from 'vitest'
import { SOCKET_PING, SOCKET_PONG } from '../../../../shared/contract/keys'
import { BEAT_EVERY_MS, BEAT_WAIT_MS, ChatSocket, SLEPT_MS } from './socket'
import type { SocketLike, SocketParts } from './socket'

class FakeSocket implements SocketLike {
  sent: string[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  send(data: string) { this.sent.push(data) }
  close() { this.closed = true }
}
const parts: SocketParts = { accepts: () => true, parseEvent: () => null, parseControl: () => null, parseNotice: raw => ((raw as { type?: string }).type === 'changed' ? { type: 'changed', lists: (raw as { lists: string[] }).lists } : null), parseLive: () => null }

function rig() {
  const sockets: FakeSocket[] = []
  const reconnects: (() => void)[] = []
  /** The heartbeat's pending timers, by handle; a cancelled one is gone. */
  const beats = new Map<number, { fn: () => void; ms: number }>()
  let handle = 0
  let reopens = 0
  let clock = 0
  const socket = new ChatSocket({
    now: () => clock,
    open: () => { const s = new FakeSocket(); sockets.push(s); return s },
    parts: () => Promise.resolve(parts),
    onReauth: () => Promise.resolve(true),
    after: fn => { reconnects.push(fn); return reconnects.length },
    cancel: () => undefined,
    beatAfter: (fn, ms) => { beats.set(++handle, { fn, ms }); return handle },
    cancelBeat: h => { beats.delete(h as number) },
    onReopen: () => { reopens++ },
  })
  /** Runs the one pending heartbeat timer, which must be waiting `ms`. */
  const beat = (ms: number) => {
    expect([...beats.values()].map(b => b.ms)).toEqual([ms])
    const [[h, b]] = [...beats]
    beats.delete(h)
    b.fn()
  }
  const settle = () => new Promise<void>(r => setTimeout(r, 0))
  /** The page sleeps (a lid closed, a suspended tab): its timers come `ms` later than they were set for. */
  const sleep = (ms: number) => { clock += ms }
  return { socket, sockets, reconnects, beats, beat, settle, sleep, reopens: () => reopens }
}

describe('the heartbeat', () => {
  test('a silent socket is dropped after one unanswered ping, reconnects, and the new one counts as a reopen', async () => {
    const t = rig()
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].onopen?.()
    // This server answers pings, so its silence means something.
    t.beat(BEAT_EVERY_MS)
    t.sockets[0].onmessage?.({ data: SOCKET_PONG })
    t.beat(BEAT_WAIT_MS)
    t.beat(BEAT_EVERY_MS)
    expect(t.sockets[0].sent).toEqual([SOCKET_PING, SOCKET_PING])
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[0].closed).toBe(true)
    // Its late events mean nothing now.
    expect(t.sockets[0].onmessage).toBeNull()
    expect(t.reconnects).toHaveLength(1)
    t.reconnects[0]()
    t.sockets[1].onopen?.()
    expect(t.reopens()).toBe(1)
    // The new socket has a heartbeat of its own.
    t.beat(BEAT_EVERY_MS)
    expect(t.sockets[1].sent).toEqual([SOCKET_PING])
  })

  test("the server's answer, or anything else that arrives, keeps the socket: it is asked again later, never dropped", async () => {
    const t = rig()
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].onopen?.()
    for (const reply of [SOCKET_PONG, JSON.stringify({ type: 'changed', lists: ['routines'] })]) {
      t.beat(BEAT_EVERY_MS)
      t.sockets[0].onmessage?.({ data: reply })
      t.beat(BEAT_WAIT_MS)
      expect(t.sockets[0].closed).toBe(false)
    }
    expect(t.sockets[0].sent).toEqual([SOCKET_PING, SOCKET_PING])
    expect(t.sockets).toHaveLength(1)
    expect(t.reopens()).toBe(0)
    // Something heard before a ping doesn't answer that ping.
    t.sockets[0].onmessage?.({ data: SOCKET_PONG })
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[0].closed).toBe(true)
  })

  test('a first ping nobody answers drops the socket once: a dead one is found, and the new socket is judged as any other', async () => {
    const t = rig()
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].onopen?.()
    // The lid closed 20 seconds after the page loaded: no pong has ever been heard here.
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[0].closed).toBe(true)
    expect(t.sockets[0].onmessage).toBeNull()
    expect(t.reconnects).toHaveLength(1)
    t.reconnects[0]()
    t.sockets[1].onopen?.()
    expect(t.reopens()).toBe(1)
    // The new socket's server answers: from here on silence means a dead socket.
    t.beat(BEAT_EVERY_MS)
    t.sockets[1].onmessage?.({ data: SOCKET_PONG })
    t.beat(BEAT_WAIT_MS)
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[1].closed).toBe(true)
  })

  test('a server that answers no ping at all costs one extra socket per page, never a loop: the second silent socket stays, with its notices', async () => {
    const t = rig()
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].onopen?.()
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[0].closed).toBe(true)
    t.reconnects[0]()
    t.sockets[1].onopen?.()
    t.beat(BEAT_EVERY_MS)
    expect(t.sockets[1].sent).toEqual([SOCKET_PING])
    t.beat(BEAT_WAIT_MS)
    // Two sockets in a row never answered: a server from before the heartbeat. This one stays and isn't asked again.
    expect(t.sockets[1].closed).toBe(false)
    expect(t.reconnects).toHaveLength(1)
    expect(t.beats.size).toBe(0)
    expect(t.sockets[1].onmessage).not.toBeNull()
    // A real close reconnects as ever; the next socket asks once and stays too.
    t.sockets[1].onclose?.({ code: 1006 })
    t.reconnects[1]()
    t.sockets[2].onopen?.()
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[2].closed).toBe(false)
    expect(t.beats.size).toBe(0)
    // Unless it answers: then it is held to it.
    t.sockets[2].onclose?.({ code: 1006 })
    t.reconnects[2]()
    t.sockets[3].onopen?.()
    t.beat(BEAT_EVERY_MS)
    t.sockets[3].onmessage?.({ data: SOCKET_PONG })
    t.beat(BEAT_WAIT_MS)
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[3].closed).toBe(true)
  })

  test('a server rolled back under an open tab (it answered, then never again) costs one drop: the next silent socket stays', async () => {
    const t = rig()
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].onopen?.()
    t.beat(BEAT_EVERY_MS)
    t.sockets[0].onmessage?.({ data: SOCKET_PONG })
    t.beat(BEAT_WAIT_MS)
    // The server is replaced by one from before the heartbeat: silence from here on.
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[0].closed).toBe(true)
    t.reconnects[0]()
    t.sockets[1].onopen?.()
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    // An answer heard on an earlier socket says nothing about this one's server: it stays, with its notices.
    expect(t.sockets[1].closed).toBe(false)
    expect(t.reconnects).toHaveLength(1)
    expect(t.beats.size).toBe(0)
    expect(t.reopens()).toBe(1)
  })

  test('a socket that closed, or that nothing keeps any more, has no heartbeat left', async () => {
    const t = rig()
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].onopen?.()
    expect(t.beats.size).toBe(1)
    t.sockets[0].onclose?.({ code: 1006 })
    expect(t.beats.size).toBe(0)
    t.reconnects[0]()
    t.sockets[1].onopen?.()
    expect(t.beats.size).toBe(1)
    t.socket.keep(false)
    expect(t.beats.size).toBe(0)
  })

  test('a socket that dies right after a drop, once the page has heard answers, is dropped too when the page slept: the lid closes twice', async () => {
    const t = rig()
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].onopen?.()
    t.beat(BEAT_EVERY_MS)
    t.sockets[0].onmessage?.({ data: SOCKET_PONG })
    t.beat(BEAT_WAIT_MS)
    // The laptop wakes: the first socket is silent and dropped. A new one opens and the lid closes before its first ping.
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[0].closed).toBe(true)
    t.reconnects[0]()
    t.sockets[1].onopen?.()
    // Hours later the page wakes: the new socket's ping timer comes late, and nothing answers it.
    t.sleep(3 * 60 * 60 * 1000)
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[1].closed, 'a dead socket, not an older server').toBe(true)
    expect(t.reconnects).toHaveLength(2)
    t.reconnects[1]()
    t.sockets[2].onopen?.()
    expect(t.reopens()).toBe(2)
  })

  test('a page that slept between a ping and its wait drops the silent socket too, and a tab only a minute late does not', async () => {
    const t = rig()
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].onopen?.()
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[0].closed, 'the first silence: dropped once').toBe(true)
    t.reconnects[0]()
    t.sockets[1].onopen?.()
    // A background tab's timers run about a minute late: that is not a sleep, so an older server's socket stays.
    t.sleep(SLEPT_MS - 1)
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[1].closed).toBe(false)
    expect(t.beats.size).toBe(0)
    t.sockets[1].onclose?.({ code: 1006 })
    t.reconnects[1]()
    t.sockets[2].onopen?.()
    t.beat(BEAT_EVERY_MS)
    // The lid closes right after the ping goes out.
    t.sleep(SLEPT_MS + BEAT_WAIT_MS + 1)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[2].closed).toBe(true)
  })
})
