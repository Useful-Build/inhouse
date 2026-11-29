// code_run's Dynamic Worker code (Stage 1 M4-K1, N47). Failure modes:
// - the id depends on anything but the code (a scope, which tools exist, a time): billed twice, or the cache serves
//   other code; or it equals a shopify_script_run id for the same code (one id, two wrappers);
// - the WorkerCode gets network or anything in env, or its wrapper names a tool, a connection or anything per call;
// - the wrapper changes without a version bump (a warm isolate would serve the old wrapper under the same id).
import { createHash } from 'node:crypto'
import fc from 'fast-check'
import { test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { CODE_WRAPPER, CODE_WRAPPER_VERSION, codeScriptId, codeUserModule, codeWorkerCode, scriptId } from './script'
import { COMPATIBILITY_DATE } from './caps'

const reference = (code: string) => `cr1-${createHash('sha256').update(`code_run\n${CODE_WRAPPER_VERSION}\n${code}`, 'utf8').digest('hex')}`

describe('codeScriptId', () => {
  test.prop([fc.string({ unit: 'binary' })])('is the SHA-256 of `code_run`, the version and the code; stable; never a shopify_script_run id', async code => {
    expect(await codeScriptId(code)).toBe(reference(code))
    expect(await codeScriptId(code)).toBe(await codeScriptId(code))
    expect((await codeScriptId(code)).slice(4)).not.toBe((await scriptId(code)).slice(4))
  })

  test.prop([fc.string(), fc.nat(), fc.string({ minLength: 1, maxLength: 1 })])('codes one character apart get two ids', async (code, at, ch) => {
    const i = Math.min(at, code.length)
    expect(await codeScriptId(code.slice(0, i) + ch + code.slice(i))).not.toBe(await codeScriptId(code))
  })
})

/** CODE_WRAPPER's text and runtime per version (as script.test.ts PINNED). Add a line when you bump it. */
const PINNED: Record<number, string> = {
  1: 'a7840f526947ab2adc8ec55d62b6c06b6b8d9dc04ff14ebd0f28f3e6d2fc5a6b',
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
    expect(codeUserModule(code)).toBe(`export default async (shop, tools) => {\n${code}\n}\n`)
  })

  test.prop([fc.string()])('the same code gives exactly the same WorkerCode', code => {
    expect(codeWorkerCode(code)).toEqual(codeWorkerCode(code))
  })

  it('the wrapper names no server, tool or connection: `tools` answers every name through the one binding', () => {
    for (const word of ['shopify', 'slack', 'mcp:', 'orders_search', 'notes']) expect(CODE_WRAPPER).not.toContain(word)
    expect(CODE_WRAPPER).toContain("api.call(server, tool, args === undefined ? {} : args)")
    expect(CODE_WRAPPER).toContain("tool === 'then'")
  })
})
