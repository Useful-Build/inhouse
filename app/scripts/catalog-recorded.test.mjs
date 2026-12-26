// The catalog's word against a server's own public metadata as last read, where the two have differed before: the nightly
// check fails on any difference, so an entry that drifts from what was read here would fail it.
import { expect, it } from 'vitest'
import { catalogEntry } from '../shared/catalog.ts'
import { checkEntry } from './catalog-metadata.mjs'

it("PayPal's entry matches its public metadata: it takes our ID page and registration", async () => {
  const docs = {
    'https://mcp.paypal.com/.well-known/oauth-protected-resource/mcp': {
      resource: 'https://mcp.paypal.com/mcp', authorization_servers: ['https://mcp.paypal.com'],
    },
    'https://mcp.paypal.com/.well-known/oauth-authorization-server': {
      issuer: 'https://mcp.paypal.com', authorization_endpoint: 'https://mcp.paypal.com/authorize', token_endpoint: 'https://mcp.paypal.com/token',
      registration_endpoint: 'https://mcp.paypal.com/register', code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true,
    },
  }
  const get = async address => (Object.hasOwn(docs, address) ? { status: 200, body: docs[address] } : { status: 404, body: null })
  expect(await checkEntry(catalogEntry('paypal'), get)).toEqual([])
})

it("Customer.io's entry matches its public metadata: it takes our ID page and registration", async () => {
  const docs = {
    'https://mcp.customer.io/.well-known/oauth-protected-resource/mcp': {
      resource: 'https://mcp.customer.io/mcp', authorization_servers: ['https://mcp.customer.io'],
    },
    'https://mcp.customer.io/.well-known/oauth-authorization-server': {
      issuer: 'https://mcp.customer.io', authorization_endpoint: 'https://mcp.customer.io/oauth2/authorize', token_endpoint: 'https://mcp.customer.io/oauth2/token',
      registration_endpoint: 'https://mcp.customer.io/oauth2/register', code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true,
    },
  }
  const get = async address => (Object.hasOwn(docs, address) ? { status: 200, body: docs[address] } : { status: 404, body: null })
  expect(await checkEntry(catalogEntry('customerio'), get)).toEqual([])
})
