// Canary scan for M4-O2 (N41, connect plan section 9 checklist 4).
//
// Runs sign-in, renewal, and client/key envelope handling through happy paths and every failure branch using
// fixture-only canary values for the authorization code, PKCE verifier, access token, refresh token, client secret,
// API key, and raw upstream error text. Asserts no canary appears in hub logs, console output, API answers, or stored
// Durable Object KV entries, and that the SDK emits zero console.warn/error/debug lines.
//
// Known gap (N41): the platform's HTTP request log may hold the return URL's `code`, `state` and `iss` query
// parameters (the code is one-use, PKCE-bound, and expires in 10 minutes).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { endpointBaseOf, issuerOf } from '../../test/upstreams/mcp/as'
import type { ConnectionDestinations, HubResult } from '../index/contract'
import { seal } from '../crypto/envelope'
import { parseKeyRing } from '../crypto/keyring'
import { prepareConnection, removeConnection } from '../connections/gateway'
import { connectionHooks, objectOps } from '../connections/hooks'
import type { ConnectionRecord } from '../connections/record'
import { ConnWorld, inhouse, server } from '../connections/testing/kit'
import { fixtures, MODERN } from '../testing/fixtures/kit'
import type { StoredClients } from './flow'

const CANARY = {
  code: 'CANARY_AUTH_CODE_9f4e2a1b',
  accessToken: 'CANARY_ACCESS_TOKEN_7b2c0d9f',
  refreshToken: 'CANARY_REFRESH_TOKEN_6a1b9c8e',
  clientSecret: 'CANARY_CLIENT_SECRET_590a8b7d',
  apiKey: 'CANARY_API_KEY_489f7a6c',
  rawBody: 'CANARY_RAW_UPSTREAM_BODY_378e695b',
} as const

function stdDestinations(): ConnectionDestinations {
  const ep = endpointBaseOf('std')
  const issuer = issuerOf('std')
  const iu = new URL(issuer)
  return {
    mcp: `${MODERN}/as/std/mcp`,
    metadata: [
      `${MODERN}/.well-known/oauth-protected-resource/as/std/mcp`,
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

describe('canary scan: no secret or raw upstream body leaks through sign-in, renewal or key storage', () => {
  it('positive control: the scanner catches a planted canary', () => {
    expect(() => assertNoCanaries(`leaked ${CANARY.accessToken} here`, [CANARY.accessToken])).toThrow()
  })

  it('runs sign-in, renewal, revocation and key/client storage across every failure branch with zero canary leakage', async () => {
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

    let tokenOverride: ((req: Request) => Promise<Response>) | null = null
    let checkFail = false

    const baseFetch = fx.fetch
    w.upstream = async req => {
      if (req.url.endsWith('/std/token')) {
        const body = await req.clone().text()
        const params = new URLSearchParams(body)
        const v = params.get('code_verifier')
        if (v) verifiers.push(v)
        if (tokenOverride) return tokenOverride(req)
        const realRes = await baseFetch(req)
        if (!realRes.ok) return realRes
        const data = (await realRes.json()) as Record<string, unknown>
        // Swap real tokens for canary values and remember the mapping for MCP auth verification.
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
      if (req.url.endsWith('/std/register')) {
        const realRes = await baseFetch(req)
        const data = (await realRes.json()) as Record<string, unknown>
        if (typeof data.client_secret === 'string') extraSecrets.push(data.client_secret)
        return Response.json(data, { status: realRes.status })
      }
      // Translate canary access token back to the fixture's real token on MCP calls (or force check failure).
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

    const prep = async (slug: string) => {
      const r = await prepareConnection(w.deps(), server, {
        actor: inhouse,
        slug,
        adminMaySignIn: false,
        binding: { transport: 'https', path: 'signin', destinations: stdDestinations(), settings: {} },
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

    // 1. Pre-registered client secret + API key stored sealed in envelopes.
    const idKey = await prep('cankey')
    const ring = await parseKeyRing(w.ringJson)
    if (!ring.ok) throw new Error('ring')
    const clients: StoredClients = { v: 1, registered: null, app: { clientId: 'app-1', clientSecret: CANARY.clientSecret } }
    const sealedClient = await seal(ring.ring, idKey, 'client', JSON.stringify(clients))
    const sealedKey = await seal(ring.ring, idKey, 'key', CANARY.apiKey)
    const rk0 = w.raw(idKey) as ConnectionRecord
    w.store(idKey).put('record', { ...rk0, client: sealedClient, key: sealedKey })
    apiAnswers.push(await w.core(idKey).accountStatus(idKey))

    // 2. Sign-in error callback and iss mismatch with canary in error_description / iss.
    const idErr = await prep('canerr')
    const cbErr = await startAndAuth(idErr)
    apiAnswers.push(
      await w.core(idErr).failConnect({
        state: cbErr.searchParams.get('state')!,
        memberId: inhouse.memberId,
        actorKind: 'inhouse',
        iss: [issuerOf('std')],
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

    // 3. Code exchange failure branches carrying canaries in raw body / error_description.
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

    // 4. Connection check failure after code exchange.
    const idChk = await prep('canchk')
    const cbChk = await startAndAuth(idChk)
    checkFail = true
    await finish(idChk, cbChk)
    checkFail = false

    // 5. Happy sign-in + every renewal failure branch carrying canaries.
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

    // Verify we actually captured PKCE verifiers and tokens (control: paths really ran).
    expect(verifiers.length).toBeGreaterThanOrEqual(8)
    expect(extraSecrets.length).toBeGreaterThanOrEqual(4)
    // Zero console.warn / console.error / console.debug from the SDK or hub.
    expect(sdkNoise).toEqual([])

    const allStored = [...w.stores.values()].map(s => JSON.stringify([...s.map])).join('\n')
    const allLogs = logLines.join('\n')
    const allAnswers = JSON.stringify(apiAnswers)
    const secrets = [
      CANARY.code,
      CANARY.accessToken,
      CANARY.refreshToken,
      CANARY.clientSecret,
      CANARY.apiKey,
      CANARY.rawBody,
      ...verifiers,
      ...extraSecrets,
    ]
    assertNoCanaries(allLogs, secrets)
    assertNoCanaries(allAnswers, secrets)
    assertNoCanaries(allStored, secrets)
  })
})
