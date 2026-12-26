// The /proc/net/tcp* parser and the peer lookup. Ways they could fail, written first:
// - an address decodes in the wrong byte order (IPv4 words are little-endian on our hosts);
// - IPv6 text differs from how Node reports the same address, so a real caller never matches;
// - a v4-mapped IPv6 entry doesn't match the IPv4 address Node gives;
// - a garbage or header line parses, or throws;
// - the lookup matches the proxy's own (root-owned) socket, a listening socket, or one of several ambiguous entries;
// - the API's peer check lets a session user's local process in, or a local peer it can't see, or shuts the Worker out;
// - one read that misses the caller refuses it for good, or a caller found with another uid is looked up again;
// - an answer is taken for a connection that has gone, whose port may by then be another user's.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { coalescedReader, decideApiPeer, readTcpTableFiles, decodeAddress, findPeerUid, hostAddresses, normaliseAddress, parseProcNetTcp, readPeerUid, type TcpEntry } from '../../src/proxy/proc-net.ts'

const HEADER = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode'
const hex = (n: number, w: number) => n.toString(16).toUpperCase().padStart(w, '0')
/** The kernel's encoding: each 32-bit word's bytes reversed (little-endian host). */
const word = (b: number[]) => [...b].reverse().map((x) => hex(x, 2)).join('')
const v4hex = (bytes: number[]) => word(bytes)
const v6hex = (bytes: number[]) => [0, 4, 8, 12].map((i) => word(bytes.slice(i, i + 4))).join('')
const line = (i: number, l: string, lp: number, r: string, rp: number, st: number, uid: number) =>
  `${String(i).padStart(4)}: ${l}:${hex(lp, 4)} ${r}:${hex(rp, 4)} ${hex(st, 2)} 00000000:00000000 00:00000000 00000000 ${String(uid).padStart(5)}        0 12345 1 0000000000000000 20 4 30 10 -1`

const byte = fc.integer({ min: 0, max: 255 })
const port = fc.integer({ min: 1, max: 65535 })
const uid = fc.integer({ min: 0, max: 2 ** 31 })

