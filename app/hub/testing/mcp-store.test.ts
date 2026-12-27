// M3 paid run 3: the fake Slack MCP server's tokens survive a restart of the isolate that serves it. On a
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
import { test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { FakeMcpServer, mintTestCode, SLACK_TEST } from '../../test/upstreams/mcp/server'
import { s256 } from '../../test/upstreams/mcp/wire'
import { bindMcpStore } from './mcp-store'
import { MemKv } from './mem-storage'

const VERIFIER = 'test-verifier-0123456789-0123456789-0123456789'
const SCOPES = ['search:read.public', 'channels:read', 'channels:history', 'users:read', 'chat:write']
const WORKSPACE = { channels: [{ id: 'C0EVAL0002', name: 'support', private: false }], messages: [{ channel: 'C0EVAL0002', ts: '1764000000.000100', user: 'U0TEST0002', text: 'the planted message' }] }

/** The connect's token request, as the hub sends it after the callback: answers the access (and refresh) token. */
async function connect(fake: FakeMcpServer): Promise<{ access: string; refresh?: string }> {
  const authorize = new URL('https://slack.com/oauth/v2_user/authorize')
  authorize.search = new URLSearchParams({ client_id: SLACK_TEST.clientId, redirect_uri: SLACK_TEST.redirectUri, code_challenge: await s256(VERIFIER), scope: SCOPES.join(','), state: 's' }).toString()
  const { code } = await mintTestCode(authorize.toString())
  const res = await fake.fetch(new Request('https://slack.com/api/oauth.v2.user.access', {
    method: 'POST',
    body: new URLSearchParams({ client_id: SLACK_TEST.clientId, client_secret: SLACK_TEST.clientSecret, code, redirect_uri: SLACK_TEST.redirectUri, code_verifier: VERIFIER, grant_type: 'authorization_code' }),
  }))
  const body = (await res.json()) as { ok: boolean; access_token?: string; refresh_token?: string }
  if (!body.ok || !body.access_token) throw new Error(`connect: ${JSON.stringify(body)}`)
  return { access: body.access_token, ...(body.refresh_token ? { refresh: body.refresh_token } : {}) }
}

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
})
