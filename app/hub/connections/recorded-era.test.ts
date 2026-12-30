// A cold object's call and the era its record holds (call.ts `recordedEra`, sdk.ts). Requests are read from the fixture's
// own log. Ways it can fail (each turns a test here red): a cold call probing for an era the record knows; a stale era
// failing a call, sending a write twice or staying in the record; a sign-in or key judged by a stale era's 401; a list
// taking the record's word, so a wrong or old era would never be corrected.
import { beforeEach, describe, expect, it } from 'vitest'
import { createMcpFixtures, type McpFixtures } from '../../test/upstreams/mcp/index'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { Upstream } from '../oauth/http'
import { objectOps } from './hooks'
import type { ConnectionRecord } from './record'
import { ConnWorld, connectTools, OPEN } from './testing/kit'

const URL_2025 = `https://${HOSTS.legacy}/mcp`
const ID = 'mcp:helpdesk'

let fx: McpFixtures
let w: ConnWorld
let through: (req: Request, next: Upstream) => Promise<Response>
/** The JSON-RPC method of every request the hub sent since the last `cold`, in order. */
let sent: (string | undefined)[]

beforeEach(() => {
  fx = createMcpFixtures()
  through = (req, next) => next(req)
  sent = []
  w = new ConnWorld(async req => {
    if (req.method === 'POST') sent.push((JSON.parse(await req.clone().text()) as { method?: string }).method)
    return through(req, fx.fetch)
  })
  w.ops = objectOps
})

const record = (): ConnectionRecord => w.raw(ID) as ConnectionRecord
const live = (url: string) => connectTools(w, { slug: 'helpdesk', url, modes: { notes_read: 'read', notes_write: 'ask' } })
/** The object evicted and back, its record holding `era`. */
const cold = (era: ConnectionRecord['binding']['era']) => {
  const r = record()
  w.store(ID).put('record', { ...r, binding: { ...r.binding, era } })
  w.evict(ID)
  sent = []
}
const read = () => w.core(ID).connectionCall(ID, { kind: 'read', tool: 'notes_read', args: { id: 'n1' } })
const write = () => {
  const r = record()
  const defHash = r.tools.find(t => t.name === 'notes_write')!.defHash
  return w.core(ID).connectionCall(ID, { kind: 'write', tool: 'notes_write', args: { folder: 'ops', text: 'x' }, expect: { generation: r.generation, defHash, policyRev: r.policyRev, authority: 'approval' } })
}
const HANDSHAKE = ['initialize', 'notifications/initialized']

describe("a cold object's call on the era its record holds", () => {
  it('sends one request fewer than one that must probe, for a read and a write', async () => {
    await live(URL_2025)
    expect(record().binding.era).toBe('legacy')
    for (const call of [read, write]) {
      cold('legacy')
      expect(await call()).toMatchObject({ ok: true })
      expect(sent).toEqual([...HANDSHAKE, 'tools/call'])
      cold(null)
      expect(await call()).toMatchObject({ ok: true })
      expect(sent).toEqual(['server/discover', ...HANDSHAKE, 'tools/call'])
    }
  })

  it('a list still finds the era itself, and stores it', async () => {
    await live(OPEN)
    cold('legacy')
    expect(await w.core(ID).connectionCall(ID, { kind: 'list' })).toMatchObject({ ok: true })
    expect(sent[0]).toBe('server/discover')
    expect(sent).not.toContain('initialize')
    expect(record().binding.era).toBe('modern')
  })
})

describe('a stale recorded era', () => {
  it('never breaks a call: the server is probed once, the call sent once, and the record corrected', async () => {
    await live(OPEN)
    for (const call of [read, write]) {
      const { policyRev } = record()
      cold('legacy')
      expect(await call()).toMatchObject({ ok: true, value: { era: 'modern' } })
      expect(sent).toEqual(['initialize', 'server/discover', 'tools/call'])
      expect(record().binding.era).toBe('modern')
      expect(record().policyRev).toBe(policyRev)
    }
  })

  it.each([401, 403, 404, 500])('a server that refuses the old handshake with a %i is probed too, not judged by it', async status => {
    await live(OPEN)
    through = async (req, next) => ((await req.clone().text()).includes('"initialize"') ? new Response('', { status }) : next(req))
    cold('legacy')
    expect(await write()).toMatchObject({ ok: true })
    expect(sent).toEqual(['initialize', 'server/discover', 'tools/call'])
  })

  it.each([
    ['an error with no id', () => Response.json({ jsonrpc: '2.0', id: null, error: { code: -32601, message: 'x' } })],
    ['a stream that is not text', () => new Response(new Uint8Array([0xff, 0xfe]), { headers: { 'Content-Type': 'text/event-stream' } })],
  ])('a server that answers the old handshake 200 with %s is probed, and the call still goes out', async (_name, refusal) => {
    await live(OPEN)
    through = async (req, next) => ((await req.clone().text()).includes('"initialize"') ? refusal() : next(req))
    for (const call of [read, write]) {
      cold('legacy')
      expect(await call()).toMatchObject({ ok: true, value: { era: 'modern' } })
      expect(sent).toEqual(['initialize', 'server/discover', 'tools/call'])
    }
  })

  it('a 429 to the handshake is a rate limit: nothing more is sent', async () => {
    await live(URL_2025)
    through = async () => new Response('', { status: 429 })
    cold('legacy')
    expect(await read()).toMatchObject({ ok: false, error: { code: 'rate_limited' }, sent: 'no' })
    expect(sent).toEqual(['initialize'])
  })

  it('a handshake that hangs: the read starts again with a probe', async () => {
    await live(OPEN)
    through = async (req, next) =>
      (await req.clone().text()).includes('"initialize"') ? new Promise<Response>((_, reject) => req.signal.addEventListener('abort', () => reject(req.signal.reason), { once: true })) : next(req)
    cold('legacy')
    expect(await read()).toMatchObject({ ok: true })
    expect(sent).toEqual(['initialize', 'server/discover', 'tools/call'])
  })

  it('a server that takes the old handshake but refuses the call: the next call probes', async () => {
    await live(URL_2025)
    through = async (req, next) => ((await req.clone().text()).includes('"tools/call"') ? new Response('', { status: 400 }) : next(req))
    cold('legacy')
    expect(await read()).toMatchObject({ ok: false })
    expect(record().binding.era).toBeNull()
    through = (req, next) => next(req)
    sent = []
    expect(await read()).toMatchObject({ ok: true })
    expect(sent[0]).toBe('server/discover')
  })
})
