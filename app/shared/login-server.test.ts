// Whose addresses a sign-in uses. What it keeps true: a known vendor's sign-in page goes only with that vendor's own
// addresses and its own tool; an account many tools take is offered to any tool, which is named; every other host a
// sign-in goes to is named; and a real vendor's own hosts are never refused.
import { describe, expect, test } from 'vitest'
import { CATALOG } from './catalog.ts'
import { KNOWN_ENDPOINTS } from './known-logo.ts'
import { mixedLoginServer, otherLoginHosts, toolLoginHost } from './login-server.ts'

const NOTION = { mcp: 'https://mcp.notion.com/mcp', issuer: 'https://mcp.notion.com', authorize: 'https://mcp.notion.com/authorize', token: 'https://mcp.notion.com/token' }
const OTHER = 'https://login.example.com'
const TOOL = 'https://tool.example.com/mcp'
const GOOGLE = { mcp: 'https://gmailmcp.googleapis.com/mcp/v1', issuer: 'https://accounts.google.com/', authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token' }
const MICROSOFT = { mcp: TOOL, issuer: 'https://login.microsoftonline.com/common/v2.0', authorize: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token' }
const SLACK = { mcp: 'https://mcp.slack.com/mcp', issuer: 'https://mcp.slack.com', authorize: 'https://slack.com/oauth/v2_user/authorize', token: 'https://slack.com/api/oauth.v2.user.access' }
const GITHUB = { mcp: 'https://api.githubcopilot.com/mcp/', issuer: 'https://github.com/login/oauth', authorize: 'https://github.com/login/oauth/authorize', token: 'https://github.com/login/oauth/access_token' }

const signInOf = (key: string) => { const e = CATALOG.find(x => x.key === key)!; return { mcp: e.endpoint, ...e.signIn } }
/** The catalog's login servers that also sign people in to other makers' tools, by their own docs or for want of any that say otherwise. */
const SHARED = ['airtable', 'mailchimp', 'higgsfield']

describe('a known login page', () => {
  test('goes with its own token address and issuer: every catalog tool, Google, Microsoft, Slack and GitHub', () => {
    for (const e of CATALOG) {
      expect(mixedLoginServer({ mcp: e.endpoint, ...e.signIn }), e.key).toBe(false)
      expect(otherLoginHosts({ mcp: e.endpoint, ...e.signIn }), e.key).toEqual([])
    }
    for (const d of [GOOGLE, MICROSOFT, SLACK, GITHUB, { ...SLACK, issuer: 'https://slack.com' }]) expect(mixedLoginServer(d), d.authorize).toBe(false)
    for (const d of [GOOGLE, SLACK, GITHUB]) expect(otherLoginHosts(d), d.authorize).toEqual([])
    for (const mcp of Object.keys(KNOWN_ENDPOINTS).filter(e => new URL(e).hostname.endsWith('.googleapis.com'))) expect(otherLoginHosts({ ...GOOGLE, mcp }), mcp).toEqual([])
  })
  test('never with another host\'s, however its own host is spelled', () => {
    expect(mixedLoginServer({ ...NOTION, token: `${OTHER}/token` })).toBe(true)
    expect(mixedLoginServer({ ...NOTION, issuer: OTHER })).toBe(true)
    for (const host of ['mcp.notion.com.', 'MCP.Notion.com', 'mcp.notion.com:8443']) expect(mixedLoginServer({ ...NOTION, issuer: OTHER, authorize: `https://${host}/authorize`, token: `${OTHER}/token` }), host).toBe(true)
    for (const d of [GOOGLE, MICROSOFT, GITHUB]) expect(mixedLoginServer({ ...d, token: `${OTHER}/token` }), d.authorize).toBe(true)
  })
  test('that serves one vendor\'s own tool goes only with a tool on that vendor\'s hosts', () => {
    for (const e of CATALOG.filter(x => !SHARED.includes(x.key))) {
      expect(mixedLoginServer({ ...e.signIn, mcp: TOOL }), e.key).toBe(true)
      expect(mixedLoginServer({ ...e.signIn, mcp: `https://${new URL(e.endpoint).hostname}.example.com/mcp` }), e.key).toBe(true)
    }
    // Another of the vendor's own servers: a region, a sandbox.
    expect(mixedLoginServer({ ...NOTION, mcp: 'https://mcp.eu.notion.com/mcp' })).toBe(false)
    expect(mixedLoginServer({ ...NOTION, mcp: 'https://notnotion.com/mcp' })).toBe(true)
  })
  test('of an account many tools take goes with any tool, and names the tool\'s host for the person to confirm', () => {
    for (const d of [GOOGLE, MICROSOFT, GITHUB, SLACK, ...SHARED.map(signInOf)]) {
      expect(mixedLoginServer({ ...d, token: `${OTHER}/token` }), d.authorize).toBe(true)
      expect(mixedLoginServer({ ...d, mcp: TOOL }), d.authorize).toBe(false)
      expect(otherLoginHosts({ ...d, mcp: TOOL }), d.authorize).toEqual(['tool.example.com'])
      expect(toolLoginHost({ ...d, mcp: TOOL }), d.authorize).toBeNull()
    }
    // A tool that vouches for the sign-in itself is one host, named once; another issuer is named beside it.
    expect(otherLoginHosts({ ...MICROSOFT, issuer: 'https://tool.example.com' })).toEqual(['tool.example.com'])
    expect(otherLoginHosts({ ...GOOGLE, issuer: OTHER })).toEqual(['login.example.com'])
    expect(otherLoginHosts({ ...GOOGLE, mcp: 'https://unlisted.googleapis.com/mcp' })).toEqual(['unlisted.googleapis.com'])
  })
})

describe('a login page we have no review of', () => {
  test('may split its hosts: never refused, and the host that finishes the sign-in is named', () => {
    const split = { mcp: TOOL, issuer: 'https://auth.vendor.example', authorize: 'https://auth.vendor.example/authorize', token: 'https://tokens.example.net/token' }
    expect(mixedLoginServer(split)).toBe(false)
    expect(otherLoginHosts(split)).toEqual(['tokens.example.net'])
    expect(otherLoginHosts({ ...split, issuer: 'https://id.example.org' })).toEqual(['tokens.example.net', 'id.example.org'])
    // A host beside the page's, under one parent, is another host: named too.
    expect(otherLoginHosts({ ...split, token: 'https://api.vendor.example/token' })).toEqual(['api.vendor.example'])
  })
  test('names an issuer by the same rule as the token address: unless it is the page\'s host or inside it', () => {
    const at = (page: string, issuer: string) => otherLoginHosts({ mcp: TOOL, issuer: `https://${issuer}`, authorize: `https://${page}/a`, token: `https://${page}/t` })
    expect(at('auth.vendor.example', 'id.vendor.example')).toEqual(['id.vendor.example'])
    expect(at('one.workers.dev', 'two.workers.dev')).toEqual(['two.workers.dev'])
    expect(at('login.one.co.uk', 'login.two.co.uk')).toEqual(['login.two.co.uk'])
    expect(at('one.workers.dev', 'workers.dev')).toEqual(['workers.dev'])
    expect(at('vendor.example', 'id.vendor.example')).toEqual([])
  })
  test('on one site names nothing: the same host, or a host under it', () => {
    expect(otherLoginHosts({ mcp: TOOL, issuer: 'https://auth.vendor.example', authorize: 'https://auth.vendor.example/a', token: 'https://auth.vendor.example/t' })).toEqual([])
    expect(otherLoginHosts({ mcp: TOOL, issuer: 'https://vendor.example', authorize: 'https://vendor.example/a', token: 'https://api.vendor.example/t' })).toEqual([])
    expect(otherLoginHosts({ mcp: TOOL, issuer: null, authorize: null, token: null })).toEqual([])
  })
})

describe('the tool\'s own host', () => {
  test('is said beside a page we have no review of, unless it is that page\'s host or under it', () => {
    const at = (tool: string) => toolLoginHost({ mcp: `https://${tool}/mcp`, issuer: 'https://vendor.example', authorize: 'https://vendor.example/a', token: 'https://vendor.example/t' })
    expect(at('tool.example.com')).toBe('tool.example.com')
    expect(at('vendor.example')).toBeNull()
    expect(at('mcp.vendor.example')).toBeNull()
    for (const e of CATALOG) expect(toolLoginHost({ mcp: e.endpoint, ...e.signIn }), e.key).toBeNull()
    expect(toolLoginHost({ mcp: TOOL, issuer: null, authorize: null, token: null })).toBeNull()
  })
})
