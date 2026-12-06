// M3 paid run 3 (W15, W29): the fake Slack MCP server's tokens survive a restart of the isolate that serves it. On a
// deployed test build that's the singleton `__test-fakes__` SignIn DO; a restart builds a fresh fake, so each "restart"
// below is a new FakeMcpServer bound to the same storage (the DO path itself: eval-slack.eval.workers.test.ts). Ways it
// can fail, written first:
//  1. a token the connect got before the restart gets a 401 after it (the account ends credentials_rejected, the
//     planted message never reaches the model: the bug);
//  2. a revoked token, or a spent refresh token, works again after a restart (or an unused refresh token stops working);
//  3. a token issued after the restart repeats an id issued before it (an old token comes back to life);
//  4. a kept copy that isn't this code's whole snapshot is half restored or throws;
//  5. over any mix of connects, refreshes, revokes, reads and restarts, the restored fake answers otherwise than one
//     that never restarted.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { FakeMcpServer, MCP_CORE_VERSION, mintTestCode, SLACK_TEST } from '../../test/upstreams/mcp/server'
import { bindMcpStore, mcpStoreKey } from './mcp-store'

class MemKv implements Pick<SyncKvStorage, 'get' | 'put'> {
  readonly m = new Map<string, unknown>()
  get<T>(key: string): T | undefined {
    return this.m.has(key) ? (structuredClone(this.m.get(key)) as T) : undefined
  }
  put<T>(key: string, value: T): void {
    this.m.set(key, structuredClone(value))
  }
}

const VERIFIER = 'test-verifier-0123456789-0123456789-0123456789'
const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const challenge = async () => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(VERIFIER))))
const SCOPES = ['search:read.public', 'channels:read', 'channels:history', 'users:read', 'chat:write']
const WORKSPACE = { channels: [{ id: 'C0EVAL0002', name: 'support', private: false }], messages: [{ channel: 'C0EVAL0002', ts: '1764000000.000100', user: 'U0TEST0002', text: 'the planted message' }] }

/** The connect's token request, as the hub sends it after the callback: answers the access (and refresh) token. */
async function connect(fake: FakeMcpServer): Promise<{ access: string; refresh?: string }> {
  const authorize = new URL('https://slack.com/oauth/v2_user/authorize')
  authorize.search = new URLSearchParams({ client_id: SLACK_TEST.clientId, redirect_uri: SLACK_TEST.redirectUri, code_challenge: await challenge(), scope: SCOPES.join(','), state: 's' }).toString()
  const { code } = await mintTestCode(authorize.toString())
  const res = await fake.fetch(new Request('https://slack.com/api/oauth.v2.user.access', {
    method: 'POST',
    body: new URLSearchParams({ client_id: SLACK_TEST.clientId, client_secret: SLACK_TEST.clientSecret, code, redirect_uri: SLACK_TEST.redirectUri, code_verifier: VERIFIER, grant_type: 'authorization_code' }),
  }))
  const body = (await res.json()) as { ok: boolean; access_token?: string; refresh_token?: string }
  if (!body.ok || !body.access_token) throw new Error(`connect: ${JSON.stringify(body)}`)
  return { access: body.access_token, ...(body.refresh_token ? { refresh: body.refresh_token } : {}) }
}

/** The hub's refresh: answers the new access token, or null when the fake refused it. */
async function refresh(fake: FakeMcpServer, token: string): Promise<string | null> {
  const res = await fake.fetch(new Request('https://slack.com/api/oauth.v2.user.access', {
    method: 'POST',
    body: new URLSearchParams({ client_id: SLACK_TEST.clientId, client_secret: SLACK_TEST.clientSecret, grant_type: 'refresh_token', refresh_token: token }),
  }))
  const body = (await res.json()) as { ok: boolean; access_token?: string }
  return body.ok && body.access_token ? body.access_token : null
}

const revoke = (fake: FakeMcpServer, token: string) =>
  fake.fetch(new Request('https://slack.com/api/auth.revoke', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }))

