import { tracing } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { markError, markOutcome, setAttrs, installTracing, withSpan } from './span.ts'

/** A span that records what was set on it, handed to `withSpan` through the runtime's own `enterSpan` seam. */
function fakeSpan() {
  const attrs: Record<string, unknown> = {}
  const exceptions: unknown[] = []
  const statuses: unknown[] = []
  const span = {
    setAttribute(k: string, v: unknown) { attrs[k] = v; return span },
    recordException(e: unknown) { exceptions.push(e) },
    setStatus(s: unknown) { statuses.push(s); return span },
  }
  return { span: span as unknown as Span, attrs, exceptions, statuses }
}

function withFake() {
  const f = fakeSpan()
  const names: string[] = []
  vi.spyOn(tracing, 'enterSpan').mockImplementation(((name: string, cb: (s: Span) => unknown) => {
    names.push(name)
    return cb(f.span)
  }) as typeof tracing.enterSpan)
  return { ...f, names }
}

beforeEach(() => installTracing(tracing))
afterEach(() => {
  vi.restoreAllMocks()
  installTracing(null)
})

describe('withSpan in the Workers runtime', () => {
  it('returns what fn returns, sync and async, with the runtime span', async () => {
    expect(withSpan('test.sync', { 'inhouse.n': 1 }, span => typeof span.setAttribute)).toBe('function')
    await expect(withSpan('test.async', {}, async () => 42)).resolves.toBe(42)
  })

  it('passes a throw and a rejection through unchanged', async () => {
    const boom = new TypeError('secret text')
    expect(() => withSpan('test.throw', {}, () => { throw boom })).toThrow(boom)
    await expect(withSpan('test.reject', {}, async () => { throw boom })).rejects.toBe(boom)
  })
})

describe('withSpan on the span it gets', () => {
  it('names the span and sets every defined attribute, dropping undefined ones', () => {
    const f = withFake()
    withSpan('egress.model', { 'inhouse.turn_id': 't_1', 'inhouse.n': 0, 'inhouse.ok': false, 'inhouse.gone': undefined }, () => null)
    expect(f.names).toEqual(['egress.model'])
    expect(f.attrs).toEqual({ 'inhouse.turn_id': 't_1', 'inhouse.n': 0, 'inhouse.ok': false })
    expect(f.statuses).toEqual([])
  })

  it('marks a throw and a rejection as errors by safe name only, never the message', async () => {
    const f = withFake()
    const err = Object.assign(new Error('Bearer abc.def.ghi'), { code: 'ETIMEDOUT' })
    expect(() => withSpan('a', {}, () => { throw err })).toThrow(err)
    await expect(withSpan('b', {}, () => Promise.reject(new RangeError('code=xyz')))).rejects.toThrow(RangeError)
    expect(f.exceptions).toEqual([{ name: 'Error:ETIMEDOUT' }, { name: 'RangeError' }])
    expect(f.statuses).toEqual([{ code: 'error', message: 'Error:ETIMEDOUT' }, { code: 'error', message: 'RangeError' }])
    expect(JSON.stringify([f.exceptions, f.statuses])).not.toMatch(/Bearer|xyz/)
  })
})

describe('a thenable that is not a Promise (a Durable Object stub\'s RPC answer)', () => {
  /** A thenable of its own, like a stub's `JsRpcPromise`: `then` only, no `catch`, not `instanceof Promise`. */
  const thenable = <T>(settle: (ok: (v: T) => void, fail: (e: unknown) => void) => void) => ({
    then<A, B>(ok?: (v: T) => A, fail?: (e: unknown) => B) {
      return new Promise<T>((res, rej) => settle(res, rej)).then(ok, fail)
    },
  })

  it('its rejection marks the span and passes through unchanged; its value passes through', async () => {
    const f = withFake()
    const boom = new RangeError('stub text')
    await expect(withSpan('rpc.reject', {}, () => thenable<number>((_, fail) => fail(boom)))).rejects.toBe(boom)
    await expect(withSpan('rpc.ok', {}, () => thenable<number>(ok => ok(7)))).resolves.toBe(7)
    expect(f.exceptions).toEqual([{ name: 'RangeError' }])
    expect(f.statuses).toEqual([{ code: 'error', message: 'RangeError' }])
  })
})

describe('before a Worker hands over tracing (plain Node, a module tested on its own)', () => {
  it('runs fn with a span that records nothing, and passes its answer and its throw through', async () => {
    installTracing(null)
    const enter = vi.spyOn(tracing, 'enterSpan')
    expect(withSpan('a', { x: 1 }, span => {
      span.setAttribute('k', 'v')
      markError(span, new Error('e'))
      return span.isTraced
    })).toBe(false)
    await expect(withSpan('b', {}, async () => { throw new RangeError('r') })).rejects.toThrow(RangeError)
    expect(enter).not.toHaveBeenCalled()
  })
})

describe('setAttrs and markError', () => {
  it('markOutcome sets the outcome, and the error status only for a failure', () => {
    const ok = fakeSpan()
    markOutcome(ok.span, 'refused', false)
    expect(ok.attrs).toEqual({ 'inhouse.outcome': 'refused' })
    expect(ok.statuses).toEqual([])
    const bad = fakeSpan()
    markOutcome(bad.span, 'needs_check', true)
    expect(bad.attrs).toEqual({ 'inhouse.outcome': 'needs_check' })
    expect(bad.statuses).toEqual([{ code: 'error', message: 'needs_check' }])
  })

  it('setAttrs skips undefined values', () => {
    const f = fakeSpan()
    setAttrs(f.span, { a: 'x', b: undefined, c: 3 })
    expect(f.attrs).toEqual({ a: 'x', c: 3 })
  })

  it('markError names a thrown non-Error `unknown`', () => {
    const f = fakeSpan()
    markError(f.span, 'a string with a token')
    expect(f.exceptions).toEqual([{ name: 'unknown' }])
    expect(f.statuses).toEqual([{ code: 'error', message: 'unknown' }])
  })
})