describe('parseProcNetTcp', () => {
  it('reads a real-looking IPv4 table', () => {
    const text = `${HEADER}\n   0: 0100007F:1F91 00000000:0000 0A 00000000:00000000 00:00000000 00000000     0        0 1 1 0 100 0 0 10 0\n   1: 0100007F:D2A4 0100007F:1F91 01 00000000:00000000 00:00000000 00000000  1001        0 2 1 0 20 4 30 10 -1\n`
    expect(parseProcNetTcp(text)).toEqual([
      { local: { address: '127.0.0.1', port: 8081 }, remote: { address: '0.0.0.0', port: 0 }, state: 10, uid: 0 },
      { local: { address: '127.0.0.1', port: 53924 }, remote: { address: '127.0.0.1', port: 8081 }, state: 1, uid: 1001 },
    ])
  })

  it.prop([fc.array(byte, { minLength: 4, maxLength: 4 }), port, fc.array(byte, { minLength: 4, maxLength: 4 }), port, fc.integer({ min: 1, max: 11 }), uid])(
    'IPv4 entries decode to the address and port that were encoded',
    (l, lp, r, rp, st, u) => {
      const [e] = parseProcNetTcp(line(0, v4hex(l), lp, v4hex(r), rp, st, u))
      expect(e).toEqual({ local: { address: l.join('.'), port: lp }, remote: { address: r.join('.'), port: rp }, state: st, uid: u })
    },
  )

  it.prop([fc.array(byte, { minLength: 16, maxLength: 16 }), port, uid])('IPv6 entries decode the way Node writes the address', (bytes, p, u) => {
    const [e] = parseProcNetTcp(line(0, v6hex(bytes), p, v6hex(bytes), p, 1, u))
    const mapped = bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 255 && bytes[11] === 255
    // Node's own canonical text for the same 16 bytes (WHATWG URL serialisation, RFC 5952 compression).
    const groups = Array.from({ length: 8 }, (_, i) => ((bytes[2 * i]! << 8) | bytes[2 * i + 1]!).toString(16)).join(':')
    const nodeText = new URL(`http://[${groups}]/`).hostname.slice(1, -1)
    expect(e!.local.address).toBe(mapped ? bytes.slice(12).join('.') : nodeText)
    expect(normaliseAddress(nodeText)).toBe(e!.local.address)
  })

  it('reads ::1 and a v4-mapped loopback', () => {
    expect(decodeAddress('00000000000000000000000001000000')).toBe('::1')
    expect(decodeAddress('0000000000000000FFFF00000100007F')).toBe('127.0.0.1')
    expect(normaliseAddress('::ffff:127.0.0.1')).toBe('127.0.0.1')
    expect(normaliseAddress('::1')).toBe('::1')
  })

  it.prop([fc.string()])('skips garbage lines without throwing', (junk) => {
    const good = line(1, v4hex([127, 0, 0, 1]), 5000, v4hex([127, 0, 0, 1]), 8081, 1, 42)
    const entries = parseProcNetTcp(`${HEADER}\n${junk}\n${good}\n`)
    expect(entries.at(-1)).toEqual({ local: { address: '127.0.0.1', port: 5000 }, remote: { address: '127.0.0.1', port: 8081 }, state: 1, uid: 42 })
  })

  it('skips malformed fields', () => {
    for (const bad of [
      '   0: 0100007G:1F91 0100007F:D2A4 01 0 0 0 1000 0',
      '   0: 0100007F:1F9 0100007F:D2A4 01 0 0 0 1000 0',
      '   0: 0100007F1F91 0100007F:D2A4 01 0 0 0 1000 0',
      '   0: 0100007F:1F91 0100007F:D2A4 01 0 0 0 -5 0',
      '   0: 0100007F:1F91 0100007F:D2A4',
      'x0: 0100007F:1F91 0100007F:D2A4 01 0 0 0 1000 0',
    ])
      expect(parseProcNetTcp(bad)).toEqual([])
  })
})

describe('findPeerUid', () => {
  const proxy = { address: '127.0.0.1', port: 8081 }
  const client = { address: '127.0.0.1', port: 53924 }
  const conn = { localAddress: '127.0.0.1', localPort: 8081, remoteAddress: '127.0.0.1', remotePort: 53924 }
  const listening: TcpEntry = { local: proxy, remote: { address: '0.0.0.0', port: 0 }, state: 10, uid: 0 }
  const proxySide: TcpEntry = { local: proxy, remote: client, state: 1, uid: 0 }
  const clientSide: TcpEntry = { local: client, remote: proxy, state: 1, uid: 1001 }

  it("finds the client's uid, not the proxy's own socket", () => {
    expect(findPeerUid([listening, proxySide, clientSide], conn)).toBe(1001)
  })

  it('a v4-mapped connection matches the IPv4 entry', () => {
    expect(findPeerUid([clientSide], { ...conn, localAddress: '::ffff:127.0.0.1', remoteAddress: '::ffff:127.0.0.1' })).toBe(1001)
  })

  it('no match, a non-established match, or two matches: null', () => {
    expect(findPeerUid([listening, proxySide], conn)).toBeNull()
    expect(findPeerUid([{ ...clientSide, state: 6 }], conn)).toBeNull()
    expect(findPeerUid([clientSide, { ...clientSide, uid: 1002 }], conn)).toBeNull()
  })

  it.prop([fc.array(fc.record({ lp: port, rp: port, u: uid }), { maxLength: 20 }), port, uid])(
    'only an entry with both ends swapped matches',
    (others, cp, u) => {
      const entries: TcpEntry[] = others
        .filter((o) => !(o.lp === cp && o.rp === 8081))
        .map((o) => ({ local: { address: '127.0.0.1', port: o.lp }, remote: { address: '127.0.0.1', port: o.rp }, state: 1, uid: o.u }))
      const c = { ...conn, remotePort: cp }
      expect(findPeerUid(entries, c)).toBeNull()
      entries.push({ local: { address: '127.0.0.1', port: cp }, remote: proxy, state: 1, uid: u })
      expect(findPeerUid(entries, c)).toBe(u)
    },
  )
})

