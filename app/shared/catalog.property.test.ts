// Which catalog entries a brand is offered, and which addresses are deferred for later, as properties. Ways they could
// go wrong, written first:
//  1. a closed entry is listed, or an open one isn't, so a card offers a tool its address step then refuses or misses one it allows;
//  2. a closed address slips past in another spelling (upper-case host, a trailing slash, a query, a `#` part) or at the
//     vendor's other address for the same server (Intercom's EU and SSE ones), so someone waits on a sign-in it turns away;
//  3. the match is a prefix or a host match, so another path on the host, a host that only starts like one, or an open
//     catalog entry reads as closed;
//  4. an entry has no category (the list would file it with the custom tools) or its questions repeat, end badly or name
//     another tool.
import { fc, it } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { CATALOG, closedEntryFor, listedCatalog } from './catalog.ts'
import type { CatalogEntry } from './catalog.ts'
import { TOOL_CATEGORIES } from './tool-category.ts'

const CLOSED = CATALOG.filter(e => e.closed !== undefined)
const OPEN = CATALOG.filter(e => e.closed === undefined)
const addressesOf = (e: CatalogEntry): string[] => [e.endpoint, ...(e.alsoAt ?? [])]

describe('listedCatalog: every open entry is listed, closed wins', () => {
  it('a closed entry is never listed; the same entry open is, and the first entries come first', () => {
    const listed = listedCatalog()
    expect(listed.map(e => e.key).sort()).toEqual(OPEN.map(e => e.key).sort())
    expect(listed.slice(0, listed.filter(e => e.first).length).every(e => e.first)).toBe(true)
    expect(listedCatalog(CATALOG.map(e => ({ ...e, closed: undefined }))).map(e => e.key).sort()).toEqual(CATALOG.map(e => e.key).sort())
  })

  it.prop([fc.subarray([...CATALOG])], { numRuns: 200 })(
    'whichever entries are closed, the listed ones are exactly the open ones', (closedOnes) => {
      const closed = new Set(closedOnes.map(e => e.key))
      const entries = CATALOG.map(e => ({ ...e, closed: closed.has(e.key) ? 'later' : undefined }))
      expect(listedCatalog(entries).map(e => e.key).sort()).toEqual(CATALOG.filter(e => !closed.has(e.key)).map(e => e.key).sort())
    },
  )
})

describe('what an entry carries for its card and its page', () => {
  it('each has a category and three different questions, each one a sentence a person would type', () => {
    for (const e of CATALOG) {
      expect(TOOL_CATEGORIES, e.key).toContain(e.category)
      expect(new Set(e.questions).size, e.key).toBe(3)
      for (const q of e.questions) expect(q, `${e.key}: ${q}`).toMatch(/^[A-Z][^—–]{8,70}[?.a-z0-9]$/)
    }
  })
})

describe('closedEntryFor: a closed address in any spelling, and nothing else', () => {
  it("Intercom's EU server and each one's SSE address are closed with it, from its docs", () => {
    for (const a of ['https://mcp.eu.intercom.com/mcp', 'https://mcp.eu.intercom.com/sse', 'https://mcp.intercom.com/sse']) expect(closedEntryFor(a)?.key, a).toBe('intercom')
  })

  const closedAddress = fc.constantFrom(...CLOSED.flatMap(e => addressesOf(e).map(a => ({ key: e.key, a }))))
  const caseOf = (host: string, flips: boolean[]) => [...host].map((c, i) => (flips[i % flips.length] ? c.toUpperCase() : c)).join('')
  it.prop([closedAddress, fc.array(fc.boolean(), { minLength: 1, maxLength: 8 }), fc.nat({ max: 3 }), fc.option(fc.webQueryParameters(), { nil: undefined }), fc.option(fc.webFragments(), { nil: undefined })], { numRuns: 300 })(
    'upper case in the host, trailing slashes, a query or a # part: still its entry', ({ key, a }, flips, slashes, query, fragment) => {
      const u = new URL(a)
      const spelled = `https://${caseOf(u.host, flips)}${u.pathname}${'/'.repeat(slashes)}${query !== undefined ? `?${query}` : ''}${fragment !== undefined ? `#${fragment}` : ''}`
      expect(closedEntryFor(spelled)?.key, spelled).toBe(key)
    },
  )

  it.prop([closedAddress, fc.stringMatching(/^[a-z0-9]{1,8}$/)], { numRuns: 200 })(
    'another path under it, or a host that only starts like it, is not closed', ({ a }, more) => {
      const u = new URL(a)
      expect(closedEntryFor(`${a}/${more}`)).toBeNull()
      expect(closedEntryFor(`https://${u.host}.${more}.example${u.pathname}`)).toBeNull()
      expect(closedEntryFor(`http://${u.host}${u.pathname}`)).toBeNull()
    },
  )

  it('no open entry is closed, and an address that is no URL is none', () => {
    for (const e of OPEN) expect(closedEntryFor(e.endpoint), e.key).toBeNull()
    for (const odd of ['', 'mcp.xero.com/mcp', 'not a url']) expect(closedEntryFor(odd)).toBeNull()
  })
})
