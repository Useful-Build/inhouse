// Unit cases: the host check every fixed-address send makes (http.ts `send`), and the state's account prefix
// (protocol.ts `stateAccount`). Literal fixtures throughout.
import { describe, expect, it } from 'vitest'
import { send } from './http'
import { stateAccount } from './protocol'

describe('the host check', () => {
  it('an endpoint on a host not allowed is refused before any request', async () => {
    const seen: string[] = []
    const up = async (req: Request) => {
      seen.push(req.url)
      return new Response('{}')
    }
    const r = await send(up, 'https://evil.example/token', { method: 'POST', headers: {} }, { allowedHosts: ['slack.com'], timeoutMs: 1000, maxBytes: 10 })
    expect(r).toEqual({ kind: 'blocked' })
    expect(await send(up, 'http://slack.com/x', { method: 'GET', headers: {} }, { allowedHosts: ['slack.com'], timeoutMs: 1000, maxBytes: 10 })).toEqual({ kind: 'blocked' })
    expect(seen).toEqual([])
  })
})

describe('the state', () => {
  it('state prefixes route only to well-formed account ids', () => {
    const rand = 'A'.repeat(43)
    // `bWNwOmhlbHBkZXNr` is base64url("mcp:helpdesk").
    expect(stateAccount(`bWNwOmhlbHBkZXNr.${rand}`)).toBe('mcp:helpdesk')
    expect(stateAccount(`U0xBQ0s.${rand}`)).toBeNull()
    expect(stateAccount(`bWNwOmhlbHBkZXNr.short`)).toBeNull()
    expect(stateAccount('nodot')).toBeNull()
  })
})