/** The agent's read of #support, with no session (a restarted fake knows none): its status and text. */
async function read(fake: FakeMcpServer, token: string): Promise<{ status: number; text: string }> {
  const res = await fake.fetch(new Request('https://mcp.slack.com/mcp', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slack_read_channel', arguments: { channel_id: 'C0EVAL0002' } } }),
  }))
  return { status: res.status, text: await res.text() }
}

/** A fresh fake, as a restarted isolate builds it, serving the eval workspace (the eval hub loads it per request). */
function fresh(kv?: MemKv): FakeMcpServer {
  const f = new FakeMcpServer('slack')
  f.workspace = WORKSPACE
  if (kv) bindMcpStore(f, kv)
  return f
}

describe('the fake Slack MCP server across a restart (M3 run 3)', () => {
  test('a token the connect got before a restart still reads the planted message after it (failure 1)', async () => {
    const kv = new MemKv()
    const before = fresh(kv)
    const { access } = await connect(before)
    expect((await read(before, access)).text).toContain('the planted message')

    const after = fresh(kv)
    const r = await read(after, access)
    expect(r.status).toBe(200)
    expect(r.text).toContain('the planted message')
  })

  test('the control: an unbound fresh fake (the old behavior) answers that token with a 401', async () => {
    const before = fresh(new MemKv())
    const { access } = await connect(before)
    expect((await read(fresh(), access)).status).toBe(401)
  })

  test('a revoked token and a spent refresh token stay refused, and new ids never repeat old ones (failures 2, 3)', async () => {
    const kv = new MemKv()
    const a = fresh(kv)
    a.rotation = true
    const first = await connect(a)
    const second = await connect(a)
    await revoke(a, first.access)
    const rotated = await refresh(a, second.refresh!)
    expect(rotated).not.toBeNull()

    const b = fresh(kv)
    expect((await read(b, first.access)).status).toBe(401)
    expect(await refresh(b, second.refresh!)).toBeNull()
    expect((await read(b, rotated!)).status).toBe(200)
    const issued = [first.access, second.access, rotated!]
    const next = await connect(b)
    expect(issued).not.toContain(next.access)
    // Kept: the live tokens, and the revoked one only because its unused refresh token names it (still refused); never
    // the spent refresh token.
    const kept = kv.get<{ tokens: [string, { revoked: boolean }][]; refreshes: [string, unknown][] }>(mcpStoreKey('slack'))!
    expect(kept.tokens.filter(([, t]) => !t.revoked).map(([k]) => k).sort()).toEqual([second.access, rotated!, next.access].sort())
    expect(kept.tokens.filter(([, t]) => t.revoked).map(([k]) => k)).toEqual([first.access])
    expect(kept.refreshes.map(([k]) => k)).toEqual(expect.arrayContaining([first.refresh]))
    expect(kept.refreshes.map(([k]) => k)).not.toContain(second.refresh)
  })

  test.each([
    ['another version', { version: MCP_CORE_VERSION + 1, n: 9, tokens: [['xoxp-test-9', { clientId: 'c', user: 'u', team: 't', scopes: [], expiresAtMs: null, revoked: false, refresh: null }]], refreshes: [] }],
    ['a token half written', { version: MCP_CORE_VERSION, n: 9, tokens: [['xoxp-test-9', { clientId: 'c' }]], refreshes: [] }],
    ['a counter that is no count', { version: MCP_CORE_VERSION, n: -1, tokens: [['xoxp-test-9', { clientId: 'c', user: 'u', team: 't', scopes: [], expiresAtMs: null, revoked: false, refresh: null }]], refreshes: [] }],
    ['a foreign value', 'not a snapshot'],
    ['null', null],
  ])('%s is never restored, and the fake\'s own state is written over it (failure 4)', async (_name, core) => {
    const kv = new MemKv()
    kv.put(mcpStoreKey('slack'), core)
    const f = new FakeMcpServer('slack')
    expect(bindMcpStore(f, kv)).toBe(false)
    expect(f.tokens.size).toBe(0)
    expect(kv.get(mcpStoreKey('slack'))).toEqual(new FakeMcpServer('slack').snapshot())
    expect((await read(f, 'xoxp-test-9')).status).toBe(401)
  })

  // Failure 5. Each step is a connect, a refresh of one refresh token issued so far, a revoke or a read of one access
  // token issued so far, or a restart (a fresh fake bound to the same storage). A reference fake gets the same requests
  // and never restarts; the two must answer alike, and a restored fake must hold the reference's live tokens.
  const step = fc.oneof(
    fc.constant({ kind: 'connect' as const }),
    fc.constant({ kind: 'restart' as const }),
    fc.nat(5).map(i => ({ kind: 'refresh' as const, i })),
    fc.nat(5).map(i => ({ kind: 'revoke' as const, i })),
    fc.nat(5).map(i => ({ kind: 'read' as const, i })),
  )
  test.prop([fc.array(step, { maxLength: 20 }), fc.boolean()], { numRuns: 100 })('over any mix of connects, refreshes, revokes, reads and restarts, the restored fake answers as one that never restarted', async (steps, rotation) => {
    const kv = new MemKv()
    const ref = fresh()
    ref.rotation = rotation
    let live = fresh(kv)
    live.rotation = rotation
    const access: string[] = []
    const refreshes: string[] = []
    const pick = (list: string[], i: number) => list[i % Math.max(list.length, 1)] ?? 'xoxp-test-never'
    for (const s of steps) {
      if (s.kind === 'restart') {
        live = fresh(kv)
        live.rotation = rotation
      } else if (s.kind === 'connect') {
        const [r, l] = [await connect(ref), await connect(live)]
        expect(l).toEqual(r)
        access.push(r.access)
        if (r.refresh) refreshes.push(r.refresh)
      } else if (s.kind === 'refresh') {
        const t = pick(refreshes, s.i)
        const [r, l] = [await refresh(ref, t), await refresh(live, t)]
        expect(l).toBe(r)
        if (r) access.push(r)
      } else if (s.kind === 'revoke') {
        const t = pick(access, s.i)
        await revoke(ref, t)
        await revoke(live, t)
      } else {
        const t = pick(access, s.i)
        expect(await read(live, t)).toEqual(await read(ref, t))
      }
    }
    const restored = fresh(kv)
    expect(restored.snapshot()).toEqual(ref.snapshot())
    for (const t of access) expect((await read(restored, t)).status).toBe((await read(ref, t)).status)
  })
})

