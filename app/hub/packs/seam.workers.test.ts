// The read-provider lookup's cases (signin/signin.ts `readProviderOf`, H1). It lives in a module that
// imports cloudflare:workers, so the cases run in the `workers` project. A toy connector carries its own provider.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ConnectorModule } from '../registry/registry'
import type { ReadProvider } from '../signin/provider'
import { readProviderOf } from '../signin/signin'
import { PACK_CONNECTORS } from './installed'

const toyProvider: ReadProvider = {
  readConfig: () => null,
  apiVersion: /^2026-01$/,
  checkFields: () => ({ ok: true }),
  prepareRead: (document, variables) => ({ document, variables }),
  requestGrant: async () => ({ ok: false, code: 'credentials_rejected' }),
  sendRead: async () => ({ kind: 'unauthorized' }),
  cardStockRead: () => ({ document: '', variables: {}, apiVersion: '2026-01' }),
  readCardStock: () => null,
  protectedRead: () => ({ ok: false, why: 'unknown' }),
}
const toy = (id: string, provider?: ReadProvider): ConnectorModule => ({
  id,
  accountId: `${id}:store`,
  scopes: { read: ['read_toys'], required: ['read_toys'] },
  tools: [{ name: `${id}_thing`, description: 'x', mode: 'read', input: z.strictObject({}), run: async () => ({ ok: true, value: {} }) }],
  ...(provider ? { provider } : {}),
})
describe('readProviderOf', () => {
  it('finds the one provider: Shopify\'s, with or without the toy (which carries none)', () => {
    const shopify = PACK_CONNECTORS.find(c => c.provider !== undefined)?.provider
    expect(shopify).toBeDefined()
    expect(readProviderOf(PACK_CONNECTORS)).toBe(shopify)
    expect(readProviderOf([...PACK_CONNECTORS, toy('toy'), toy('toyb')])).toBe(shopify)
  })

  it('the toy alone, carrying a provider, is the one', () => {
    expect(readProviderOf([toy('toy', toyProvider)])).toBe(toyProvider)
    expect(readProviderOf([toy('toy', toyProvider), toy('toyb', toyProvider)])).toBe(toyProvider)
  })

  it('throws for none, and for more than one distinct provider', () => {
    expect(() => readProviderOf([])).toThrow(/carries 0 read providers, not one/)
    expect(() => readProviderOf([toy('toy'), toy('toyb')])).toThrow(/carries 0 read providers/)
    expect(() => readProviderOf([...PACK_CONNECTORS, toy('toy', toyProvider)])).toThrow(/carries 2 read providers, not one/)
  })
})
