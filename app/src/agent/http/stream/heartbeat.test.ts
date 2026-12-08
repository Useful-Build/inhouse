// The chat socket's heartbeat, over a fake WebSocket and its own fake timer. Ways it could fail, written first:
//  - a socket that died without a close (a laptop's sleep, a network change) stays "open" for ever: no notice can
//    arrive, nothing reconnects, and the page shows old rows until a reload;
//  - a quiet but healthy socket (its ping answered, or any frame or notice arriving) is dropped;
//  - the drop isn't a reopen, so what was missed while it was dead is never read again;
//  - a heartbeat outlives its socket (a close, a sign out) and pings or drops the next one;
//  - a server that doesn't answer pings at all (one from before the heartbeat, after a rollback) has every tab's socket
//    dropped every 35 seconds, each time reading every list again.
import { describe, expect, test } from 'vitest'
import { SOCKET_PING, SOCKET_PONG } from '../../../../shared/contract/keys'
import { BEAT_EVERY_MS, BEAT_WAIT_MS, ChatSocket } from './socket'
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
const parts: SocketParts = { accepts: () => true, parseEvent: () => null, parseControl: () => null, parseNotice: raw => ((raw as { type?: string }).type === 'changed' ? { type: 'changed', lists: (raw as { lists: string[] }).lists } : null) }

function rig() {
  const sockets: FakeSocket[] = []
  const reconnects: (() => void)[] = []
  /** The heartbeat's pending timers, by handle; a cancelled one is gone. */
  const beats = new Map<number, { fn: () => void; ms: number }>()
  let handle = 0
  let reopens = 0
  const socket = new ChatSocket({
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
  return { socket, sockets, reconnects, beats, beat, settle, reopens: () => reopens }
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

  test('a server that has never answered a ping is not dropped for its silence, nor asked again on that socket; the next socket asks once more', async () => {
    const t = rig()
    t.socket.keep(true)
    await t.settle()
    t.sockets[0].onopen?.()
    t.beat(BEAT_EVERY_MS)
    expect(t.sockets[0].sent).toEqual([SOCKET_PING])
    t.beat(BEAT_WAIT_MS)
    // Silence from a server that never answered proves nothing: the socket stays, with its notices.
    expect(t.sockets[0].closed).toBe(false)
    expect(t.reconnects).toHaveLength(0)
    expect(t.beats.size).toBe(0)
    expect(t.sockets[0].onmessage).not.toBeNull()
    // A real close reconnects as ever, and the new socket asks again: a server that answers now is held to it.
    t.sockets[0].onclose?.({ code: 1006 })
    t.reconnects[0]()
    t.sockets[1].onopen?.()
    t.beat(BEAT_EVERY_MS)
    t.sockets[1].onmessage?.({ data: SOCKET_PONG })
    t.beat(BEAT_WAIT_MS)
    t.beat(BEAT_EVERY_MS)
    t.beat(BEAT_WAIT_MS)
    expect(t.sockets[1].closed).toBe(true)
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
})