describe('readPeerUid', () => {
  const proxy = { address: '127.0.0.1', port: 8081 }
  const client = { address: '127.0.0.1', port: 53924 }
  const proxySide: TcpEntry = { local: proxy, remote: client, state: 1, uid: 0 }
  const row = (uid: number, state = 1): TcpEntry => ({ local: client, remote: proxy, state, uid })
  /** Reads `tables` in turn (the last one again once they run out) for a connection that is up until `up` says not. */
  const lookup = async (tables: TcpEntry[][], up: (reads: number) => boolean = () => true) => {
    let reads = 0
    const logs: Record<string, unknown>[] = []
    const socket = { localAddress: '127.0.0.1', localPort: 8081, remoteAddress: '127.0.0.1', remotePort: 53924, _handle: { getpeername: () => (up(reads) ? 0 : -107) } }
    const uid = await readPeerUid(socket, (e) => logs.push(e), async () => [proxySide, ...tables[Math.min(reads++, tables.length - 1)]!])
    return { uid, reads, logs }
  }

  it('found on the first read: one read, nothing logged', async () => {
    expect(await lookup([[row(1001)]])).toEqual({ uid: 1001, reads: 1, logs: [] })
  })

  it('the first read misses it and the second has it: its uid', async () => {
    expect(await lookup([[], [row(1001)]])).toEqual({ uid: 1001, reads: 2, logs: [] })
  })

  it('never found: null after a fixed number of reads, logged with counts only', async () => {
    expect(await lookup([[]])).toEqual({ uid: null, reads: 4, logs: [{ type: 'proxy_peer_unknown', matches: 0, tries: 4, connected: true }] })
  })

  it.each([0, 1002])('found as another user (%i): that uid from one read, never a second look', async (other) => {
    expect(await lookup([[row(other)], [row(1001)]])).toEqual({ uid: other, reads: 1, logs: [] })
  })

  it('the same row listed twice is one', async () => {
    expect(await lookup([[row(1001), row(1001)]])).toEqual({ uid: 1001, reads: 1, logs: [] })
  })

  it('rows that disagree on the uid: null from that one read', async () => {
    expect(await lookup([[row(1001), row(1002)], [row(1001)]])).toEqual({ uid: null, reads: 1, logs: [{ type: 'proxy_peer_unknown', matches: 2, tries: 1, connected: true }] })
  })

  it('a client end that is listed but not established (FIN_WAIT2): null from that one read', async () => {
    expect(await lookup([[row(1001, 5)], [row(1001)]])).toEqual({ uid: null, reads: 1, logs: [{ type: 'proxy_peer_unknown', matches: 0, tries: 1, connected: true }] })
  })

  it("the connection goes during the retries: null, though its port is by then another user's", async () => {
    expect(await lookup([[], [row(1002)]], (reads) => reads < 2)).toEqual({ uid: null, reads: 2, logs: [{ type: 'proxy_peer_unknown', matches: 1, tries: 2, connected: false }] })
  })

  it('a failed read throws at once (the proxy refuses on it)', async () => {
    let reads = 0
    const socket = { localAddress: '127.0.0.1', localPort: 8081, remoteAddress: '127.0.0.1', remotePort: 53924, _handle: { getpeername: () => 0 } }
    await expect(readPeerUid(socket, () => {}, async () => (reads++, Promise.reject(new Error('no table'))))).rejects.toThrow('no table')
    expect(reads).toBe(1)
  })

  it('a real connection the caller has reset is gone, even while Node still holds its socket as open', async () => {
    // Paused, as a request's socket is while its body waits: Node isn't reading, so it doesn't see the reset.
    const server = net.createServer({ pauseOnConnect: true })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const caller = net.connect((server.address() as net.AddressInfo).port, '127.0.0.1')
    const [accepted] = (await once(server, 'connection')) as [net.Socket]
    try {
      const table = async (): Promise<TcpEntry[]> => [
        { local: { address: '127.0.0.1', port: accepted.remotePort! }, remote: { address: '127.0.0.1', port: accepted.localPort! }, state: 1, uid: 1001 },
      ]
      expect(await readPeerUid(accepted, () => {}, table)).toBe(1001)
      const gone = once(caller, 'close')
      caller.resetAndDestroy()
      await gone
      expect(accepted.destroyed).toBe(false)
      expect(await readPeerUid(accepted, () => {}, table)).toBeNull()
    } finally {
      accepted.destroy()
      server.close()
    }
  })
})

