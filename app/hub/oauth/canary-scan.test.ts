// Canary scan for the OAuth response normaliser (connect plan section 9 checklist 4).
//
// Runs sign-in, dynamic client registration, renewal, and revocation through happy paths and every failure branch
// using fixture-only canary values for the authorization code, PKCE verifier, access token, refresh token, client
// secret (passed through real hub registration, code exchange, renewal and revocation), and raw upstream error text.
//
// Sinks scanned in ConnWorld:
// - Hub structured logs (`console.log`, `console.info`)
// - Console warnings/errors/debug (`console.warn`, `console.error`, `console.debug`)
// - Hub API answers (`HubResult`, `CallResult`, `AccountStatus`, `removeConnection`)
// - Durable Object KV storage (`store.map`)
//
// Sinks not present in ConnWorld (covered in product-side tests): product Worker logs, D1 audit rows, HTTP 303
// redirects, and trace events. The API-key canary belongs to `credentialFor:key`.
//
// Known gap: the platform's HTTP request log may hold the return URL's `code`, `state` and `iss` query
// parameters (the code is one-use, PKCE-bound, and expires in 10 minutes).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endpointBaseOf, issuerOf, type ProfileId } from '../../test/upstreams/mcp/as'
import type { ConnectionDestinations, HubResult } from '../index/contract'
import { prepareConnection, removeConnection } from '../connections/gateway'
import { connectionHooks, objectOps } from '../connections/hooks'
import type { ConnectionRecord } from '../connections/record'
import { ConnWorld, inhouse, server } from '../connections/testing/kit'
import { fixtures, MODERN } from '../testing/fixtures/kit'

const CANARY = {
  code: 'CANARY_AUTH_CODE_9f4e2a1b',
  accessToken: 'CANARY_ACCESS_TOKEN_7b2c0d9f',
  refreshToken: 'CANARY_REFRESH_TOKEN_6a1b9c8e',
  clientSecret: 'CANARY_CLIENT_SECRET_590a8b7d',
  rawBody: 'CANARY_RAW_UPSTREAM_BODY_378e695b',
} as const

function destinationsFor(p: ProfileId): ConnectionDestinations {
  const ep = endpointBaseOf(p)
  const issuer = issuerOf(p)
  const iu = new URL(issuer)
  return {
    mcp: `${MODERN}/as/${p}/mcp`,
    metadata: [
      `${MODERN}/.well-known/oauth-protected-resource/as/${p}/mcp`,
      `${iu.origin}/.well-known/oauth-authorization-server${iu.pathname}`,
    ],
    issuer,
    authorize: `${ep}/authorize`,
    token: `${ep}/token`,
    registration: `${ep}/register`,
    revoke: `${ep}/revoke`,
  }
}

let logLines: string[] = []
let sdkNoise: string[] = []

beforeEach(() => {
  logLines = []
  sdkNoise = []
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logLines.push(a.map(String).join(' ')))
  vi.spyOn(console, 'info').mockImplementation((...a: unknown[]) => void logLines.push(a.map(String).join(' ')))
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => void sdkNoise.push(a.map(String).join(' ')))
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void sdkNoise.push(a.map(String).join(' ')))
  vi.spyOn(console, 'debug').mockImplementation((...a: unknown[]) => void sdkNoise.push(a.map(String).join(' ')))
})
afterEach(() => vi.restoreAllMocks())

function assertNoCanaries(corpus: string, secrets: readonly string[]): void {
  for (const s of secrets) {
    expect(s.length).toBeGreaterThanOrEqual(16)
    expect(corpus).not.toContain(s)
  }
}

