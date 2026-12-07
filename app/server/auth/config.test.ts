// AccessConfigSchema's failure modes: safeParse must never throw, unknown keys fail closed, the retired two-app shape
// is refused, and a client id named like an Object.prototype member never maps to a service.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { AccessConfigSchema } from './config.ts'

const A = 'a1'.repeat(32)
const B = 'b2'.repeat(32)
const valid = {
  teamDomain: 'https://example-team.cloudflareaccess.com',
  origin: 'https://brand.example.test',
  aud: A,
  serviceTokens: { 'monitor-client.access': 'monitor' },
}

describe('AccessConfigSchema', () => {
  test.prop([fc.oneof(fc.anything(), fc.jsonValue())])('safeParse never throws on any value', v => {
    expect(() => AccessConfigSchema.safeParse(v)).not.toThrow()
  })

  test.prop([fc.oneof(fc.webUrl(), fc.string(), fc.constant('https://brand.example.test')), fc.constantFrom(A, B, 'zz')])(
    'safeParse never throws on a near-valid origin and audience', (origin, aud) => {
      expect(() => AccessConfigSchema.safeParse({ ...valid, origin, aud })).not.toThrow()
    })

  it('accepts a valid config and gives serviceTokens as a Map', () => {
    const r = AccessConfigSchema.safeParse(valid)
    expect(r.success).toBe(true)
    expect(r.data?.serviceTokens.get('monitor-client.access')).toBe('monitor')
  })
  it('never maps a prototype name to a service', () => {
    const r = AccessConfigSchema.parse(valid)
    for (const id of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) expect(r.serviceTokens.get(id)).toBeUndefined()
  })
  it('refuses a missing or bad origin or audience', () => {
    const { origin: _o, ...noOrigin } = valid
    const { aud: _a, ...noAud } = valid
    for (const bad of [noOrigin, noAud, { ...valid, origin: 'not a url' }, { ...valid, origin: 'https://brand.example.test/path' }, { ...valid, aud: 'zz' }]) {
      expect(AccessConfigSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })
  it('refuses the retired two-app shape, with or without the one-app fields beside it', () => {
    const apps = [{ name: 'brand', origin: valid.origin, aud: A }, { name: 'inhouse', origin: 'https://team.example.test', aud: B }]
    const { origin: _o, aud: _a, ...rest } = valid
    expect(AccessConfigSchema.safeParse({ ...rest, apps }).success).toBe(false)
    expect(AccessConfigSchema.safeParse({ ...valid, apps }).success).toBe(false)
  })
  it('fails closed on unknown keys', () => {
    expect(AccessConfigSchema.safeParse({ ...valid, allowAll: true }).success).toBe(false)
  })
})
