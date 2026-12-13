// What the connect dialog needs for a login server that takes only the team's own app (GitHub's is one), and the API key
// a person may use instead, over the fixtures in plain Node. Ways it can fail, written first:
//  1. detect's needs-app answer doesn't carry the return address the sign-in sends, or carries one that isn't the hub's;
//  2. it doesn't name the scopes the sign-in will ask, or passes on a server's string that isn't a scope token, or too many;
//  3. those fields leak onto any other answer;
//  4. a key can't be used at an address detect found a sign-in for, or the key is sent anywhere but the endpoint.
import { describe, expect, it } from 'vitest'
import { DETECT_ADDRESSES } from '../../test/upstreams/mcp/detect'
import { createMcpFixtures } from '../../test/upstreams/mcp/index'
import { MODERN_BEARER_KEY } from '../../test/upstreams/mcp/modern'
import type { ConnectionDestinations, DetectResult, HubResult } from '../index/contract'
import { DetectResultSchema } from '../index/schemas'
import { MODERN } from '../testing/fixtures/kit'
import { connectionHooks, objectOps } from './hooks'
import * as G from './gateway'
import type { ConnectionRecord } from './record'
import { ConnWorld, firstAdmin, RETURN, server } from './testing/kit'

type Seen = { url: string; headers: Record<string, string> }

function rig(rewrite?: (req: Request, body: () => Promise<Response>) => Promise<Response>) {
  const fx = createMcpFixtures()
  const seen: Seen[] = []
  const w = new ConnWorld(async req => {
    seen.push({ url: req.url, headers: Object.fromEntries(req.headers) })
    return rewrite ? rewrite(req, () => fx.fetch(req)) : fx.fetch(req)
  })
  w.ops = objectOps
  w.hooks = { ...connectionHooks }
  return { w, seen }
}

const detect = (w: ConnWorld, url: string) => G.detectConnection(w.deps(), server, { actor: firstAdmin, url })
const value = (r: HubResult<DetectResult>): DetectResult => {
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { ok: true; value: DetectResult }).value
}

