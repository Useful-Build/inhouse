// The return check (P5 W2, A.3 and A.7.7). The id and the WorkerCode are code-script.test.ts's (since M4-G, code_run's
// wrapper is the only one). Failure modes:
// - the hub parses more than 8 KiB, or trusts a non-string;
// - an error's text is unbounded or read through a throwing getter.
import { describe, expect, it } from 'vitest'
import { BAD_RETURN, errorText, readReturn } from './script'
import { MAX_ERROR_CHARS, MAX_RETURN_BYTES } from './caps'

describe('readReturn', () => {
  it('parses a small JSON string and refuses everything else', () => {
    expect(readReturn('{"a":1}')).toEqual({ ok: true, value: { a: 1 } })
    expect(readReturn('null')).toEqual({ ok: true, value: null })
    for (const v of [{ a: 1 }, 1, null, undefined, () => 1, ['x'], 'not json', '{"a":']) expect(readReturn(v), String(v)).toEqual({ ok: false })
  })

  it('8 KiB passes, 8 KiB + 1 byte fails, counted in UTF-8', () => {
    const at = (n: number) => JSON.stringify('x'.repeat(n - 2))
    expect(readReturn(at(MAX_RETURN_BYTES)).ok).toBe(true)
    expect(readReturn(at(MAX_RETURN_BYTES + 1)).ok).toBe(false)
    // 3 bytes per character in UTF-8, 1 in UTF-16: under the cap by length, over it by bytes.
    const wide = JSON.stringify('€'.repeat(Math.ceil(MAX_RETURN_BYTES / 3)))
    expect(wide.length).toBeLessThan(MAX_RETURN_BYTES)
    expect(readReturn(wide).ok).toBe(false)
    expect(readReturn('9'.repeat(MAX_RETURN_BYTES * 4)).ok).toBe(false)
    expect(BAD_RETURN).toBe('script must return a small JSON value')
  })
})

describe('errorText', () => {
  it('is name and message, at most 500 characters, and never trusts a getter', () => {
    expect(errorText(new TypeError('x is not a function'))).toBe('TypeError: x is not a function')
    expect(errorText(new Error('y'.repeat(2000))).length).toBe(MAX_ERROR_CHARS)
    expect(errorText('a string')).toBe('Error: script failed')
    const hostile = {
      get name(): string {
        throw new Error('boom')
      },
    }
    expect(errorText(hostile)).toBe('Error: script failed')
    expect(errorText({ name: 1, message: { toString: () => 'x' } })).toBe('Error: script failed')
  })
})
