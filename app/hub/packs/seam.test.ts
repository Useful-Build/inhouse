// Stage 1 M7-Y (N83): the hub half of the pack seam, with an inline toy pack that is never installed anywhere. It drives
// the real builders (outbox-entry/pack-writes.ts's `writeHandlerTableOf` and `writeSideTableOf`, the registry's
// `buildRegistry`) with Shopify plus the toy, with the toy alone, and with bad input. The read-provider lookup lives in
// signin/signin.ts, which imports cloudflare:workers, so its cases are in seam.workers.test.ts. No cast on the seam.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { operationsOf, CORE_OPERATIONS } from '../../shared/packs/installed.ts'
import { ECOMMERCE_SHOPIFY } from '../../shared/packs/ecommerce-shopify/pack.ts'
import {
  PACK_WRITE_KEYS, writeHandlerTableOf, writeSideForAccount, writeSideForKey, writeSideTableOf,
  type PackWriteHandler, type PackWriteHandlers, type PackWriteSide, type PackWriteKey,
} from '../outbox-entry/pack-writes'
import { buildRegistry, type ConnectorModule } from '../registry/registry'
import { PACK_CONNECTORS, CODE_MODE_HOST } from './installed'
import { SHOPIFY_WRITE_HANDLERS, shopifyWriteSide } from './ecommerce-shopify/write/hooks'
import { WRITE_HANDLERS, WRITE_SIDES, writeSideFor, writeSideOfAccount } from './writes'

type ToyKey = PackWriteKey | 'toy.thing.do'
const TOY_KEY = 'toy.thing.do' as const

const toyHandler: PackWriteHandler<typeof TOY_KEY> = { key: TOY_KEY, run: () => Promise.reject(new Error('the toy handler is never run')) }
const toyHandlers: PackWriteHandlers<ToyKey> = { [TOY_KEY]: toyHandler }
const mislabelled: PackWriteHandlers<string> = { [TOY_KEY]: { key: 'shopify.refund.create', run: toyHandler.run } }
const toySide: PackWriteSide = {
  connectorId: 'toy',
  accountId: 'toy:write',
  shopOf: () => null,
  writeSignIn: () => { throw new Error('the toy write app is never reached') },
}
const toyTool = {
  name: 'toy_thing',
  description: 'Reads a toy thing.',
  mode: 'read' as const,
  input: z.strictObject({}),
  run: async () => ({ ok: true as const, value: {} }),
}
const toyConnector: ConnectorModule = {
  id: 'toy',
  accountId: 'toy:store',
  scopes: { read: ['read_toys'], required: ['read_toys'] },
  tools: [toyTool],
}

const KEYS_WITH_TOY: readonly ToyKey[] = [...PACK_WRITE_KEYS, TOY_KEY]

