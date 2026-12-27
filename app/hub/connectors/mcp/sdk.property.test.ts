// The two parsers the list path reads a server's word with, as properties. Ways they could go wrong, written first:
// one tool's bad optional field (an `outputSchema` that isn't an object, an icon with no `src`, a hint that isn't a
// boolean) refusing the whole page, so a review shows no tools at all; a field the page schema drops or rewrites, so
// the hash the snapshot takes (connections/hash.ts) isn't of what the server sent; a nameless tool slipping through;
// and a -32022 whose `supported` list names a 2026-07-28 or later version (or anything that isn't a date) read as a
// 2025 server, so the 2025 handshake follows a modern error.
import { fc, test } from '@fast-check/vitest'
import { describe, expect } from 'vitest'
import { legacyOnly } from '../../oauth/http'
import { TOOLS_PAGE } from './sdk'

const name = fc.string({ minLength: 1, maxLength: 40 })
/** Any JSON a server may put in a field: the page schema keeps it whatever it is. */
const anyJson = fc.jsonValue({ maxDepth: 3 })
const tool = fc.record({
  name,
  inputSchema: fc.option(anyJson, { nil: undefined }),
  outputSchema: fc.option(anyJson, { nil: undefined }),
  annotations: fc.option(anyJson, { nil: undefined }),
  icons: fc.option(anyJson, { nil: undefined }),
  title: fc.option(anyJson, { nil: undefined }),
}, { requiredKeys: ['name'] })

describe('TOOLS_PAGE: a page of named tools is read whole, whatever else a tool carries', () => {
  test.prop([fc.array(tool, { maxLength: 12 }), fc.option(fc.string(), { nil: undefined })], { numRuns: 300 })(
    'every tool is kept, in order, with every field as the server sent it', (tools, nextCursor) => {
      const page = JSON.parse(JSON.stringify({ tools, ...(nextCursor !== undefined ? { nextCursor } : {}), ttlMs: 5 })) as unknown
      const read = TOOLS_PAGE.safeParse(page)
      expect(read.success).toBe(true)
      expect(read.data).toEqual(page)
    },
  )

  test.prop([fc.array(tool, { maxLength: 6 }), fc.nat({ max: 6 }), fc.oneof(fc.constant({}), fc.record({ name: fc.oneof(fc.integer(), fc.constant(null), fc.boolean()) }), fc.constant('tool'))], { numRuns: 200 })(
    'a tool with no string name fails the page', (tools, at, bad) => {
      const page = { tools: [...tools.slice(0, at), bad, ...tools.slice(at)] }
      expect(TOOLS_PAGE.safeParse(JSON.parse(JSON.stringify(page))).success).toBe(false)
    },
  )
})

const day = fc.date({ min: new Date('2024-01-01T00:00:00Z'), max: new Date('2030-12-31T00:00:00Z'), noInvalidDate: true }).map(d => d.toISOString().slice(0, 10))

describe('legacyOnly: a -32022 is read as a 2025 server only when every version it names is a 2025 one', () => {
  test('a list of dates: true exactly when all are before 2026-07-28', () => {
    expect(legacyOnly(['2026-07-27'])).toBe(true)
    expect(legacyOnly(['2026-07-28'])).toBe(false)
    expect(legacyOnly(['2025-06-18', '2026-07-28', '2025-03-26'])).toBe(false)
    expect(legacyOnly(['2025-06-18'])).toBe(true)
  })

  test.prop([fc.array(day, { maxLength: 4 }), fc.oneof(fc.string().filter(s => !/^\d{4}-\d{2}-\d{2}$/.test(s)), fc.integer(), fc.constant(null))], { numRuns: 200 })(
    'anything in the list that is not a date, or an empty list, is never legacy only', (versions, odd) => {
      expect(legacyOnly([...versions, odd])).toBe(false)
      expect(legacyOnly([])).toBe(false)
    },
  )

  test.prop([anyJson.filter(v => !Array.isArray(v))], { numRuns: 100 })('a `supported` that is not a list is never legacy only', v => {
    expect(legacyOnly(v)).toBe(false)
  })
})
