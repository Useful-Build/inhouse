// Run B's target on the eval deployment (Stage 1 M4-E): it refuses without --paid and --budget or the Inhouse app's
// origin, it stops in its preflight (before any turn, so before any spend) while the eval hub can't show what a fixture
// received, and the connection door's transport signs as the Inhouse person with an Origin on every write.
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { connectionApi } from '../targets/product.ts'
import { createProductAnyToolTarget, FIXTURE_LOG_GAP } from './product.ts'

function issuerKeyFile(): string {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...privateKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'test' }
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'anytool-')), 'issuer.jwk')
  writeFileSync(file, JSON.stringify(jwk))
  return file
}
const ENV = {
  INHOUSE_EVAL_BRAND: '1', INHOUSE_EVAL_RUN: '1234-1', INHOUSE_EVAL_ORIGIN: 'https://brand.eval.example.test',
  INHOUSE_EVAL_ACCESS_CLIENT_ID: 'id', INHOUSE_EVAL_ACCESS_CLIENT_SECRET: 'secret', INHOUSE_EVAL_AUD: 'brand-aud',
}

describe('run B on the eval deployment', () => {
  it('refuses without --paid and --budget, and without the Inhouse app\'s origin', () => {
    expect(() => createProductAnyToolTarget({ paid: false, budgetUsd: 15, env: ENV, model: 'claude-sonnet-5-5' })).toThrow(/--paid/)
    expect(() => createProductAnyToolTarget({ paid: true, budgetUsd: 15, env: ENV, model: 'claude-sonnet-5-5' })).toThrow(/INHOUSE_EVAL_INHOUSE_ORIGIN/)
  })

  it('stops in its preflight, before any turn, naming the eval hub\'s gap', async () => {
    const t = createProductAnyToolTarget({ paid: true, budgetUsd: 15, env: { ...ENV, INHOUSE_EVAL_INHOUSE_ORIGIN: 'https://inhouse.eval.example.test', INHOUSE_EVAL_INHOUSE_AUD: 'inhouse-aud' }, model: 'claude-sonnet-5-5' })
    await expect(t.preflight!()).rejects.toThrow(FIXTURE_LOG_GAP)
    await expect(t.start(undefined as never, { rep: 1 })).rejects.toThrow(/fixture door/)
  })

  it('the connection door\'s transport: the Inhouse person, the Access headers, an Origin on writes, no redirect followed', async () => {
    const seen: { url: string; init: RequestInit }[] = []
    const doFetch = (async (url: string, init: RequestInit) => {
      seen.push({ url, init })
      return new Response(init.method === 'DELETE' ? '' : '{"ok":true}', { status: 200 })
    }) as unknown as typeof fetch
    const api = connectionApi({ origin: 'https://inhouse.eval.example.test', aud: 'inhouse-aud', env: { ...ENV, INHOUSE_EVAL_ISSUER_JWK_FILE: issuerKeyFile() }, doFetch })
    expect(await api('PUT', '/api/tools/connections/mcp%3Ax/trusted', { trusted: true, ifRev: 1 })).toEqual({ status: 200, json: { ok: true } })
    expect(await api('DELETE', '/api/tools/connections/mcp%3Ax')).toEqual({ status: 200, json: null })
    await api('GET', '/api/tools/connections/mcp%3Ax')
    const [put, del, get] = seen.map((s) => ({ url: s.url, method: s.init.method, redirect: s.init.redirect, headers: s.init.headers as Record<string, string> }))
    expect(put).toMatchObject({ url: 'https://inhouse.eval.example.test/api/tools/connections/mcp%3Ax/trusted', method: 'PUT', redirect: 'manual', headers: { Origin: 'https://inhouse.eval.example.test', 'Content-Type': 'application/json', 'CF-Access-Client-Id': 'id' } })
    expect(put!.headers['Cf-Access-Jwt-Assertion']).toMatch(/^ey/)
    expect(del!.headers.Origin).toBe('https://inhouse.eval.example.test')
    expect(get!.headers.Origin).toBeUndefined()
  })
})