describe('decideApiPeer (who may call the root API on 8080)', () => {
  // The root API's side of a connection: local = the API, remote = the caller.
  const api = { address: '10.0.0.5', port: 8080 }
  const clientEnd = (address: string, port: number, uid: number, state = 1): TcpEntry => ({ local: { address, port }, remote: api, state, uid })
  const listening: TcpEntry = { local: { address: '0.0.0.0', port: 8080 }, remote: { address: '0.0.0.0', port: 0 }, state: 10, uid: 0 }
  const apiSide = (address: string, port: number): TcpEntry => ({ local: api, remote: { address, port }, state: 1, uid: 0 })
  const conn = (address: string, port: number) => ({ localAddress: api.address, localPort: api.port, remoteAddress: address, remotePort: port })

  it('a session user on this machine is refused; root on this machine is allowed', () => {
    expect(decideApiPeer([listening, apiSide('10.0.0.5', 40000), clientEnd('10.0.0.5', 40000, 1001)], conn('10.0.0.5', 40000))).toBe('refuse')
    expect(decideApiPeer([listening, apiSide('10.0.0.5', 40000), clientEnd('10.0.0.5', 40000, 0)], conn('10.0.0.5', 40000))).toBe('allow')
  })

  it('a peer with no socket here is the Worker and is allowed, unless it is loopback', () => {
    expect(decideApiPeer([listening, apiSide('172.16.0.1', 5000)], conn('172.16.0.1', 5000))).toBe('allow')
    expect(decideApiPeer([listening], { ...conn('127.0.0.1', 5000), localAddress: '127.0.0.1' })).toBe('refuse')
    expect(decideApiPeer([listening], { ...conn('::1', 5000), localAddress: '::1' })).toBe('refuse')
  })

  it('a root-owned client end that is not established (a time-wait stub shows uid 0) is refused', () => {
    expect(decideApiPeer([clientEnd('10.0.0.5', 40000, 0, 6)], conn('10.0.0.5', 40000))).toBe('refuse')
  })

  it("a peer with no socket here that is one of this host's own addresses, or the connection's local address, is refused", () => {
    // The API listens on 10.0.0.5; a local process connecting from another of the host's addresses, gone from the tables.
    expect(decideApiPeer([listening], conn('10.0.0.5', 5000))).toBe('refuse')
    expect(decideApiPeer([listening], conn('192.168.1.7', 5000), ['192.168.1.7', 'fe80::1'])).toBe('refuse')
    expect(decideApiPeer([listening], conn('::ffff:192.168.1.7', 5000), ['192.168.1.7'])).toBe('refuse')
    expect(decideApiPeer([listening], conn('fe80::1', 5000), ['192.168.1.7', 'fe80::1'])).toBe('refuse')
    expect(decideApiPeer([listening], conn('172.16.0.1', 5000), ['192.168.1.7', 'fe80::1'])).toBe('allow')
  })

  it('hostAddresses lists this host, loopback included, in a form decideApiPeer reads', () => {
    const own = hostAddresses()
    expect(own).toContain('127.0.0.1')
    for (const a of own) expect(normaliseAddress(a), a).not.toBeNull()
  })

  it('an address it cannot read is refused', () => {
    expect(decideApiPeer([], conn('not-an-address', 1))).toBe('refuse')
  })

  const own = ['10.0.0.5', '192.168.1.7']
  it.prop([fc.array(fc.record({ uid: fc.integer({ min: 0, max: 3 }), state: fc.constantFrom(1, 1, 6, 8) }), { maxLength: 3 }), fc.constantFrom('10.0.0.5', '::ffff:10.0.0.5', '127.0.0.1', '172.16.0.9', '192.168.1.7'), port])(
    'allows exactly: no client end here and not this host, or every client end root-owned and established',
    (ends, address, p) => {
      const normal = normaliseAddress(address)!
      const entries = [listening, apiSide(normal, p), ...ends.map((e) => clientEnd(normal, p, e.uid, e.state))]
      const local = normal.startsWith('127.') || own.includes(normal)
      const expected = ends.length === 0 ? (local ? 'refuse' : 'allow') : ends.every((e) => e.uid === 0 && e.state === 1) ? 'allow' : 'refuse'
      expect(decideApiPeer(entries, { ...conn(address, p), localAddress: api.address }, own)).toBe(expected)
    },
  )
})

