// The proxy and its caller lookup together, on real connections with a made-up socket table. Ways they could fail,
// written first:
// - a session's own request is refused because the first table read missed its connection;
// - a caller that is never found, or found as a user with no live run, is let through;
// - a connection that closes during its lookup keeps one of its user's slots.
import http from 'node:http'
import { once } from 'node:events'
import net, { type AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { readPeerUid, type TcpEntry } from '../../src/proxy/proc-net.ts'
import { RUN_TOKEN_HEADER, createProxy, type ProxyDeps } from '../../src/proxy/server.ts'
import { waitFor } from '../run/support/root-client.ts'

const TOKEN = 'tok_live_run_1001_aaaaaaaa'
let forwarded: unknown[] = []
let logs: Record<string, unknown>[] = []
let upstream: http.Server

const listen = async (server: http.Server) => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
const close = async (server: http.Server) => {
  server.closeAllConnections()
  await new Promise((r) => server.close(r))
}

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    forwarded.push(req.headers[RUN_TOKEN_HEADER])
    req.resume()
    res.end('ok')
  })
  await listen(upstream)
})
afterAll(() => close(upstream))
beforeEach(() => {
  forwarded = []
  logs = []
})

const makeProxy = (deps: Pick<ProxyDeps, 'lookupUid'> & Partial<ProxyDeps>) =>
  createProxy({
    upstream: new URL(`http://127.0.0.1:${(upstream.address() as AddressInfo).port}`),
    tokenForUid: (uid) => (uid === 1001 ? TOKEN : null),
    log: (e) => logs.push(e),
    ...deps,
  })
const ask = (url: string) => fetch(`${url}/model/v1/messages`, { method: 'POST', body: '{}', headers: { connection: 'close' } })

describe('the caller lookup', () => {
  /** One request through a proxy whose nth table read lists the caller under `uids[n]` (null: not listed). */
  const askWithReads = async (uids: (number | null)[]) => {
    let reads = 0
    const proxy = makeProxy({
      lookupUid: (s) =>
        readPeerUid(s, (e) => logs.push(e), async (): Promise<TcpEntry[]> => {
          const uid = uids[Math.min(reads++, uids.length - 1)]!
          return uid === null ? [] : [{ local: { address: '127.0.0.1', port: s.remotePort! }, remote: { address: '127.0.0.1', port: s.localPort! }, state: 1, uid }]
        }),
    })
    try {
      const res = await ask(await listen(proxy))
      return { status: res.status, reads }
    } finally {
      await close(proxy)
    }
  }

  it('the first read misses the caller: served from the second, with its own run token and no refusal logged', async () => {
    expect(await askWithReads([null, 1001])).toEqual({ status: 200, reads: 2 })
    expect(forwarded).toEqual([TOKEN])
    expect(logs).toEqual([])
  })

  it('never found: refused, nothing forwarded', async () => {
    expect(await askWithReads([null])).toEqual({ status: 403, reads: 4 })
    expect(forwarded).toEqual([])
    expect(logs.map((l) => l.type)).toEqual(['proxy_peer_unknown', 'proxy_refused'])
  })

  it('found as a user with no live run: refused from that one read', async () => {
    expect(await askWithReads([1002, 1001])).toEqual({ status: 403, reads: 1 })
    expect(forwarded).toEqual([])
  })

  it("a connection that closes during its lookup takes none of its user's slots", async () => {
    let answer: (uid: number | null) => void = () => {}
    let first = true
    const proxy = makeProxy({
      maxConnectionsPerUid: 1,
      lookupUid: () => {
        if (!first) return Promise.resolve(1001)
        first = false
        return new Promise((r) => (answer = r))
      },
    })
    const url = await listen(proxy)
    try {
      const accepted = once(proxy, 'connection')
      const caller = net.connect(Number(new URL(url).port), '127.0.0.1')
      const [socket] = (await accepted) as [net.Socket]
      let closed = false
      socket.once('close', () => (closed = true))
      caller.destroy()
      await waitFor(() => closed, 'the proxy saw the close')
      answer(1001)
      expect((await ask(url)).status).toBe(200)
    } finally {
      await close(proxy)
    }
  })
})
