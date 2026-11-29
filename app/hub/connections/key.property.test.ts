// The property of Path B (Stage 1 M4-B, N35 and N42): a key never reaches anything but `mcp`. Over random bindings (any
// mix of metadata, issuer, login, token, registration and revocation addresses on the same host or another, the place
// the key goes at) and random keys (the wrong ones the server refuses, and the right one), through a whole key flow
// (the check's two lists, the snapshot, a confirm, a read, a replacement, a server that answers `mcp` with a redirect to
// a listed address), every request that left and carries a key does so in the key's own header, to the one exact `mcp`
// address, as a POST; no key is in a url or a body; and no request at all goes to any other listed address.
// Plants (the PR body): a key attached to every listed address; a redirect followed with its headers; the key in a url.
import { fc, test } from '@fast-check/vitest'
import { expect, vi } from 'vitest'
import { HELPDESK_KEY } from '../../test/upstreams/mcp/helpdesk'
import { createMcpFixtures } from '../../test/upstreams/mcp/index'
import { MODERN_BEARER_KEY } from '../../test/upstreams/mcp/modern'
import { HOSTS } from '../../test/upstreams/mcp/wire'
import type { ConnectionDestinations } from '../index/contract'
import { MODERN } from '../testing/fixtures/kit'
import * as G from './gateway'
import { connectionHooks, objectOps } from './hooks'
import { binding, ConnWorld, inhouse, server } from './testing/kit'

const HELPDESK = `https://${HOSTS.helpdesk}`
const TARGETS = [
  { mcp: `${HELPDESK}/mcp`, host: HELPDESK, key: HELPDESK_KEY, place: { header: 'X-Api-Key', prefix: '' } },
  { mcp: `${MODERN}/key-bearer/mcp`, host: MODERN, key: MODERN_BEARER_KEY, place: { header: 'Authorization', prefix: 'Bearer ' } },
] as const

const segment = fc.stringMatching(/^[a-z][a-z0-9]{0,11}$/)
const keyArb = fc.array(fc.constantFrom(...Array.from({ length: 0x7e - 0x21 + 1 }, (_, i) => String.fromCharCode(0x21 + i))), { minLength: 4, maxLength: 60 }).map(c => `CANARY-${c.join('')}`)
const otherHost = fc.constantFrom(HELPDESK, MODERN, `https://${HOSTS.login}`, 'https://elsewhere.example.com')

/** The other purposes' addresses: each optional, never equal to `mcp` (prepare refuses a shared one) or to each other's key class. */
const othersArb = fc.record({
  metadata: fc.array(fc.tuple(otherHost, segment), { maxLength: 2 }),
  issuer: fc.option(fc.tuple(otherHost, segment), { nil: null }),
  authorize: fc.option(fc.tuple(otherHost, segment), { nil: null }),
  token: fc.option(fc.tuple(otherHost, segment), { nil: null }),
  registration: fc.option(fc.tuple(otherHost, segment), { nil: null }),
  revoke: fc.option(fc.tuple(otherHost, segment), { nil: null }),
})

const addr = (t: readonly [string, string] | null, tag: string): string | null => (t === null ? null : `${t[0]}/${tag}/${t[1]}`)

test.prop({ target: fc.constantFrom(0, 1), others: othersArb, wrong: fc.array(keyArb, { minLength: 1, maxLength: 3 }), redirect: fc.boolean() }, { numRuns: 40 })(
  'every request that carries a key goes to `mcp` in the key\'s own header, and nothing else is asked',
  async ({ target, others, wrong, redirect }) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const t = TARGETS[target]!
    const fx = createMcpFixtures()
    const seen: { url: string; method: string; redirect: string; headers: Record<string, string>; body: string }[] = []
    let through: (req: Request) => Promise<Response> = req => fx.fetch(req)
    const w = new ConnWorld(async req => {
      seen.push({ url: req.url, method: req.method, redirect: req.redirect, headers: Object.fromEntries(req.headers), body: req.body === null ? '' : await req.clone().text() })
      return through(req)
    })
    w.ops = objectOps
    w.hooks = { ...connectionHooks }

    const d: ConnectionDestinations = {
      mcp: t.mcp,
      metadata: others.metadata.map(m => addr(m, 'meta')!),
      issuer: addr(others.issuer, 'issuer'), authorize: addr(others.authorize, 'authorize'), token: addr(others.token, 'token'),
      registration: addr(others.registration, 'register'), revoke: addr(others.revoke, 'revoke'),
    }
    const input = { ...binding(t.mcp, { path: 'key' }), destinations: d, key: { ...t.place } }
    const prepared = await G.prepareConnection(w.deps(), server, { actor: inhouse, slug: 'propkey', adminMaySignIn: false, binding: input })
    // A binding prepare refuses (an address two purposes share) has nothing to prove here.
    fc.pre(prepared.ok)
    const id = 'mcp:propkey'
    const set = (key: string) => G.setConnectionCredential(w.deps(), server, { actor: inhouse, accountId: id, credential: { kind: 'key', key } })

    const keys = [...wrong]
    for (const key of wrong) expect((await set(key)).ok).toBe(false)
    expect((await set(t.key)).ok).toBe(true)
    keys.push(t.key)
    await G.listConnectionTools(w.deps(), server, { actor: inhouse, accountId: id })
    const record = w.raw(id) as { generation: number; policyRev: number; tools: { name: string; defHash: string }[] }
    const first = record.tools.find(x => x.name === 'tickets_search' || x.name === 'notes_search')
    if (first) {
      await G.confirmConnectionTools(w.deps(), server, { actor: inhouse, accountId: id, generation: record.generation, ifRev: record.policyRev, tools: [{ name: first.name, defHash: first.defHash, mode: 'read' }] })
      await w.core(id).connectionCall(id, { kind: 'read', tool: first.name, args: { query: 'order' } })
    }
    expect((await set(t.key)).ok).toBe(true)
    if (redirect) {
      const listed = [...d.metadata, d.issuer, d.authorize, d.token, d.registration, d.revoke].filter((a): a is string => a !== null)
      through = async req => (req.url === t.mcp && listed.length > 0 ? new Response(null, { status: 307, headers: { Location: listed[0]! } }) : new Response('no', { status: 500 }))
      await w.core(id).connectionCall(id, { kind: 'list' })
      await set(wrong[0]!)
    }

    // Control: the key did reach the endpoint (the property isn't vacuous).
    expect(seen.some(s => s.url === t.mcp && s.headers[t.place.header.toLowerCase()] === `${t.place.prefix}${t.key}`)).toBe(true)
    for (const s of seen) {
      // Never followed on: every request leaves with `redirect: 'manual'`.
      expect(s.redirect).toBe('manual')
      for (const key of keys) {
        const carriers = Object.entries(s.headers).filter(([, v]) => v.includes(key)).map(([h]) => h)
        if (carriers.length > 0) {
          expect(s.url, `a request carrying a key went to ${s.url}`).toBe(t.mcp)
          expect(s.method).toBe('POST')
          expect(carriers).toEqual([t.place.header.toLowerCase()])
        }
        expect(s.url.includes(key), `key in url ${s.url}`).toBe(false)
        expect(s.body.includes(key), 'key in a body').toBe(false)
      }
      // No request went to any other listed address: a key flow asks `mcp` only.
      expect(s.url, 'a request to a non-mcp address').toBe(t.mcp)
    }
  },
)
