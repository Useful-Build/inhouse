// #695: a connected tool's unreadable answer is a 502 `bad_answer`, not the generic 500 and not "unavailable" (503).
import { describe, expect, it } from 'vitest'
import { hubFailure } from './tools.ts'
import { connectionFailure } from './tool-connections/kit.ts'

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
