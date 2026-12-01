// Stage 1 M7-Y (N83): the read-provider lookup's cases (signin/signin.ts `readProviderOf`, H1). It lives in a module that
// imports cloudflare:workers, so the cases run in the `workers` project. A toy connector carries its own provider.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ConnectorModule, McpConnectorModule } from '../registry/registry'
import type { ReadProvider } from '../signin/provider'
import { readProviderOf } from '../signin/signin'
import { PACK_CONNECTORS } from './installed'

const toyProvider: ReadProvider = {
  readConfig: () => null,
  apiVersion: /^2026-01$/,
  checkFields: () => ({ ok: true }),
  requestGrant: async () => ({ ok: false, code: 'credentials_rejected' }),
  sendRead: async () => ({ kind: 'unauthorized' }),
}
const toy = (id: string, provider?: ReadProvider): ConnectorModule => ({
  id,
  accountId: `${id}:store`,
  scopes: { read: ['read_toys'], required: ['read_toys'] },
  tools: [{ name: `${id}_thing`, description: 'x', mode: 'read', input: z.strictObject({}), run: async () => ({ ok: true, value: {} }) }],
  ...(provider ? { provider } : {}),
})
const mcp: McpConnectorModule = {
  kind: 'oauth_mcp', id: 'toymcp', accountId: 'toymcp:workspace', profile: 'generic',
  mcp: { endpoint: 'https://x.test/mcp', resource: 'https://x.test', allowedHosts: ['x.test'] },
  client: 'dynamic', scopes: { base: [], policy: {} }, tools: [], knownWrites: [], configure: () => null,
}

describe('readProviderOf', () => {
  it('finds the one provider: Shopify\'s, with or without the toy (which carries none)', () => {
    const shopify = PACK_CONNECTORS.find(c => c.provider !== undefined)?.provider
    expect(shopify).toBeDefined()
    expect(readProviderOf(PACK_CONNECTORS)).toBe(shopify)
    expect(readProviderOf([...PACK_CONNECTORS, toy('toy'), mcp])).toBe(shopify)
  })

  it('the toy alone, carrying a provider, is the one', () => {
    expect(readProviderOf([toy('toy', toyProvider)])).toBe(toyProvider)
    expect(readProviderOf([toy('toy', toyProvider), toy('toyb', toyProvider)])).toBe(toyProvider)
  })

  it('throws for none, and for more than one distinct provider', () => {
    expect(() => readProviderOf([])).toThrow(/carries 0 read providers, not one/)
    expect(() => readProviderOf([toy('toy'), mcp])).toThrow(/carries 0 read providers/)
    expect(() => readProviderOf([...PACK_CONNECTORS, toy('toy', toyProvider)])).toThrow(/carries 2 read providers, not one/)
  })
})
