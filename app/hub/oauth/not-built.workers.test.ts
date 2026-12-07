// Connection methods are built one at a time. While a method was a stub it answered `not_built` to a well-formed
// `server` request, `invalid_args` to a malformed one and to any other scope, through the Worker's exports, and echoed
// nothing it was sent. Each request is parsed before its hook. Every method is built now: prepare, get, update, remove
// and the list (connections.workers.test.ts), detect and the check (detect.test.ts, check.test.ts), the sign-in's
// start and the credential. The scope and shape checks for them stay here.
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
// The describes below cover detect and the check, setTrusted, listConnectionTools and confirmConnectionTools,
// listWriteTools, startConnectionSignIn and setConnectionCredential. Every connection
// method is built now: this describe pins the scope and shape refusals of the last one, and a connection never prepared.
const CREDENTIAL = { actor, accountId: 'mcp:helpdesk', credential: { kind: 'key', key: 'sk_test_canary' } }

describe('ConnectGateway: setConnectionCredential (M4-B) refuses a malformed request or another scope, reaches the connection\'s object, and echoes nothing', () => {
  it('unknown_tool for a connection never prepared, invalid_args for a malformed request, a `run` scope, and an actor of no known kind', async () => {
    const method = 'setConnectionCredential'
    const built = await gateway.ConnectGateway[method]!(server, CREDENTIAL)
    expect(built).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
    expect(JSON.stringify(built)).not.toContain('sk_test_canary')
    expect(await gateway.ConnectGateway[method]!(server, { junk: true })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' } })
    expect(await gateway.ConnectGateway[method]!(run, CREDENTIAL)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
    expect(await gateway.ConnectGateway[method]!(server, { ...CREDENTIAL, actor: { kind: 'member', memberId: 'mem_test_0002' } })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' } })
    // An Admin's hand-registered app reaches the connection's object, as the Inhouse team's does.
    const app = { ...CREDENTIAL, actor: { kind: 'admin', memberId: 'mem_test_0002' }, credential: { kind: 'client', clientId: 'c', clientSecret: 's' } }
    expect(await gateway.ConnectGateway[method]!(server, app)).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
  })
})

describe('ConnectGateway: detect and the check (M4-D) refuse a malformed request or another scope before they reach the network', () => {
  const BUILT = { detectConnection: { actor, url: 'https://mcp.example.com/mcp' }, checkConnection: { actor, accountId: 'mcp:helpdesk' } }
  // The sign-in's start is built (oauth/flow.test.ts, flow.workers.test.ts), so only the scope and shape refusals are
  // pinned here, plus a connection never prepared.
  it('startConnectionSignIn: invalid_args for a malformed request or a `run` scope; unknown_tool for a connection never prepared', async () => {
    const req = { actor, accountId: 'mcp:helpdesk' }
    expect(await gateway.ConnectGateway.startConnectionSignIn!(server, { junk: true })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' } })
    expect(await gateway.ConnectGateway.startConnectionSignIn!(run, req)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
    expect(await gateway.ConnectGateway.startConnectionSignIn!(server, req)).toMatchObject({ ok: false, error: { code: 'unknown_tool' } })
  })
  for (const [method, req] of Object.entries(BUILT)) {
    it(`${method}: invalid_args for a malformed request, a \`run\` scope and an actor of no known kind`, async () => {
      expect(await gateway.ConnectGateway[method]!(server, { junk: true })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' } })
      expect(await gateway.ConnectGateway[method]!(run, req)).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: scope' } })
      expect(await gateway.ConnectGateway[method]!(server, { ...req, actor: { kind: 'member', memberId: 'mem_test_0002' } })).toEqual({ ok: false, error: { code: 'invalid_args', message: 'invalid arguments: req' } })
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
