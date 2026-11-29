// Stage 1 M4 (M4-A #675, then M4-R1): every connection method a later package owned answered `not_built` to a well-formed
// `server` request, `invalid_args` to a malformed one and to any other scope, through the Worker's exports, and echoed
// nothing it was sent. M4-R1 parses each request before its hook (M4-A's stubs read nothing, so a malformed request
// answered `not_built` there); prepare, get, update, remove and the list are built (connections.workers.test.ts), and M4-D
// built detect and the check (detect.test.ts, check.test.ts; the scope and shape checks for them stay here); M4-O1a the
// sign-in's start (likewise); M4-B the credential (all are built now, so the first describe below is its own).
// Ways it can go wrong, written first: a hook answers ok or another code (a caller would treat a half-built method as
// working); a `run` scope gets past the scope check; a malformed request throws instead of answering.
import { exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { CallerScope, HubResult } from '../index/contract'

const server: CallerScope = { kind: 'server', job: 'test', requestId: 'req-nb' }
const run: CallerScope = { kind: 'run', runId: 'run-1', principalId: 'p-1', requestId: 'req-nb' }
const gateway = exports as unknown as Record<'ConnectGateway', Record<string, (scope: CallerScope, req?: unknown) => Promise<HubResult<unknown>>>>

/** Each hooked method, with a well-formed request. The list is typed so a method missing here fails the typecheck. */
const actor = { kind: 'inhouse', memberId: 'mem_test_0001' }
// M4-D filled detect and the check; M4-L setTrusted; M4-H listConnectionTools and confirmConnectionTools; M4-W1
// listWriteTools; M4-O1a startConnectionSignIn; M4-B setConnectionCredential (the describes below). Every connection
// method is built now: this describe pins the scope and shape refusals of the last one, and a connection never prepared.
const CREDENTIAL = { actor, accountId: 'mcp:helpdesk', credential: { kind: 'key', key: 'sk_test_canary' } }

describe('ConnectGateway: setConnectionCredential (M4-B) refuses a malformed request or another scope, reaches the connection\'s object, and echoes nothing', () => {
  it('unknown_tool for a connection never prepared, invalid_args for a malformed request, a `run` scope, and an Admin giving an app', async () => {
    const method = 'setConnectionCredential'
    const built = await gateway.ConnectGateway[method]!(server, CREDENTIAL)
    expect(built).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    expect(JSON.stringify(built)).not.toContain('sk_test_canary')
    expect(await gateway.ConnectGateway[method]!(server, { junk: true })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' } })
    expect(await gateway.ConnectGateway[method]!(run, CREDENTIAL)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
    const app = { ...CREDENTIAL, actor: { kind: 'admin', memberId: 'mem_test_0002' }, credential: { kind: 'client', clientId: 'c', clientSecret: 's' } }
    expect(await gateway.ConnectGateway[method]!(server, app)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: actor' } })
  })
})

describe('ConnectGateway: detect and the check (M4-D) refuse a malformed request or another scope before they reach the network', () => {
  const BUILT = { detectConnection: { actor, url: 'https://mcp.example.com/mcp' }, checkConnection: { actor, accountId: 'mcp:helpdesk' } }
  // M4-O1a built the sign-in's start (oauth/flow.test.ts, flow.workers.test.ts): an Admin may call it (the hub checks
  // the connection's own rule), so only the scope and shape refusals are pinned here, plus a connection never prepared.
  it('startConnectionSignIn: invalid_args for a malformed request or a `run` scope; unknown_tool for a connection never prepared', async () => {
    const req = { actor, accountId: 'mcp:helpdesk' }
    expect(await gateway.ConnectGateway.startConnectionSignIn!(server, { junk: true })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' } })
    expect(await gateway.ConnectGateway.startConnectionSignIn!(run, req)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
    expect(await gateway.ConnectGateway.startConnectionSignIn!(server, req)).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
  })
  for (const [method, req] of Object.entries(BUILT)) {
    it(`${method}: invalid_args for a malformed request, a \`run\` scope and an Admin (the Inhouse team only)`, async () => {
      expect(await gateway.ConnectGateway[method]!(server, { junk: true })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' } })
      expect(await gateway.ConnectGateway[method]!(run, req)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
      expect(await gateway.ConnectGateway[method]!(server, { ...req, actor: { kind: 'admin', memberId: 'mem_test_0002' } })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: actor' } })
    })
  }
})

describe('ConnectGateway: M4-H\'s two are built (routes 168 and 169)', () => {
  const BUILT = {
    listConnectionTools: { actor, accountId: 'mcp:nobodyhere' },
    confirmConnectionTools: { actor, accountId: 'mcp:nobodyhere', generation: 1, ifRev: 1, tools: [{ name: 'search', defHash: 'a'.repeat(64), mode: 'read' }] },
  }
  for (const [method, req] of Object.entries(BUILT)) {
    it(`${method}: reaches the connection's object (none here: unknown_tool), invalid_args for a malformed request or any other scope`, async () => {
      expect(await gateway.ConnectGateway[method]!(server, req)).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
      expect(await gateway.ConnectGateway[method]!(server, { junk: true })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' } })
      expect(await gateway.ConnectGateway[method]!(run, req)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
    })
  }
})

describe('ConnectGateway: M4-W1\'s listWriteTools is built', () => {
  it('answers ok for a server scope and refuses a run scope', async () => {
    const res = await gateway.ConnectGateway.listWriteTools!(server)
    expect(res.ok).toBe(true)
    if (res.ok) expect(Array.isArray(res.value)).toBe(true)
    expect(await gateway.ConnectGateway.listWriteTools!(run)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
  })
})