describe('the write handler table with a toy pack', () => {
  it('Shopify plus the toy: the toy has its handler and every Shopify handler is unchanged', () => {
    const table = writeHandlerTableOf(KEYS_WITH_TOY, [SHOPIFY_WRITE_HANDLERS, toyHandlers])
    expect(Object.keys(table)).toEqual(KEYS_WITH_TOY)
    expect(table[TOY_KEY]).toBe(toyHandler)
    for (const k of PACK_WRITE_KEYS) expect(table[k], k).toBe(WRITE_HANDLERS[k])
  })

  it('the toy alone builds', () => {
    expect(Object.keys(writeHandlerTableOf([TOY_KEY], [toyHandlers]))).toEqual([TOY_KEY])
    expect(Object.keys(writeHandlerTableOf([], []))).toEqual([])
  })

  it('refuses a key with no handler, a handler for no key, a mislabelled handler and a key two packs list', () => {
    expect(() => writeHandlerTableOf(KEYS_WITH_TOY, [SHOPIFY_WRITE_HANDLERS])).toThrow(/toy\.thing\.do has no handler/)
    expect(() => writeHandlerTableOf(PACK_WRITE_KEYS, [SHOPIFY_WRITE_HANDLERS, toyHandlers])).toThrow(/toy\.thing\.do has a handler but is no pack write key/)
    expect(() => writeHandlerTableOf<string>(KEYS_WITH_TOY, [SHOPIFY_WRITE_HANDLERS, mislabelled])).toThrow(/listed under toy\.thing\.do is shopify\.refund\.create's/)
    expect(() => writeHandlerTableOf(KEYS_WITH_TOY, [SHOPIFY_WRITE_HANDLERS, toyHandlers, toyHandlers])).toThrow(/toy\.thing\.do has two handlers/)
    expect(() => writeHandlerTableOf(PACK_WRITE_KEYS, [SHOPIFY_WRITE_HANDLERS, SHOPIFY_WRITE_HANDLERS])).toThrow(/has two handlers/)
  })

  it('refuses a core key as a pack write key', () => {
    expect(PACK_WRITE_KEYS).not.toContain('slack.channel.post')
    expect(PACK_WRITE_KEYS).not.toContain('mcp.tool.call')
    expect(() => writeHandlerTableOf(PACK_WRITE_KEYS, [{ ...SHOPIFY_WRITE_HANDLERS, ...{ 'slack.channel.post': { key: 'slack.channel.post', run: toyHandler.run } } }])).toThrow(/slack\.channel\.post has a handler but is no pack write key/)
  })
})

describe('the write side table with a toy pack', () => {
  it('Shopify plus the toy: each key finds its side, the toy\'s and Shopify\'s alike', () => {
    const sides = writeSideTableOf(KEYS_WITH_TOY, [shopifyWriteSide, toySide])
    expect([...sides.keys()]).toEqual(['shopify', 'toy'])
    expect(writeSideForKey(sides, TOY_KEY)).toBe(toySide)
    expect(writeSideForAccount(sides, 'toy:write')).toBe(toySide)
    for (const k of PACK_WRITE_KEYS) expect(writeSideForKey(sides, k), k).toBe(shopifyWriteSide)
    expect(writeSideForAccount(sides, shopifyWriteSide.accountId)).toBe(shopifyWriteSide)
  })

  it('the toy alone builds', () => {
    expect([...writeSideTableOf([TOY_KEY], [toySide]).keys()]).toEqual(['toy'])
    expect([...writeSideTableOf([], []).keys()]).toEqual([])
  })

  it('refuses a key with no side, two sides for a connector and two sides for an account', () => {
    expect(() => writeSideTableOf(KEYS_WITH_TOY, [shopifyWriteSide])).toThrow(/no write side for toy\.thing\.do/)
    expect(() => writeSideTableOf([], [toySide, { ...toySide, accountId: 'toy:other' }])).toThrow(/two write sides for toy/)
    expect(() => writeSideTableOf([], [toySide, { ...toySide, connectorId: 'toy2' }])).toThrow(/two write sides for toy:write/)
  })

  it('the lookups throw for a key or an account no side names (the throw branches H1 added)', () => {
    const sides = writeSideTableOf([], [toySide])
    expect(() => writeSideForKey(sides, 'shopify.refund.create')).toThrow(/no write side for shopify\.refund\.create/)
    expect(() => writeSideForKey(sides, 'toyish.thing.do')).toThrow(/no write side for toyish\.thing\.do/)
    expect(() => writeSideForAccount(sides, 'shopify:write')).toThrow(/no write side for shopify:write/)
    expect(() => writeSideFor('toy.thing.do')).toThrow(/no write side for toy\.thing\.do/)
    expect(() => writeSideOfAccount('toy:write')).toThrow(/no write side for toy:write/)
  })

  it('the installed registry holds exactly the Shopify side, found by key and by account', () => {
    expect([...WRITE_SIDES.keys()]).toEqual(['shopify'])
    for (const k of PACK_WRITE_KEYS) expect(writeSideFor(k), k).toBe(shopifyWriteSide)
    expect(writeSideOfAccount(shopifyWriteSide.accountId)).toBe(shopifyWriteSide)
  })
})

describe('the connector registry with a toy pack', () => {
  it('Shopify plus the toy: the toy\'s tool is listed beside every Shopify tool, unchanged', () => {
    const real = buildRegistry(PACK_CONNECTORS)
    const both = buildRegistry([...PACK_CONNECTORS, toyConnector])
    expect([...both.tools.keys()]).toEqual([...real.tools.keys(), 'toy_thing'])
    expect(both.tools.get('toy_thing')?.connector).toBe(toyConnector)
    for (const [name, tool] of real.tools) expect(both.tools.get(name)?.description, name).toBe(tool.description)
  })

  it('the toy alone builds', () => {
    expect([...buildRegistry([toyConnector]).tools.keys()]).toEqual(['toy_thing'])
  })

  it('refuses a duplicate tool name, a non-read scope and a repeated account with other scopes', () => {
    expect(() => buildRegistry([toyConnector, { ...toyConnector, id: 'toyb', accountId: 'toyb:store' }])).toThrow(/duplicate tool name "toy_thing"/)
    expect(() => buildRegistry([{ ...toyConnector, scopes: { read: ['write_toys'], required: [] } }])).toThrow(/isn't read_\*/)
    expect(() => buildRegistry([toyConnector, { ...toyConnector, id: 'toyb', tools: [], scopes: { read: ['read_other'], required: [] } }])).toThrow(/disagree on the scopes/)
  })

  it('the installed list holds Shopify, and code mode\'s host is one of its connectors', () => {
    expect(PACK_CONNECTORS.map(c => c.id)).toEqual(['shopify'])
    expect(PACK_CONNECTORS).toContain(CODE_MODE_HOST)
  })
})

describe('the data half agrees with the hub\'s write keys', () => {
  it('every pack write key is one of Shopify\'s declared keys, and none is a core key', () => {
    const data = operationsOf(CORE_OPERATIONS, [ECOMMERCE_SHOPIFY]).map(o => o.key)
    expect([...PACK_WRITE_KEYS].sort()).toEqual(ECOMMERCE_SHOPIFY.operations.map(o => o.key).sort())
    for (const k of PACK_WRITE_KEYS) expect(data).toContain(k)
  })
})
