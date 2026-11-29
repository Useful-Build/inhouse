// Stage 1 M4-O1b (N40), the done-when: the fixture login server fetches the product's public Client ID Metadata Document
// and accepts it. The document is built by the product's own (import-free) builder, `clientIdDocument`, from the
// fixtures' two origins, and served at the page's address through the seam; the login server then checks it the way the
// draft says (its `client_id` equals the address, the return address is listed). Ways it fails, written first:
//  1. the page isn't fetched, or a failed fetch counts as a pass;
//  2. a return address the page doesn't list is accepted;
//  3. the page's return addresses drift from the two the hub's config holds (FIXTURE_REDIRECT_URIS stands for them).
import { afterEach, describe, expect, it } from 'vitest'
import { clientIdDocument } from '../../../server/api/tool-connections/client-id-doc'
import { FIXTURE_REDIRECT_URIS, pkcePair } from '../../../test/upstreams/mcp/as'
import { mcpFixtures, testUpstreamFetch, testUpstreams } from '../index'

const BRAND = 'brand.example.com'
const PAGE = `https://${BRAND}/oauth/client.json`
const DOC = clientIdDocument(`https://${BRAND}`, 'https://inhouse.example.com')
afterEach(() => {
  testUpstreams.delete(BRAND)
  mcpFixtures.reset()
})

async function authorize(redirectUri: string): Promise<Response> {
  const { challenge } = await pkcePair('client-document')
  const q = new URLSearchParams({ response_type: 'code', client_id: PAGE, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256', state: 'st' })
  return testUpstreamFetch(new Request(`https://login.mcp-fixtures.example.com/std/authorize?${q}`))
}

describe('the product page and the fixture login server', () => {
  it('the page lists exactly the two return addresses the fixtures stand for, in order', () => {
    expect(DOC.redirect_uris).toEqual([...FIXTURE_REDIRECT_URIS])
    expect(DOC.client_id).toBe(PAGE)
  })

  it('fetches the page and accepts it, with each of its return addresses', async () => {
    const fetched: string[] = []
    testUpstreams.set(BRAND, async req => {
      fetched.push(req.url)
      return new URL(req.url).pathname === '/oauth/client.json' ? Response.json(DOC) : new Response('no', { status: 404 })
    })
    for (const back of FIXTURE_REDIRECT_URIS) {
      const res = await authorize(back)
      expect(res.status, back).toBe(302)
      expect(new URL(res.headers.get('Location')!).searchParams.get('code'), 'a code was issued').toBeTruthy()
    }
    expect(fetched, 'the page was really fetched').toEqual([PAGE, PAGE])
    expect(mcpFixtures.as.clientDocFetches.map(f => f.outcome)).toEqual(['ok', 'ok'])
  })

  it('refuses a return address the page does not list, and a page that cannot be fetched (not a pass)', async () => {
    expect((await authorize(FIXTURE_REDIRECT_URIS[0])).status, 'no page registered: the seam\'s failed fetch').toBe(400)
    testUpstreams.set(BRAND, async () => Response.json(DOC))
    expect((await authorize('https://brand.example.com/api/connect/other')).status).toBe(400)
    expect(mcpFixtures.as.clientDocFetches.map(f => f.outcome)).toEqual(['fetch_failed', 'redirect_not_listed'])
  })
})
