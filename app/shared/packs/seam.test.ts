// Stage 1 M7-Y (N83): the data half of the pack seam, with an inline toy pack that is never installed anywhere. Each
// case calls the real builder (`operationsOf`) with Shopify plus the toy, with the toy alone, and with bad packs.
// The toy is typed `satisfies PackData` and handed to the builder with no cast.
import { describe, expect, it } from 'vitest'
import { ECOMMERCE_SHOPIFY } from './ecommerce-shopify/pack.ts'
import { CEILING_OPERATIONS, CORE_OPERATIONS, operationData, operationsOf, PACKS, WRITE_OPERATIONS } from './installed.ts'
import type { OperationData, PackData } from './types.ts'

const op = (key: string, order: number): OperationData => ({ key, order, title: `Toy ${key}`, toolLabel: 'Toy', limits: { perDay: true, batch: false, money: false } })

const TOY = {
  id: 'toy-pack',
  connectors: ['toy'],
  reads: [],
  operations: [op('toy.thing.do', 100)],
} as const satisfies PackData

const keysOf = (all: readonly OperationData[]) => all.map(o => o.key)

describe('the data seam with a toy pack', () => {
  it('Shopify plus the toy: the toy joins in order, every Shopify and core value is unchanged', () => {
    const all = operationsOf(CORE_OPERATIONS, [ECOMMERCE_SHOPIFY, TOY])
    expect(keysOf(all)).toEqual([...CEILING_OPERATIONS, 'toy.thing.do'])
    expect(all.at(-1)).toEqual(TOY.operations[0])
    for (const o of [...CORE_OPERATIONS, ...ECOMMERCE_SHOPIFY.operations]) {
      expect(all.find(a => a.key === o.key), o.key).toEqual(o)
      expect(operationData(o.key), o.key).toEqual(o)
    }
  })

  it('the toy alone builds: no builder needs Shopify', () => {
    expect(keysOf(operationsOf(CORE_OPERATIONS, [TOY]))).toEqual(['slack.channel.post', 'toy.thing.do'])
    expect(keysOf(operationsOf([], [TOY]))).toEqual(['toy.thing.do'])
    expect(keysOf(operationsOf(CORE_OPERATIONS, []))).toEqual(['slack.channel.post'])
  })

  it('the installed packs are the ones the product ships: Shopify, never the toy', () => {
    expect(PACKS.map(p => p.id)).toEqual(['ecommerce-shopify'])
    expect(WRITE_OPERATIONS).not.toContain('toy.thing.do')
  })

  it('sorts by order, wherever a pack lists its operations', () => {
    const early: PackData = { id: 'early', connectors: ['toy'], reads: [], operations: [op('toy.b.do', 5), op('toy.a.do', 0)] }
    expect(keysOf(operationsOf(CORE_OPERATIONS, [early]))).toEqual(['toy.a.do', 'slack.channel.post', 'toy.b.do'])
  })
})

describe('the data seam refuses a bad pack', () => {
  const build = (...packs: PackData[]) => () => operationsOf(CORE_OPERATIONS, packs)

  it('a duplicate order, against the core and against another pack', () => {
    expect(build({ id: 'p', connectors: ['toy'], reads: [], operations: [op('toy.a.do', 2)] })).toThrow(/slack\.channel\.post and toy\.a\.do share order 2/)
    expect(build(ECOMMERCE_SHOPIFY, { id: 'p', connectors: ['toy'], reads: [], operations: [op('toy.a.do', 5)] })).toThrow(/share order 5/)
    expect(build({ id: 'p', connectors: ['toy'], reads: [], operations: [op('toy.a.do', 100), op('toy.b.do', 100)] })).toThrow(/toy\.a\.do and toy\.b\.do share order 100/)
  })

  it('a key outside the pack\'s own connector prefix', () => {
    expect(build({ id: 'p', connectors: ['toy'], reads: [], operations: [op('other.a.do', 100)] })).toThrow(/other\.a\.do doesn't start with one of its connectors \(toy\)/)
    expect(build({ id: 'p', connectors: ['toy'], reads: [], operations: [op('toyish.a.do', 100)] })).toThrow(/doesn't start with one of its connectors/)
    expect(build({ id: 'p', connectors: ['toy'], reads: [], operations: [op('shopify.order.tag_add', 100)] })).toThrow(/doesn't start with one of its connectors/)
  })

  it('a key equal to a core key', () => {
    expect(build({ id: 'p', connectors: ['toy'], reads: [], operations: [op('slack.channel.post', 100)] })).toThrow(/slack\.channel\.post is a core operation/)
  })

  it('a pack that claims a core connector id (#855 Low)', () => {
    expect(build({ id: 'p', connectors: ['slack'], reads: [], operations: [op('slack.other.do', 100)] })).toThrow(/pack p: slack is a core connector/)
    expect(build({ id: 'p', connectors: ['toy', 'mcp'], reads: [], operations: [op('toy.a.do', 100)] })).toThrow(/mcp is a core connector/)
  })

  it('a dotted connector id (the hub refuses one too, so no core or other id hides behind a dot) and an id another pack claims', () => {
    expect(build({ id: 'p', connectors: ['slack.extra'], reads: [], operations: [op('slack.extra.do', 100)] })).toThrow(/connector id slack\.extra has a dot/)
    expect(build({ id: 'p', connectors: ['shopify.extra'], reads: [], operations: [op('shopify.extra.do', 100)] })).toThrow(/connector id shopify\.extra has a dot/)
    expect(build(TOY, { id: 'q', connectors: ['toy'], reads: [], operations: [op('toy.other.do', 101)] })).toThrow(/pack q: connector toy is already claimed by pack toy-pack/)
    expect(build(ECOMMERCE_SHOPIFY, { id: 'q', connectors: ['shopify'], reads: [], operations: [op('shopify.other.do', 101)] })).toThrow(/already claimed by pack ecommerce-shopify/)
  })

  it('a key listed twice within a pack (across two packs the connector claim refuses it first)', () => {
    expect(build({ id: 'p', connectors: ['toy'], reads: [], operations: [op('toy.a.do', 100), op('toy.a.do', 101)] })).toThrow(/toy\.a\.do is listed twice/)
  })

  it('a duplicate in the core list itself', () => {
    expect(() => operationsOf([...CORE_OPERATIONS, CORE_OPERATIONS[0]], [])).toThrow(/is listed twice/)
  })
})
