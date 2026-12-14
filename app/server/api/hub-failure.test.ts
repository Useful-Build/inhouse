// A connected tool's unreadable answer is a 502 `bad_answer`, not the generic 500 and not "unavailable" (503).
import { describe, expect, it } from 'vitest'
import { hubFailure } from './tools.ts'
import { connectionFailure } from './tool-connections/kit.ts'
import type { HubError, HubErrorCode } from '../../hub/index/contract.ts'
import { ConnectOutcomeSchema } from '../../shared/contract/audit.ts'
import { ErrorBodySchema } from '../../shared/contract/common.ts'

const MALFORMED = { code: 'upstream_malformed', message: 'upstream answered in a shape the hub does not accept' } as const

describe('the product API on the hub\'s upstream_malformed', () => {
  for (const [name, fail] of [['hubFailure', hubFailure], ['connectionFailure', connectionFailure]] as const) {
    it(`${name}: 502 with the code bad_answer`, async () => {
      const res = fail(MALFORMED)
      expect(res.status).toBe(502)
      expect(await res.json()).toEqual({ error: { code: 'bad_answer' } })
    })
    it(`${name}: upstream_unavailable stays a 503`, () => {
      expect(fail({ code: 'upstream_unavailable', message: 'x' }).status).toBe(503)
    })
  }

})

// Every hub code reaches the connect screens as its own answer (its code, or its code and reason), so the screen can say
// what went wrong and what to do; a collapse is listed here with why, or this fails.
describe('connectionFailure: one answer per hub code', () => {
  /** The deliberate collapses: a hub code that answers as another one does, and why. */
  const COLLAPSE: Partial<Record<HubErrorCode, { as: HubErrorCode; why: string }>> = {
    connect_refused: { as: 'internal', why: 'the hub always names a listed reason; a refusal that names none is a fault of ours' },
  }
  const codes = ConnectOutcomeSchema.options.filter((o): o is HubErrorCode => o !== 'ok')
  const answer = async (code: HubErrorCode) => {
    const res = connectionFailure({ code, message: `${code}: sk_test_canary` })
    const body = await res.text()
    return { key: `${res.status} ${body}`, body }
  }
  it('answers each code apart, except the listed collapses, and never echoes the message', async () => {
    const seen = new Map<string, HubErrorCode>()
    for (const code of codes) {
      const { key, body } = await answer(code)
      expect(body, code).not.toContain('sk_test_canary')
      if (COLLAPSE[code] !== undefined) continue
      expect(seen.get(key), `${code} answers as ${seen.get(key)} does`).toBeUndefined()
      seen.set(key, code)
    }
    for (const [code, c] of Object.entries(COLLAPSE)) expect((await answer(code as HubErrorCode)).key, code).toBe((await answer(c.as)).key)
  })
  it('keeps the code an older browser reads, with the reason a newer one tells apart', async () => {
    const res = connectionFailure({ code: 'needs_key', message: 'the connection needs a new key' })
    expect([res.status, await res.json()]).toEqual([500, { error: { code: 'unknown', reason: 'needs_key' } }])
    const paused = connectionFailure({ code: 'paused', message: 'connector paused' })
    expect([paused.status, await paused.json()]).toEqual([409, { error: { code: 'conflict', reason: 'paused' } }])
    const listed = connectionFailure({ code: 'connect_refused', message: 'connect refused by the provider: firewall_page' })
    expect(await listed.json()).toEqual({ error: { code: 'invalid', reason: 'firewall_page' } })
  })
  it('a code this build has no row for (a newer hub mid-deploy) answers a plain unknown, not a crash', async () => {
    // `toString` too: a name every object has, so only an own-row check tells it from a listed code.
    for (const code of ['brand_new_code', 'toString']) {
      const res = connectionFailure({ code, message: `${code}: sk_test_canary` } as unknown as HubError)
      expect([res.status, await res.json()], code).toEqual([500, { error: { code: 'unknown' } }])
    }
  })
  it('every reason it sends is one the error body takes', async () => {
    for (const code of codes) {
      const body: unknown = await connectionFailure({ code, message: code }).json()
      expect(ErrorBodySchema.parse(body).error, code).toEqual((body as { error: object }).error)
    }
  })
})