describe('canary scan: no secret or raw upstream body leaks through sign-in, renewal or registration', () => {
  it('positive control: a canary logged through console.log or console.warn fails the scan', () => {
    console.log(JSON.stringify({ event: 'planted_log', leak: CANARY.accessToken }))
    expect(() => assertNoCanaries(logLines.join('\n'), [CANARY.accessToken])).toThrow()
    console.warn(`[planted-sdk] Raw body: ${CANARY.rawBody}`)
    expect(() => assertNoCanaries(sdkNoise.join('\n'), [CANARY.rawBody])).toThrow()
  })

  it('runs sign-in, client registration, renewal and revocation across every failure branch with zero canary leakage', async () => {
    const fx = fixtures()
    const w = new ConnWorld(fx.fetch)
    w.ops = objectOps
    w.hooks = { ...connectionHooks }
    w.clock.ms = Date.UTC(2026, 10, 29, 9, 0, 0)
    fx.setClock(w.clock.ms)

    const apiAnswers: unknown[] = []
    const verifiers: string[] = []
    const extraSecrets: string[] = []
    const realToCanary = new Map<string, string>()
    let sawClientSecretOnWire = false

    let tokenOverride: ((req: Request) => Promise<Response>) | null = null
    let checkFail = false

    const baseFetch = fx.fetch
    w.upstream = async req => {
      if (req.url.endsWith('/register')) {
        const realRes = await baseFetch(req)
        const data = (await realRes.json()) as Record<string, unknown>
        // Replace the registered client_secret with our canary so it passes through real hub sealing, code exchange,
        // renewal and revocation (and update the fixture's client record to match).
        if (typeof data.client_secret === 'string' && typeof data.client_id === 'string') {
          extraSecrets.push(data.client_secret)
          const profileClients = fx.as.clients.get('reg-only')
          const rec = profileClients?.get(data.client_id)
          if (rec) rec.secret = CANARY.clientSecret
          data.client_secret = CANARY.clientSecret
        }
        return Response.json(data, { status: realRes.status })
      }
      if (req.url.endsWith('/token')) {
        const body = await req.clone().text()
        const params = new URLSearchParams(body)
        const v = params.get('code_verifier')
        if (v) verifiers.push(v)
        const authHdr = req.headers.get('Authorization') ?? ''
        if (body.includes(CANARY.clientSecret) || authHdr.includes(btoa(CANARY.clientSecret).slice(0, 12))) {
          sawClientSecretOnWire = true
        }
        if (tokenOverride) return tokenOverride(req)
        const realRes = await baseFetch(req)
        if (!realRes.ok) return realRes
        const data = (await realRes.json()) as Record<string, unknown>
        if (typeof data.access_token === 'string') {
          const idx = realToCanary.size + 1
          const fakeAt = `${CANARY.accessToken}_${idx}`
          realToCanary.set(fakeAt, data.access_token)
          extraSecrets.push(fakeAt, data.access_token)
          data.access_token = fakeAt
        }
        if (typeof data.refresh_token === 'string') {
          const idx = realToCanary.size + 1
          const fakeRt = `${CANARY.refreshToken}_${idx}`
          realToCanary.set(fakeRt, data.refresh_token)
          extraSecrets.push(fakeRt, data.refresh_token)
          data.refresh_token = fakeRt
        }
        return Response.json(data, { status: 200 })
      }
      const auth = req.headers.get('Authorization')
      if (auth?.startsWith('Bearer ')) {
        if (checkFail) return new Response(CANARY.rawBody, { status: 401 })
        const rawTok = auth.slice('Bearer '.length)
        const mapped = realToCanary.get(rawTok)
        if (mapped) {
          const headers = new Headers(req.headers)
          headers.set('Authorization', `Bearer ${mapped}`)
          return baseFetch(new Request(req, { headers }))
        }
      }
      return baseFetch(req)
    }

    const prep = async (slug: string, p: ProfileId = 'reg-only') => {
      const r = await prepareConnection(w.deps(), server, {
        actor: inhouse,
        slug,
        adminMaySignIn: false,
        binding: { transport: 'https', path: 'signin', destinations: destinationsFor(p), settings: {} },
      })
      apiAnswers.push(r)
      expect(r.ok).toBe(true)
      return `mcp:${slug}`
    }

    const startAndAuth = async (id: string) => {
      const s = await w.deps().hooks.startConnectionSignIn({ deps: w.deps() }, { actor: inhouse, accountId: id })
      apiAnswers.push(s)
      if (!s.ok) throw new Error('start failed')
      const authRes = await fx.fetch(new Request(s.value.authorizeUrl))
      return new URL(authRes.headers.get('Location')!)
    }

    const finish = async (id: string, cb: URL, codeOverride?: string): Promise<HubResult<{ accountId: string }>> => {
      const iss = cb.searchParams.getAll('iss')
      const r = await w.core(id).completeConnect({
        state: cb.searchParams.get('state')!,
        code: codeOverride ?? cb.searchParams.get('code')!,
        memberId: inhouse.memberId,
        actorKind: 'inhouse',
        iss: iss.length > 0 ? iss : null,
      })
      apiAnswers.push(r)
      return r
    }

    // 1. Sign-in error callback and iss mismatch with canary in iss.
    const idErr = await prep('canerr')
    const cbErr = await startAndAuth(idErr)
    apiAnswers.push(
      await w.core(idErr).failConnect({
        state: cbErr.searchParams.get('state')!,
        memberId: inhouse.memberId,
        actorKind: 'inhouse',
        iss: [issuerOf('reg-only')],
      }),
    )
    const cbWrongIss = await startAndAuth(idErr)
    apiAnswers.push(
      await w.core(idErr).completeConnect({
        state: cbWrongIss.searchParams.get('state')!,
        code: CANARY.code,
        memberId: inhouse.memberId,
        actorKind: 'inhouse',
        iss: [`https://evil.example/${CANARY.rawBody}`],
      }),
    )

    // 2. Code exchange failure branches carrying canaries in raw body / error_description.
    const codeFailures: (() => Promise<Response>)[] = [
      async () => Response.json({ error: 'invalid_grant', error_description: `${CANARY.rawBody} ${CANARY.code}` }, { status: 400 }),
      async () => Response.json({ error: 'incorrect_client_credentials', error_description: CANARY.clientSecret }, { status: 401 }),
      async () => Response.json({ error: 'invalid_grant', error_description: CANARY.rawBody }, { status: 200 }),
      async () => new Response(`<html>${CANARY.rawBody} ${CANARY.clientSecret}</html>`, { status: 500, headers: { 'content-type': 'text/html' } }),
      async () => Response.json({ access_token: CANARY.accessToken, token_type: 'DPoP' }, { status: 200 }),
      async () => Response.json({ access_token: CANARY.accessToken, token_type: 'Bearer', scope: 'other:scope' }, { status: 200 }),
      async () => {
        throw new TypeError(`fetch failed: ${CANARY.rawBody}`)
      },
    ]
    for (const [i, failFn] of codeFailures.entries()) {
      const id = await prep(`cancf${i}`)
      const cb = await startAndAuth(id)
      tokenOverride = failFn
      await finish(id, cb, CANARY.code)
      tokenOverride = null
      apiAnswers.push(await w.core(id).accountStatus(id))
    }

    // 3. Connection check failure after code exchange.
    const idChk = await prep('canchk')
    const cbChk = await startAndAuth(idChk)
    checkFail = true
    await finish(idChk, cbChk)
    checkFail = false

    // 4. Happy sign-in (with registered client_secret canary) + every renewal failure branch carrying canaries.
    const renewalFailures: (() => Promise<Response>)[] = [
      async () => Response.json({ error: 'invalid_client', error_description: CANARY.clientSecret }, { status: 401 }),
      async () => Response.json({ error: 'incorrect_client_credentials', error_description: CANARY.rawBody }, { status: 401 }),
      async () => new Response(`<html>503 ${CANARY.rawBody} ${CANARY.refreshToken}</html>`, { status: 503 }),
      async () => Response.json({ error: 'slow_down', error_description: CANARY.rawBody }, { status: 429, headers: { 'Retry-After': '5' } }),
      async () => new Response(`not-json ${CANARY.rawBody}`, { status: 200 }),
      async () => {
        throw new TypeError(`socket closed ${CANARY.rawBody}`)
      },
      async () => Response.json({ error: 'invalid_grant', error_description: `${CANARY.rawBody} ${CANARY.refreshToken}` }, { status: 200 }),
      async () => Response.json({ error: 'invalid_grant', error_description: CANARY.rawBody }, { status: 400 }),
    ]
    for (const [i, failFn] of renewalFailures.entries()) {
      const id = await prep(`canrn${i}`)
      const cb = await startAndAuth(id)
      expect((await finish(id, cb)).ok).toBe(true)
      const r = w.raw(id) as ConnectionRecord
      w.store(id).put('record', { ...r, state: 'live' })
      w.clock.ms += 2 * 3600_000
      fx.setClock(w.clock.ms)
      tokenOverride = failFn
      apiAnswers.push(await w.core(id).connectionCall(id, { kind: 'list' }))
      apiAnswers.push(await w.core(id).accountStatus(id))
      tokenOverride = null
      apiAnswers.push(await removeConnection(w.deps(), server, { actor: inhouse, accountId: id }))
    }

    // Controls: real hub code actually handled the verifiers, client_secret canary, and tokens.
    expect(verifiers.length).toBeGreaterThanOrEqual(8)
    expect(extraSecrets.length).toBeGreaterThanOrEqual(4)
    expect(sawClientSecretOnWire).toBe(true)
    // Zero console.warn / console.error / console.debug from the SDK or hub.
    expect(sdkNoise).toEqual([])

    const allStored = [...w.stores.values()].map(s => JSON.stringify([...s.map])).join('\n')
    const allLogs = [...logLines, ...sdkNoise].join('\n')
    const allAnswers = JSON.stringify(apiAnswers)
    const secrets = [
      CANARY.code,
      CANARY.accessToken,
      CANARY.refreshToken,
      CANARY.clientSecret,
      CANARY.rawBody,
      ...verifiers,
      ...extraSecrets,
    ]
    assertNoCanaries(allLogs, secrets)
    assertNoCanaries(allAnswers, secrets)
    assertNoCanaries(allStored, secrets)
  })
})
