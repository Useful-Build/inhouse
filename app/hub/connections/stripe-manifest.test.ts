// Stripe's review (connectors/mcp/manifests/stripe.ts): its generic GET is a read, and the one secret a GET can return,
// an Issuing card's full number and CVC, is refused before the call leaves (`refusedExpands`, index.ts `expandRefusal`),
// wherever the call names the expand.
import { describe, expect, it } from 'vitest'
import { expandRefusal } from '../connectors/mcp/manifests/index'
import { STRIPE_MANIFEST } from '../connectors/mcp/manifests/stripe'
import type { McpManifest } from '../connectors/mcp/manifests/types'

const read = (args: Record<string, unknown>) => expandRefusal(STRIPE_MANIFEST, 'stripe_api_read', args)

describe("Stripe's generic read", () => {
  it('is a read, and so is listing the accounts the sign-in reaches', () => {
    expect(STRIPE_MANIFEST.tools.stripe_api_read).toBe('read')
    expect(STRIPE_MANIFEST.tools.stripe_list_available_accounts_or_orgs).toBe('read')
    expect(STRIPE_MANIFEST.tools.stripe_api_write).toBe('destructive')
  })

  it('refuses a call that expands a card number or CVC, however it names the expand', () => {
    expect(read({ method: 'GetIssuingCardsCard', params: { card: 'ic_1', expand: ['number'] } })).toBe('expand number')
    expect(read({ params: { expand: ['cardholder', 'cvc'] } })).toBe('expand cvc')
    expect(read({ expand: 'number,cardholder' })).toBe('expand number')
    expect(read({ query: { 'expand[]': 'CVC' } })).toBe('expand cvc')
    expect(read({ query: { 'expand[0]': ' data.number ' } })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?expand[]=number' })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?limit=1&expand%5B%5D=cvc' })).toBe('expand cvc')
    expect(read({ url: 'v1/issuing/cards/ic_1?expand=number%2Ccardholder' })).toBe('expand number')
    expect(read({ a: [{ b: { Expand: [['data.cvc']] } }] })).toBe('expand cvc')
  })

  it('refuses the shapes a server might decode or parse before Stripe reads them', () => {
    // Percent-encoded letters or brackets in the name, double encoding, `+` for a space, `;` between parameters.
    expect(read({ path: '/v1/issuing/cards/ic_1?%65xpand[]=number' })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?exp%61nd%5B%5D=cvc' })).toBe('expand cvc')
    expect(read({ path: '/v1/issuing/cards/ic_1?expand[%5D=number' })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?expand%255B%255D=number' })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?limit=1;expand[]=cvc' })).toBe('expand cvc')
    expect(read({ body: 'card=ic_1&expand[]=data+.number' })).toBe('expand number')
    // An encoded key, JSON inside a string, a name/value pair and a pair list.
    expect(read({ query: { 'expand%5B%5D': 'number' } })).toBe('expand number')
    expect(read({ params: '{"card":"ic_1","expand":["number"]}' })).toBe('expand number')
    expect(read({ expand: '["cvc"]' })).toBe('expand cvc')
    expect(read({ params: [{ name: 'expand[]', value: 'number' }] })).toBe('expand number')
    expect(read({ params: [['expand[]', 'cvc']] })).toBe('expand cvc')
    expect(read({ params: '"{\\"expand\\":[\\"number\\"]}"' })).toBe('expand number')
  })

  it('refuses more encodings and pair shapes, and the other fields that hold a secret or an ID', () => {
    expect(read({ path: '/v1/issuing/cards/ic_1?expand%5B]=number' })).toBe('expand number')
    expect(read({ params: { expand: 'cardholder%2Cnumber' } })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?expand=foo%2,num%62er' })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?expand[]=num%2562er' })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?expand=cardholder, number' })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?expand=+number' })).toBe('expand number')
    expect(read({ query: '{"raw":"expand[]=number"}' })).toBe('expand number')
    expect(read({ params: [{ name: 'expand', value: 'number' }] })).toBe('expand number')
    expect(read({ path: '/v1/apps/' + 'secrets/find?name=k&scope[type]=account&expand[]=payload' })).toBe('expand payload')
    expect(read({ path: '/v1/identity/verification_sessions/vs_1', params: { expand: ['verified_outputs.id_number'] } })).toBe('expand id_number')
    expect(read({ params: { expand: ['verified_outputs'] } })).toBe('expand verified_outputs')
  })

  it('reads JSON inside a string as sent and at each decoding, refuses a string that never settles, and any `expand[...]` name', () => {
    expect(read({ params: '{"expand":["number"],"amount":1e+2}' })).toBe('expand number')
    expect(read({ params: '{"x":"%22","expand":["cvc"]}' })).toBe('expand cvc')
    expect(read({ params: '{"x":"a%0Ab","expand":["number"]}' })).toBe('expand number')
    expect(read({ params: '{"x":"%5C","expand":["number"]}' })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?expand[a]=number' })).toBe('expand number')
    expect(read({ query: { 'expand[a]': 'cvc' } })).toBe('expand cvc')
    let nested = 'x'
    for (let i = 0; i < 12; i++) nested = encodeURIComponent('%' + nested)
    expect(read({ q: nested })).toBe('expand')
  })

  it('reads an expand name or parameter as sent and at each decoding too', () => {
    expect(read({ path: '/v1/issuing/cards/ic_1?expand[%5D]=number' })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?expand[%255D]=number' })).toBe('expand number')
    expect(read({ path: '/v1/issuing/cards/ic_1?expand[a%5Db]=cvc' })).toBe('expand cvc')
    expect(read({ query: { 'expand[%5D]': 'number' } })).toBe('expand number')
    expect(read({ query: { 'expand[%255D]': 'cvc' } })).toBe('expand cvc')
  })

  it('refuses a call whose arguments take too many reads to check, in milliseconds', () => {
    // JSON inside JSON inside a string, each level encoded again, read at every decoding: bounded, whatever it holds.
    let nest = 'x'
    for (let i = 0; i < 6; i++) nest = encodeURIComponent(JSON.stringify({ a: nest, b: nest, c: nest }))
    const started = performance.now()
    expect([null, 'expand']).toContain(read({ params: nest }))
    expect(performance.now() - started).toBeLessThan(1000)
    expect(read({ items: Array.from({ length: 5000 }, (_, i) => `item ${i}`) })).toBe('expand')
    expect(read({ items: Array.from({ length: 500 }, (_, i) => `item ${i}`) })).toBeNull()
  })

  it('reads a tool name only as its own: no inherited name like `constructor` is a refused tool', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) expect(expandRefusal(STRIPE_MANIFEST, name, { expand: ['number'] }), name).toBeNull()
  })

  it('lets every other read through: other expands, and "number" or "cvc" anywhere but an expand', () => {
    expect(read({})).toBeNull()
    expect(read({ method: 'GetIssuingCardsCard', params: { card: 'ic_1', expand: ['cardholder', 'replaced_by'] } })).toBeNull()
    expect(read({ path: '/v1/charges?limit=10', params: { description: 'number cvc', number: 'cvc' } })).toBeNull()
    expect(read({ path: '/v1/invoices/search', params: { query: "number:'INV-1'", expand: ['data.customer'] } })).toBeNull()
    expect(read({ path: '/v1/invoices?expand[]=data.customer', expanded: ['number'] })).toBeNull()
    expect(read({ expand: ['phone_number_details'] })).toBeNull()
  })

  it('refuses arguments nested too deep to read, never reading them part way', () => {
    let deep: unknown = { expand: ['number'] }
    for (let i = 0; i < 20; i++) deep = { x: deep }
    expect(read(deep as Record<string, unknown>)).toBe('expand')
    let shallow: unknown = { ok: 'yes' }
    for (let i = 0; i < 10; i++) shallow = { x: shallow }
    expect(read(shallow as Record<string, unknown>)).toBeNull()
  })

  it('holds only the tool its manifest names, and nothing for a manifest that names none', () => {
    expect(expandRefusal(STRIPE_MANIFEST, 'stripe_api_search', { expand: ['number'] })).toBeNull()
    const none: McpManifest = { endpoint: 'https://mcp.example.com/', settings: {}, tools: {} }
    expect(expandRefusal(none, 'stripe_api_read', { expand: ['number'] })).toBeNull()
    expect(expandRefusal(null, 'stripe_api_read', { expand: ['number'] })).toBeNull()
  })
})