describe("detect's answer for a login server that needs the team's own app", () => {
  it('carries the hub\'s return address and the scopes the sign-in will ask; a sign-in it can register for carries neither', async () => {
    const { w } = rig()
    const app = value(await detect(w, DETECT_ADDRESSES.signin_needs_app))
    expect(app).toMatchObject({ outcome: 'signin_needs_app', redirectUri: RETURN })
    expect(app.scopes?.length).toBeGreaterThan(0)
    expect(DetectResultSchema.safeParse(app).success).toBe(true)
    const signin = value(await detect(w, DETECT_ADDRESSES.signin))
    expect(signin.outcome).toBe('signin')
    expect(signin).not.toHaveProperty('redirectUri')
    expect(signin).not.toHaveProperty('scopes')
    const key = value(await detect(w, DETECT_ADDRESSES.key))
    expect(key).not.toHaveProperty('redirectUri')
  })

  it('names no return address when the hub has none, or one that isn\'t the product\'s callback', async () => {
    for (const config of [null, 'https://brand.example.com/somewhere-else', 'not an address']) {
      const { w } = rig()
      w.connectReturn = config
      const app = value(await detect(w, DETECT_ADDRESSES.signin_needs_app))
      expect(app.outcome).toBe('signin_needs_app')
      expect(app, String(config)).not.toHaveProperty('redirectUri')
    }
  })

  it("keeps only the server's scope tokens, at most 40: one with a space or a quote, or a long one, is dropped", async () => {
    const hostile = ['repo', 'read:org', 'a b', 'say"hi', '<img src=x>', 'x'.repeat(201), '', '<b>bold</b>', ...Array.from({ length: 60 }, (_, i) => `s${i}`)]
    const { w } = rig(async (req, real) => {
      const res = await real()
      // The resource metadata names the scopes when the challenge names none: the hostile list goes there, and the challenge loses its own.
      if (new URL(req.url).pathname.startsWith('/.well-known/oauth-protected-resource/')) {
        const body = await res.json() as Record<string, unknown>
        return Response.json({ ...body, scopes_supported: hostile })
      }
      if (res.status === 401) {
        const h = new Headers(res.headers)
        h.set('WWW-Authenticate', (h.get('WWW-Authenticate') ?? '').replace(/,\s*scope="[^"]*"/, ''))
        return new Response(res.body, { status: 401, headers: h })
      }
      return res
    })
    const app = value(await detect(w, DETECT_ADDRESSES.signin_needs_app))
    expect(app.scopes).toHaveLength(40)
    // Markup with no space is a token the server may send: it's kept, and the screen shows it only as text.
    expect(app.scopes?.slice(0, 4)).toEqual(['repo', 'read:org', '<b>bold</b>', 's0'])
    for (const s of app.scopes ?? []) expect(s).toMatch(/^[\x21\x23-\x5b\x5d-\x7e]{1,200}$/)
    expect(DetectResultSchema.safeParse(app).success).toBe(true)
    // The schema refuses what the hub never sends.
    expect(DetectResultSchema.safeParse({ ...app, scopes: ['a b'] }).success).toBe(false)
    expect(DetectResultSchema.safeParse({ ...app, scopes: Array.from({ length: 41 }, (_, i) => `s${i}`) }).success).toBe(false)
  })
})

describe('an API key at an address detect found a sign-in for', () => {
  it('is prepared on the key path with the sign-in\'s addresses, checked with the server, and sent only to the endpoint', async () => {
    const { w, seen } = rig()
    // The sign-in's addresses as detect answers them, at an endpoint that also takes `Authorization: Bearer <key>` (as GitHub's does).
    const found = value(await detect(w, DETECT_ADDRESSES.signin_needs_app)).destinations
    const mcp = `${MODERN}/key-bearer/mcp`
    const d: ConnectionDestinations = { ...found, mcp }
    const prepared = await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'forge', binding: { transport: 'https', path: 'key', destinations: d, key: { header: 'Authorization', prefix: 'Bearer ' }, settings: {} } })
    expect(prepared, JSON.stringify(prepared)).toMatchObject({ ok: true, value: { state: 'waiting_key' } })
    seen.length = 0
    const saved = await G.setConnectionCredential(w.deps(), server, { actor: firstAdmin, accountId: 'mcp:forge', credential: { kind: 'key', key: MODERN_BEARER_KEY } })
    expect(saved).toEqual({ ok: true, value: { state: 'needs_review' } })
    expect(seen.length).toBeGreaterThan(0)
    for (const s of seen.filter(x => JSON.stringify(x.headers).includes(MODERN_BEARER_KEY))) expect(s.url).toBe(mcp)
    expect(JSON.stringify(w.raw('mcp:forge') as ConnectionRecord)).not.toContain(MODERN_BEARER_KEY)
    // A wrong key is refused, as on any key path.
    const wrong = await G.setConnectionCredential(w.deps(), server, { actor: firstAdmin, accountId: 'mcp:forge', credential: { kind: 'key', key: 'not-the-key-9f2' } })
    expect(wrong).toMatchObject({ ok: false, error: { code: 'connect_refused' } })
  })

  it('refuses path key on manifest-pinned servers (Slack, Xero) on both fresh prepare and rebind', async () => {
    const { w } = rig()
    const keyBind = (mcp: string) => ({
      transport: 'https' as const,
      path: 'key' as const,
      destinations: { mcp, metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null },
      key: { header: 'Authorization', prefix: 'Bearer ' },
      settings: {},
    })
    for (const [slug, mcp] of [['slackkey', 'https://mcp.slack.com/mcp'], ['xerokey', 'https://mcp.xero.com/mcp']] as const) {
      const fresh = await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug, binding: keyBind(mcp) })
      expect(fresh, slug).toMatchObject({ ok: false, error: { code: 'invalid_args', message: expect.stringContaining('key_not_allowed') } })
    }
    const slackSignin = {
      transport: 'https' as const,
      path: 'signin' as const,
      destinations: { mcp: 'https://mcp.slack.com/mcp', metadata: ['https://mcp.slack.com/.well-known/oauth-protected-resource'], issuer: 'https://slack.com', authorize: 'https://slack.com/oauth/v2_user/authorize', token: 'https://slack.com/api/oauth.v2.access', registration: null, revoke: 'https://slack.com/api/auth.revoke' },
      settings: {},
    }
    const prepared = await G.prepareConnection(w.deps(), server, { actor: firstAdmin, slug: 'slackconn', binding: slackSignin })
    expect(prepared).toMatchObject({ ok: true })
    const gen = prepared.ok ? prepared.value.generation : 0
    // Even if a direct object call bypasses gateway, core-connections #rebind refuses key on Slack.
    const direct = await w.object('mcp:slackconn').prepareConnection({ accountId: 'mcp:slackconn', slug: 'slackconn', binding: keyBind('https://mcp.slack.com/mcp'), memberId: firstAdmin.memberId, rebind: { generation: gen } })
    expect(direct).toMatchObject({ ok: false, error: { code: 'invalid_args', message: expect.stringContaining('rebind') } })
  })

  it('detect threads deployment-enabled policies into manifest scopes', async () => {
    const { w } = rig()
    const customManifest = [{
      endpoint: DETECT_ADDRESSES.signin_needs_app,
      settings: {},
      tools: {},
      scopes: ['channels:read'],
      policies: { privateSearch: { scopes: ['groups:history'], shows: [] } },
    }]
    const off = value(await G.detectConnection(w.deps(), server, { actor: firstAdmin, url: DETECT_ADDRESSES.signin_needs_app }))
    expect(off.outcome).toBe('signin_needs_app')
    w.policies = ['privateSearch']
    const { detectConnection } = await import('./detect')
    const on = value(await detectConnection({ deps: w.deps() }, { url: DETECT_ADDRESSES.signin_needs_app }, { manifests: customManifest }))
    expect(on.scopes).toEqual(['channels:read', 'groups:history'])
  })
})