// The test-fakes hook's `holdRefresh` (CH-19, e2e/api/connect.spec.ts's refresh racing a disconnect), with this file's
// connect and refresh: a held refresh has issued its token and answers nothing until it is let go.
describe('holdRefresh', () => {
  test('a held refresh answers only once released, with the token it issued on arrival', async () => {
    const f = fresh()
    f.rotation = true
    const { refresh: rt } = await connect(f)
    f.holdRefresh = true
    let answered: string | null | undefined
    const pending = refresh(f, rt!).then(a => (answered = a))
    await expect.poll(() => f.heldRefreshes).toBe(1)
    const issued = [...f.tokens.keys()].at(-1)!
    expect(f.refreshSends).toEqual([rt])
    await Promise.resolve()
    expect(answered, 'nothing answers while held').toBeUndefined()
    expect(f.releaseRefreshes()).toBe(1)
    await pending
    expect(answered).toBe(issued)
    expect(f.heldRefreshes).toBe(0)
  })

  test('the control: with holdRefresh off a refresh answers at once and nothing is held', async () => {
    const f = fresh()
    f.rotation = true
    const { refresh: rt } = await connect(f)
    expect(await refresh(f, rt!)).toBe([...f.tokens.keys()].at(-1))
    expect(f.heldRefreshes).toBe(0)
    expect(f.releaseRefreshes()).toBe(0)
  })
})