describe('coalescedReader (one table read for a burst of connections)', () => {
  const api = { address: '127.0.0.1', port: 8081 }
  const tick = () => new Promise((r) => setImmediate(r))
  it.prop([fc.integer({ min: 1, max: 30 })])('callers in the same turn share one read', async (n) => {
    let reads = 0
    const read = coalescedReader(async () => [{ local: api, remote: api, state: reads++, uid: 0 }])
    const results = await Promise.all(Array.from({ length: n }, () => read()))
    expect(reads).toBe(1)
    for (const r of results) expect(r).toBe(results[0])
  })

  it('a caller that comes once a read has started gets a new read, never the one already under way', async () => {
    let reads = 0
    const started: (() => void)[] = []
    const read = coalescedReader(() => new Promise<TcpEntry[]>((resolve) => started.push(() => resolve([{ local: api, remote: api, state: reads, uid: 0 }]))).finally(() => reads++))
    const first = read()
    await tick()
    expect(started).toHaveLength(1)
    // The first read is under way: a caller now must not share its snapshot.
    const second = read()
    await tick()
    expect(started).toHaveLength(2)
    started[0]!()
    started[1]!()
    expect(await first).not.toBe(await second)
  })
})

describe('reading the tables', () => {
  const dir = () => mkdtempSync(join(tmpdir(), 'proc-net-'))
  const tcpLine = line(0, v4hex([127, 0, 0, 1]), 8080, v4hex([127, 0, 0, 1]), 40000, 1, 1001)

  it('with IPv6 off (no tcp6 table), the IPv4 table alone is read', async () => {
    const d = dir()
    try {
      writeFileSync(join(d, 'tcp'), `${HEADER}\n${tcpLine}\n`)
      expect(await readTcpTableFiles(join(d, 'tcp'), join(d, 'tcp6'))).toEqual(parseProcNetTcp(`${HEADER}\n${tcpLine}\n`))
    } finally {
      rmSync(d, { recursive: true })
    }
  })

  it('a missing IPv4 table, or a tcp6 that fails any other way, still throws (fail closed)', async () => {
    const d = dir()
    try {
      writeFileSync(join(d, 'tcp6'), `${HEADER}\n`)
      await expect(readTcpTableFiles(join(d, 'tcp'), join(d, 'tcp6'))).rejects.toThrow(/ENOENT/)
      writeFileSync(join(d, 'tcp'), `${HEADER}\n${tcpLine}\n`)
      // A directory where the table should be: EISDIR, not ENOENT.
      rmSync(join(d, 'tcp6'))
      mkdirSync(join(d, 'tcp6'))
      await expect(readTcpTableFiles(join(d, 'tcp'), join(d, 'tcp6'))).rejects.toThrow(/EISDIR/)
    } finally {
      rmSync(d, { recursive: true })
    }
  })
})
