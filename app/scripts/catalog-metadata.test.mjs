// The nightly catalog metadata check against literal metadata documents, no network. Ways it could go wrong: a moved
// login server, address, registration or PKCE list passing; Airtable's pathless resource or Stripe's slashless one failing
// when they still match; a document from a redirect or an error answer being read.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CATALOG, catalogEntry } from '../shared/catalog.ts'
import { checkCatalog, checkEntry, getJson, issuerAddresses, resourceAddresses } from './catalog-metadata.mjs'

afterEach(() => vi.unstubAllGlobals())

/** A fake GET over a map of address to body; any other address answers 404. */
const server = (docs) => async (address) => (Object.hasOwn(docs, address) ? { status: 200, body: docs[address] } : { status: 404, body: null })

/** The documents a catalog entry's servers publish today, as the catalog recorded them. */
function liveDocs(e, over = {}) {
  const prm = { resource: e.resource ?? e.endpoint, authorization_servers: [e.signIn.issuer], ...over.prm }
  const as = {
    issuer: e.signIn.issuer,
    authorization_endpoint: e.signIn.authorize,
    token_endpoint: e.signIn.token,
    ...(e.signIn.registration === null ? {} : { registration_endpoint: e.signIn.registration }),
    code_challenge_methods_supported: ['S256'],
    ...(e.client === 'dcr' ? {} : { client_id_metadata_document_supported: true }),
    ...over.as,
  }
  for (const k of Object.keys(as)) if (as[k] === undefined) delete as[k]
  return { [resourceAddresses(e.endpoint)[0]]: prm, [issuerAddresses(e.signIn.issuer)[0]]: as }
}

const entry = (k) => catalogEntry(k)

describe('the catalog metadata check', () => {
  it('passes every entry whose metadata still says what the catalog recorded', async () => {
    const docs = Object.assign({}, ...CATALOG.map(e => liveDocs(e)))
    const results = await checkCatalog(CATALOG, server(docs))
    expect(results.filter(r => r.problems.length > 0)).toEqual([])
    expect(results.map(r => r.key)).toEqual(CATALOG.map(e => e.key))
  })

  it('reads the addresses in the hub\'s order: path-inserted resource and issuer documents first', () => {
    expect(resourceAddresses('https://mcp.airtable.com/mcp')).toEqual(['https://mcp.airtable.com/.well-known/oauth-protected-resource/mcp', 'https://mcp.airtable.com/.well-known/oauth-protected-resource'])
    expect(resourceAddresses('https://mcp.stripe.com/')).toEqual(['https://mcp.stripe.com/.well-known/oauth-protected-resource'])
    expect(issuerAddresses('https://airtable.com/oauth2/v1')[0]).toBe('https://airtable.com/.well-known/oauth-authorization-server/oauth2/v1')
    expect(issuerAddresses('https://mcp.xero.com/')).toEqual(['https://mcp.xero.com/.well-known/oauth-authorization-server', 'https://mcp.xero.com/.well-known/openid-configuration'])
  })

  it('takes Airtable\'s pathless resource and Stripe\'s slashless one, and no other resource', async () => {
    expect(await checkEntry(entry('airtable'), server(liveDocs(entry('airtable'))))).toEqual([])
    expect(await checkEntry(entry('stripe'), server(liveDocs(entry('stripe'), { prm: { resource: 'https://mcp.stripe.com' } })))).toEqual([])
    const moved = await checkEntry(entry('airtable'), server(liveDocs(entry('airtable'), { prm: { resource: 'https://mcp.airtable.com/mcp' } })))
    expect(moved).toEqual(['resource is "https://mcp.airtable.com/mcp", the catalog says https://mcp.airtable.com'])
  })

  it('names a moved login server and stops there', async () => {
    const e = entry('notion')
    const problems = await checkEntry(e, server(liveDocs(e, { prm: { authorization_servers: ['https://login.example.com'] } })))
    expect(problems).toEqual(['login server is "https://login.example.com", the catalog says https://mcp.notion.com'])
  })

  it('names each moved address, a dropped registration, a lost S256 and a changed client kind', async () => {
    const e = entry('linear')
    const problems = await checkEntry(e, server(liveDocs(e, { as: { token_endpoint: 'https://mcp.linear.app/oauth/token', registration_endpoint: undefined, code_challenge_methods_supported: ['plain'] } })))
    expect(problems).toEqual([
      'token is "https://mcp.linear.app/oauth/token", the catalog says "https://mcp.linear.app/token"',
      'registration is null, the catalog says "https://mcp.linear.app/register"',
      'S256 PKCE is not listed (["plain"]), so Connect refuses it',
      'client is cimd, the catalog says cimd+dcr',
    ])
    // Plain listed beside S256 (Canva) still passes: the sign-in only ever sends S256.
    expect(await checkEntry(entry('canva'), server(liveDocs(entry('canva'), { as: { code_challenge_methods_supported: ['plain', 'S256'] } })))).toEqual([])
  })

  it('fails an entry whose documents are missing, or answered by anything but a 200 JSON object', async () => {
    const e = entry('square')
    expect(await checkEntry(e, server({}))).toEqual(['no resource metadata at https://mcp.squareup.com/.well-known/oauth-protected-resource/mcp or https://mcp.squareup.com/.well-known/oauth-protected-resource'])
    const prmOnly = server({ [resourceAddresses(e.endpoint)[0]]: { resource: e.endpoint, authorization_servers: [e.signIn.issuer] } })
    expect(await checkEntry(e, prmOnly)).toEqual(['no login server metadata at https://mcp.squareup.com/.well-known/oauth-authorization-server or https://mcp.squareup.com/.well-known/openid-configuration'])
  })

  it('getJson reads a 200 JSON object only, follows no redirect, and gives a failed read as an answer', async () => {
    const fetched = vi.fn()
    vi.stubGlobal('fetch', fetched)
    const answer = async (res) => {
      fetched.mockResolvedValueOnce(res)
      return getJson('https://x.example/doc')
    }
    const big = JSON.stringify({ a: 'x'.repeat(256 * 1024) })
    const broken = new Response(new ReadableStream({ start: c => c.error(new Error('reset')) }))
    expect(await answer(new Response('{"a":1}'))).toEqual({ status: 200, body: { a: 1 } })
    expect(await answer(new Response('{"a":1}', { status: 302, headers: { location: '/b' } }))).toEqual({ status: 302, body: null })
    expect(await answer(new Response('[1]'))).toEqual({ status: 200, body: null })
    expect(await answer(new Response('<p>'))).toEqual({ status: 200, body: null, error: 'not JSON' })
    expect(await answer(new Response(big))).toEqual({ status: 200, body: null, error: 'over the size cap' })
    expect(await answer(broken)).toEqual({ status: 200, body: null, error: 'reset' })
    for (const [, init] of fetched.mock.calls) expect(init.redirect).toBe('manual')
  })

  it('a different issuer in the login server\'s own document is a difference', async () => {
    const e = entry('klaviyo')
    expect(await checkEntry(e, server(liveDocs(e, { as: { issuer: 'https://mcp.klaviyo.com/' } })))).toEqual(['issuer is "https://mcp.klaviyo.com/", the catalog says "https://mcp.klaviyo.com"'])
  })
})
