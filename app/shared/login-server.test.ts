// Whose addresses a sign-in uses. Ways it could go wrong, written first: a known vendor's own addresses are refused; its
// sign-in page is accepted beside another host's token address or issuer, in any spelling of the host; a real vendor that
// splits its hosts is refused rather than named; the host that finishes a sign-in isn't named.
import { describe, expect, test } from 'vitest'
import { CATALOG } from './catalog.ts'
import { mixedLoginServer, otherLoginHosts } from './login-server.ts'

const NOTION = { issuer: 'https://mcp.notion.com', authorize: 'https://mcp.notion.com/authorize', token: 'https://mcp.notion.com/token' }
const OTHER = 'https://login.example.com'

describe('a known login page', () => {
  test('goes with its own token address and issuer: every catalog tool, Google, Microsoft, Slack and GitHub', () => {
    for (const e of CATALOG) expect(mixedLoginServer(e.signIn), e.key).toBe(false)
    expect(mixedLoginServer({ issuer: 'https://accounts.google.com/', authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token' })).toBe(false)
    expect(mixedLoginServer({ issuer: 'https://login.microsoftonline.com/common/v2.0', authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token' })).toBe(false)
    expect(mixedLoginServer({ issuer: 'https://mcp.slack.com', authorize: 'https://slack.com/oauth/v2_user/authorize', token: 'https://slack.com/api/oauth.v2.user.access' })).toBe(false)
    expect(mixedLoginServer({ issuer: 'https://github.com/login/oauth', authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token' })).toBe(false)
  })
  test('never with another host\'s, however its own host is spelled', () => {
    expect(mixedLoginServer({ ...NOTION, token: `${OTHER}/token` })).toBe(true)
    expect(mixedLoginServer({ ...NOTION, issuer: OTHER })).toBe(true)
    for (const host of ['mcp.notion.com.', 'MCP.Notion.com', 'mcp.notion.com:8443']) expect(mixedLoginServer({ issuer: OTHER, authorize: `https://${host}/authorize`, token: `${OTHER}/token` }), host).toBe(true)
  })
})

describe('a login page we have no review of', () => {
  test('may split its hosts: never refused, and the host that finishes the sign-in is named', () => {
    const split = { issuer: 'https://auth.vendor.example', authorize: 'https://auth.vendor.example/authorize', token: 'https://tokens.example.net/token' }
    expect(mixedLoginServer(split)).toBe(false)
    expect(otherLoginHosts(split)).toEqual(['tokens.example.net'])
    expect(otherLoginHosts({ ...split, issuer: 'https://id.example.org' })).toEqual(['tokens.example.net', 'id.example.org'])
    // Two hosts under one parent may be two owners' (a shared hosting domain), so the token's is named too.
    expect(otherLoginHosts({ ...split, token: 'https://api.vendor.example/token' })).toEqual(['api.vendor.example'])
  })
  test('on one site names nothing: the same host, a host under it, an issuer beside it, or a reviewed pair', () => {
    expect(otherLoginHosts({ issuer: 'https://id.vendor.example', authorize: 'https://auth.vendor.example/a', token: 'https://auth.vendor.example/t' })).toEqual([])
    expect(otherLoginHosts({ issuer: 'https://vendor.example', authorize: 'https://vendor.example/a', token: 'https://api.vendor.example/t' })).toEqual([])
    expect(otherLoginHosts({ issuer: 'https://accounts.google.com', authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token' })).toEqual([])
    expect(otherLoginHosts({ issuer: null, authorize: null, token: null })).toEqual([])
  })
})
