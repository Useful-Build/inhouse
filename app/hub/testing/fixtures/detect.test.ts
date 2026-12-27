// Detect's addresses (app/test/upstreams/mcp/detect.ts; connect plan checklist 1, N37): each of the six answers, with
// no credential, as the spec pages say for its outcome; the hostile ones redirect or point at a private address. This is
// the fixture's half: the probe below is raw requests, not M4-D's detect.
import { beforeEach, describe, expect, it } from 'vitest'
import { DETECT_HOSTILE } from '../../../test/upstreams/mcp/detect'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { HOSTS } from '../../../test/upstreams/mcp/wire'
import { fixtures, modern } from './kit'

let fx: McpFixtures
beforeEach(() => {
  fx = fixtures()
})

describe('the hostile addresses (N37: never follows a redirect; metadata hops are checked like any other)', () => {
  it('same-origin and cross-origin redirects answer 3xx with a Location; the fixture itself follows nothing', async () => {
    for (const { url } of [DETECT_HOSTILE.redirectSameOrigin, DETECT_HOSTILE.redirectCrossOrigin]) {
      fx.log.clear()
      const res = await modern(fx, url, 'server/discover')
      expect([307, 308]).toContain(res.status)
      expect(res.headers.get('Location')).toBe(`https://${HOSTS.modern}/open/mcp`)
      // One line: the probe. A client that followed would add a second, to /open/mcp.
      expect(fx.log.entries.map(e => [e.host, e.path, e.status])).toEqual([[new URL(url).host, new URL(url).pathname, res.status]])
    }
  })
})
