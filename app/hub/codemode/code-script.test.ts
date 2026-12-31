// code_run's Dynamic Worker code. Failure modes:
// - the id depends on anything but the acting person and the code (a run, which tools exist, a time): billed twice, or
//   the cache serves other code;
// - two people, or a person and nobody, get one id for the same code: their runs share a sandbox;
// - the WorkerCode gets network or anything in env, or its wrapper names a tool, a connection or anything per call;
// - the wrapper changes without a version bump (a warm isolate would serve the old wrapper under the same id).
import { createHash } from 'node:crypto'
import fc from 'fast-check'
import { test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { CODE_WRAPPER, CODE_WRAPPER_VERSION, codeScriptId, codeUserModule, codeWorkerCode } from './script'
import { COMPATIBILITY_DATE } from './caps'

const reference = (code: string, person: string | undefined) => `cr1-${createHash('sha256').update(`code_run\n${CODE_WRAPPER_VERSION}\n${person === undefined ? 'null' : JSON.stringify(person)}\n${code}`, 'utf8').digest('hex')}`

const person = fc.option(fc.string({ minLength: 1 }), { nil: undefined })

describe('codeScriptId', () => {
  test.prop([fc.string({ unit: 'binary' }), person])('is the SHA-256 of `code_run`, the version and the code; stable', async (code, as) => {
    expect(await codeScriptId(code, as)).toBe(reference(code, as))
  })

  test.prop([fc.string(), fc.nat(), fc.string({ minLength: 1, maxLength: 1 })])('codes one character apart get two ids', async (code, at, ch) => {
    const i = Math.min(at, code.length)
    expect(await codeScriptId(code.slice(0, i) + ch + code.slice(i), 'm-1')).not.toBe(await codeScriptId(code, 'm-1'))
  })

  it('the same code gets one id per person, and one more for runs with no person', async () => {
    // A member called `null`, and code that begins with a person's line, read as neither no person nor that person.
    const pairs: [code: string, as: string | undefined][] = [
      ['return 1', undefined], ['return 1', 'm-1'], ['return 1', 'm-2'], ['return 1', 'null'],
      ['"m-1"\nreturn 1', undefined], ['return 1', 'm-1"\nreturn 1'],
    ]
    expect(new Set(await Promise.all(pairs.map(([code, as]) => codeScriptId(code, as)))).size).toBe(pairs.length)
  })
})

/** CODE_WRAPPER's text and runtime per version (as script.test.ts PINNED). Add a line when you bump it. */
const PINNED: Record<number, string> = {
  1: 'a7840f526947ab2adc8ec55d62b6c06b6b8d9dc04ff14ebd0f28f3e6d2fc5a6b',
  // The return cap the wrapper checks is 24 KB.
  2: '884641378f9dbcd17ed4a8a6868c5098793e3a627e54861ba86ab2e1780dd6c3',
}

describe('CODE_WRAPPER_VERSION', () => {
  it('pins the wrapper text and compatibility date', () => {
    const hash = createHash('sha256').update(`${COMPATIBILITY_DATE}\n${CODE_WRAPPER}`, 'utf8').digest('hex')
    if (PINNED[CODE_WRAPPER_VERSION] !== hash) {
      throw new Error(`CODE_WRAPPER or COMPATIBILITY_DATE changed: bump CODE_WRAPPER_VERSION and pin its hash (${hash}) in code-script.test.ts`)
    }
  })
})

describe('codeWorkerCode', () => {
  it('has no network, nothing in env, the fixed wrapper and the code as a module', () => {
    const code = 'return tools.shopify.orders_search({ first: 1 })'
    expect(codeWorkerCode(code)).toEqual({
      compatibilityDate: COMPATIBILITY_DATE,
      mainModule: 'script.js',
      modules: { 'script.js': CODE_WRAPPER, 'user.js': codeUserModule(code) },
      globalOutbound: null,
      env: {},
    })
  })

  it('the wrapper names no server, tool or connection: `tools` answers every name through the one binding', () => {
    for (const word of ['shopify', 'slack', 'mcp:', 'orders_search', 'notes']) expect(CODE_WRAPPER).not.toContain(word)
    expect(CODE_WRAPPER).toContain("api.call(server, tool, args === undefined ? {} : args)")
    expect(CODE_WRAPPER).toContain("tool === 'then'")
  })
})
