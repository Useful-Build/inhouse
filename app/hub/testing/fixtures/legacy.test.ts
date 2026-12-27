// The legacy fixture (app/test/upstreams/mcp/legacy.ts, MCP 2025-11-25): raw requests answer as the 2025-11-25 pages
// say, and a 2026-07-28 client's first request is refused in a way that makes it fall back (streamable-http 2026-07-28
// "Backward Compatibility").
import { beforeEach, describe, expect, it } from 'vitest'
import type { McpFixtures } from '../../../test/upstreams/mcp/index'
import { legacyInitialize } from '../../../test/upstreams/mcp/legacy'
import { fixtures, LEGACY, modern, rpcOf } from './kit'

let fx: McpFixtures
beforeEach(() => {
  fx = fixtures()
})

async function session(url = `${LEGACY}/mcp`): Promise<string> {
  const res = await fx.fetch(legacyInitialize(url))
  expect(res.status).toBe(200)
  return res.headers.get('Mcp-Session-Id')!
}

describe('a 2026-07-28 client meets it (streamable-http 2026-07-28 "Backward Compatibility")', () => {
  it('the modern first request gets 400 with no recognised modern error, so the client falls back to initialize, which works', async () => {
    const probe = await modern(fx, `${LEGACY}/mcp`, 'server/discover')
    expect(probe.status).toBe(400)
    const code = (await rpcOf(probe)).error!.code
    expect([-32020, -32021, -32022]).not.toContain(code)
    expect(await session()).toBeTruthy()
  })
})
