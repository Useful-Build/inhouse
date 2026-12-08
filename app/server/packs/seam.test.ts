// The server half of the pack seam, with an inline toy pack that is never installed anywhere. It
// drives the real builders: `operationTableOf` (outbox/operations/index.ts) and `routineTablesOf` (routines/results.ts),
// with Shopify plus the toy, with the toy alone, and with bad input. No cast on the seam under test.
import { describe, expect, it } from 'vitest'
import { CEILING_OPERATIONS, CORE_OPERATIONS, operationsOf, WRITE_OPERATIONS } from '../../shared/packs/installed.ts'
import { ECOMMERCE_SHOPIFY } from '../../shared/packs/ecommerce-shopify/pack.ts'
import type { PackData } from '../../shared/packs/types.ts'
import { OPERATIONS, operationTableOf } from '../outbox/operations/index.ts'
import { routineTablesOf, type PackRoutine } from '../routines/results.ts'
import { PACK_OPERATIONS } from './operations.ts'
import { PACK_ROUTINES } from './routines.ts'
import { PACK_SIGNALS } from './signals.ts'
import * as webhooks from './webhooks.ts'
import { privacyRequestStore } from './stores.ts'

const TOY = {
  id: 'toy-pack',
  connectors: ['toy'],
  reads: [],
  operations: [{ key: 'toy.thing.do', order: 100, title: 'Do a toy thing', toolLabel: 'Toy', limits: { perDay: false, batch: false, money: false } }],
} as const satisfies PackData

/**
 * The toy's entry: only what the builder reads (`key`), plus the words the real entries carry. It is not a full
 * `OperationEntry`: a second real pack must also extend the core's connector union (`OperationConnector`, N84) and the
 * account lists, which stay in the core on purpose.
 */
const toyEntry = { key: 'toy.thing.do', promptWords: 'do a toy thing', pageLine: 'Toy things' } as const

const toyRoutine: PackRoutine = {
  promptRef: 'toy-check',
  kind: 'toy_check',
  prompt: 'Check the toy.',
  description: 'Checks the toy.',
  handler: { run: async () => ({ statements: [], summary: null }) },
}

const coreEntries = WRITE_OPERATIONS.filter(k => CORE_OPERATIONS.some(c => c.key === k)).map(k => OPERATIONS[k])

describe('the operation table with a toy pack', () => {
  it('Shopify plus the toy: the toy has its entry, every Shopify entry is the same object', () => {
    const keys = operationsOf(CORE_OPERATIONS, [ECOMMERCE_SHOPIFY, TOY]).map(o => o.key)
    const table = operationTableOf(keys, [...coreEntries, ...PACK_OPERATIONS, toyEntry])
    expect(Object.keys(table)).toEqual([...CEILING_OPERATIONS, 'toy.thing.do'])
    expect(table['toy.thing.do']).toBe(toyEntry)
    for (const k of CEILING_OPERATIONS) expect(table[k], k).toBe(OPERATIONS[k])
  })

  it('the toy alone: the table builds from its own key and entry', () => {
    const table = operationTableOf(['toy.thing.do'], [toyEntry])
    expect(Object.keys(table)).toEqual(['toy.thing.do'])
    expect(table['toy.thing.do'].promptWords).toBe('do a toy thing')
  })

  it('refuses a key with no entry, an entry with no key, and two entries for one key', () => {
    expect(() => operationTableOf(['toy.thing.do', 'toy.other.do'], [toyEntry])).toThrow(/toy\.other\.do has no entry/)
    expect(() => operationTableOf<string, { key: string }>(['toy.thing.do'], [toyEntry, { ...toyEntry, key: 'toy.stray.do' }])).toThrow(/toy\.stray\.do has an entry but no key/)
    expect(() => operationTableOf(['toy.thing.do'], [toyEntry, toyEntry])).toThrow(/toy\.thing\.do has two entries/)
  })

  it('refuses a key listed twice', () => {
    expect(() => operationTableOf(['toy.thing.do', 'toy.thing.do'], [toyEntry])).toThrow(/key toy\.thing\.do is listed twice/)
  })

  it('refuses a key that is in the list but an entry named under another key (swapped entries)', () => {
    expect(() => operationTableOf<string, { key: string }>(['toy.a.do'], [{ key: 'toy.b.do' }])).toThrow(/toy\.b\.do has an entry but no key/)
  })
})

describe('the routine tables with a toy pack', () => {
  it('Shopify plus the toy: the toy joins, Shopify keeps its prompt, description and handler', () => {
    const real = routineTablesOf(PACK_ROUTINES)
    const both = routineTablesOf([...PACK_ROUTINES, toyRoutine])
    expect(Object.keys(both.prompts)).toEqual([...Object.keys(real.prompts), 'toy-check'])
    expect(both.prompts['toy-check']).toBe('Check the toy.')
    expect(both.descriptions['toy-check']).toBe('Checks the toy.')
    expect(both.handlers['toy_check']).toBe(toyRoutine.handler)
    for (const r of PACK_ROUTINES) {
      expect(both.prompts[r.promptRef]).toBe(r.prompt)
      expect(both.descriptions[r.promptRef]).toBe(r.description)
      expect(both.handlers[r.kind]).toBe(r.handler)
    }
  })

  it('the toy alone, and no pack at all, build', () => {
    expect(Object.keys(routineTablesOf([toyRoutine]).handlers)).toEqual(['toy_check'])
    expect(routineTablesOf([])).toEqual({ prompts: {}, descriptions: {}, handlers: {} })
  })

  it('refuses a repeated prompt_ref and a repeated kind', () => {
    expect(() => routineTablesOf([toyRoutine, { ...toyRoutine, kind: 'other' }])).toThrow(/toy-check is listed twice/)
    expect(() => routineTablesOf([toyRoutine, { ...toyRoutine, promptRef: 'other' }])).toThrow(/kind toy_check is listed twice/)
    expect(() => routineTablesOf([...PACK_ROUTINES, ...PACK_ROUTINES])).toThrow(/is listed twice/)
  })
})

describe('the other server registries', () => {
  it('list what Shopify supplies: the privacy webhook handlers, store and signals', () => {
    for (const name of ['customersDataRequest', 'customersRedact', 'shopRedact', 'closePrivacyRequest'] as const) expect(typeof webhooks[name], name).toBe('function')
    expect(typeof privacyRequestStore).toBe('function')
    expect(PACK_SIGNALS.length).toBeGreaterThan(0)
    expect(PACK_OPERATIONS.map(o => o.key).sort()).toEqual(ECOMMERCE_SHOPIFY.operations.map(o => o.key).sort())
  })
})
