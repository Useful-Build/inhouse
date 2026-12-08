// The login server's own error, bounded for Copy details. Ways it can fail: a code that isn't plain passes (markup, a
// URL), a description longer than 300 or with a character RFC 6749 doesn't allow passes, or a good one is lost.
import { describe, expect, it } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import { VENDOR_DETAIL_MAX, vendorError } from './vendor-error.ts'

describe('vendorError', () => {
  it('keeps a plain code and an RFC 6749 description, trimmed and cut to 300', () => {
    expect(vendorError('invalid_request', ' The redirect_uri is not registered. ')).toEqual({ error: 'invalid_request', description: 'The redirect_uri is not registered.' })
    expect(vendorError('access_denied', null)).toEqual({ error: 'access_denied', description: null })
    expect(vendorError('x', 'y'.repeat(301))!.description).toHaveLength(VENDOR_DETAIL_MAX)
    expect(vendorError('x', '   ')!.description).toBeNull()
  })

  it('drops a code that is not plain, and a description with a character RFC 6749 does not allow, whole', () => {
    for (const code of [null, '', '<b>', 'a b', 'https://x.example/y', 'é', 'a'.repeat(65)]) expect(vendorError(code, 'words'), String(code)).toBeNull()
    for (const d of ['say "hi"', 'back\\slash', 'line\nbreak', 'tab\there', 'café']) expect(vendorError('x', d)!.description, d).toBeNull()
  })

  test.prop([fc.string({ unit: 'binary', maxLength: 80 }), fc.option(fc.string({ unit: 'binary', maxLength: 600 }), { nil: null })])(
    'whatever comes in, what comes out is a plain code and at most 300 RFC 6749 characters', (code, description) => {
      const v = vendorError(code, description)
      if (v === null) return
      expect(v.error).toMatch(/^[A-Za-z0-9_.-]{1,64}$/)
      if (v.description !== null) {
        expect(v.description.length).toBeLessThanOrEqual(VENDOR_DETAIL_MAX)
        expect(v.description).toMatch(/^[\x20\x21\x23-\x5b\x5d-\x7e]+$/)
      }
    })
})
