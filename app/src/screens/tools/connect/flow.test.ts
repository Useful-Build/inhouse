// The connect screens' pure rules. Ways they could break, written first:
//  - a pasted address is sent as something detect refuses (a query, a user part, http), or fixed quietly instead of refused in words;
//  - a host names a tool with a reserved word or no letters, so the first Continue is refused for a name the team never typed;
//  - the review's defaults name a tool the hub left out, or its groups lose a tool (what Confirm sends is levels.test.ts);
//  - the mirrors drift: the reserved slugs, the known-server settings, the closed lists of states and outcomes;
//  - a key goes under a header the hub refuses, or its place is shown as something other than where it goes.
import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { CONNECT_REASON_TEXT } from '../../../../shared/connect-reasons'
import { ConnectionStateSchema, DetectInputSchema, DetectOutcomeSchema, RESERVED_CONNECTION_SLUGS } from '../../../../shared/contract/connections'
import type { ConnectionTool } from '../../../agent/types'
import { reviewGroups } from '../page/levels'
import {
  RESERVED_SLUGS, appWhere, credentialProblem, foundOf, foundSub, keyWhere, hostOf, keyPlaceLine, detailsOk, keyPlaceProblem, movedTo, defaultName, nameOfHost, nameProblem, parseAddress, settingsFor, shortAddress, signInChanges,
  signInHost, slugOfName, personalSlugOf, stepOfState, firstConnect, rejectedTools, startTally, defaultTools, countModes, usableLine, connectDefaults,
} from './flow'
import { CATALOG } from '../../../../shared/catalog'
import { KNOWN_ENDPOINTS } from '../../../../shared/known-logo'

const hash = (n: number): string => n.toString(16).padStart(64, '0')
const tool = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name, hubName: `x_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: hash(name.length), mode: 'new', confirmedHash: null, hidden: null, readOnlyHint: null,
  class: o.readOnlyHint === true ? 'read' : 'write', start: (o.hidden ?? null) !== null ? null : o.readOnlyHint === true ? 'read' : 'off', ...o,
})

describe('parseAddress', () => {
  test('a bare host gets https; a site root is its origin; a path stays as typed', () => {
    expect(parseAddress('mcp.kestreldesk.com/mcp')).toEqual({ ok: true, url: 'https://mcp.kestreldesk.com/mcp' })
    expect(parseAddress('  https://parcelwise.com/ ')).toEqual({ ok: true, url: 'https://parcelwise.com' })
    expect(parseAddress('https://x.example.com:8443/a/b/')).toEqual({ ok: true, url: 'https://x.example.com:8443/a/b/' })
    // A query is the server's own options and part of the exact address: kept as typed, the root's `/` with it.
    expect(parseAddress('https://mcp.example.com/mcp?project_ref=abc&read_only=true')).toEqual({ ok: true, url: 'https://mcp.example.com/mcp?project_ref=abc&read_only=true' })
    expect(parseAddress('mcp.example.com?x=1')).toEqual({ ok: true, url: 'https://mcp.example.com/?x=1' })
  })
  test('each refusal says why and nothing is fixed quietly', () => {
    expect(parseAddress('')).toEqual({ ok: false, text: "Paste the tool's address." })
    expect(parseAddress('http://mcp.example.com/mcp')).toEqual({ ok: false, text: CONNECT_REASON_TEXT.address_not_https })
    expect(parseAddress('ftp://mcp.example.com/mcp')).toEqual({ ok: false, text: CONNECT_REASON_TEXT.address_not_https })
    expect(parseAddress('https://a:b@mcp.example.com/mcp')).toMatchObject({ ok: false, text: 'Leave the name and password out of the address.' })
    expect(parseAddress('https://mcp.example.com/mcp#top')).toMatchObject({ ok: false, text: 'Paste the address without anything after a #.' })
    expect(parseAddress('https://')).toMatchObject({ ok: false, text: "That doesn't look like an address." })
  })
  test('property: an address it accepts is one detect accepts; anything it refuses carries a sentence', () => {
    fc.assert(fc.property(fc.oneof(fc.webUrl(), fc.webUrl({ withQueryParameters: true }), fc.string({ maxLength: 60 }), fc.domain().map(d => `${d}/mcp`), fc.constantFrom('https://a.b/c?d', 'HTTP://x.y', 'https://u@h.io')), raw => {
      const r = parseAddress(raw)
      if (r.ok) expect(DetectInputSchema.safeParse({ url: r.url }).success, r.url).toBe(true)
      else expect(r.text.length).toBeGreaterThan(5)
    }), { numRuns: 400 })
  })
})

describe('names', () => {
  test("every known address starts with its product's name, one that can be kept", () => {
    const expected: Record<string, string> = {
      'https://mcp.slack.com/mcp': 'Slack workspace',
      'https://api.githubcopilot.com/mcp/': 'GitHub',
      'https://gmailmcp.googleapis.com/mcp/v1': 'Gmail',
      'https://drivemcp.googleapis.com/mcp/v1': 'Google Drive',
      'https://calendarmcp.googleapis.com/mcp/v1': 'Google Calendar',
      'https://docsmcp.googleapis.com/mcp/v1': 'Google Docs',
      'https://sheetsmcp.googleapis.com/mcp/v1': 'Google Sheets',
      'https://slidesmcp.googleapis.com/mcp/v1': 'Google Slides',
      'https://chatmcp.googleapis.com/mcp/v1': 'Google Chat',
      'https://tasksmcp.googleapis.com/mcp/v1': 'Google Tasks',
      'https://people.googleapis.com/mcp/v1': 'Google Contacts',
      'https://classroommcp.googleapis.com/mcp/v1': 'Google Classroom',
      'https://workspacemcp.googleapis.com/mcp/v1': 'Google Workspace',
      'https://mcp.firecrawl.dev/v2/mcp': 'Firecrawl',
      'https://mcp.firecrawl.dev/v2/mcp-oauth': 'Firecrawl',
    }
    expect(Object.keys(KNOWN_ENDPOINTS).sort(), 'a new known address needs its name here').toEqual(Object.keys(expected).sort())
    for (const [address, name] of Object.entries(expected)) {
      expect(defaultName(address), address).toBe(name)
      expect(detailsOk(name, '', 'everyone'), name).toBe(true)
    }
  })
  test('a catalog address keeps its entry name; any other address is named from its host', () => {
    for (const e of CATALOG) expect(defaultName(e.endpoint), e.key).toBe(e.name)
    expect(defaultName('https://drivemcp.googleapis.com/other')).toBe('Drivemcp')
    expect(defaultName('https://mcp.kestreldesk.com/mcp')).toBe('Kestreldesk')
    // A look-alike address never gets a product's name.
    for (const a of ['https://calendarmcp.googleapis.com.evil.example/mcp/v1', 'https://calendarmcp-googleapis.com/mcp/v1', 'https://evil.example/calendarmcp.googleapis.com/mcp/v1', 'https://calendarmcp.googleapis.com/mcp/v2']) {
      expect(defaultName(a), a).not.toMatch(/Google/)
    }
  })
  test('a host names the tool by its first useful label', () => {
    expect(nameOfHost('mcp.kestreldesk.com')).toBe('Kestreldesk')
    expect(nameOfHost('parcelwise.com')).toBe('Parcelwise')
    expect(nameOfHost('api.ledgerline.io:8443')).toBe('Ledgerline')
    expect(nameOfHost('helpdesk.mcp-fixtures.example.com')).toBe('Helpdesk')
    expect(nameOfHost('localhost')).toBe('Localhost')
    expect(nameOfHost('api.githubcopilot.com')).toBe('GitHub')
    expect(nameOfHost('')).toBe('')
  })
  test("Slack's own server is named so it can be saved: its name is not the reserved slug, and every reserved host label is still refused", () => {
    for (const host of ['mcp.slack.com', 'slack.com', 'mcp.slack.com:443']) {
      const name = nameOfHost(host)
      expect(name, host).toBe('Slack workspace')
      expect(detailsOk(name, '', 'everyone'), host).toBe(true)
      expect(slugOfName(name)).toBe('slackworkspace')
    }
    expect(detailsOk('Slack', '', 'everyone')).toBe(false)
    // Any other host whose label is a reserved slug still lands on a name the screen refuses in words (and so must show them).
    expect(nameProblem(nameOfHost('mcp.code.example.com'), 'everyone')).toBe('Inhouse already uses that name.')
    expect(nameProblem(nameOfHost('slack.example.com'), 'everyone')).toBe('Inhouse already uses that name.')
  })
  test('the slug is the name\'s letters and digits, 24 at most; reserved, short and number-first names are refused in words', () => {
    expect(slugOfName("Kestrel Desk & Co's")).toBe('kestreldeskcos')
    expect(slugOfName('x'.repeat(50))).toHaveLength(24)
    expect(nameProblem('Kestrel Desk', 'everyone')).toBeNull()
    expect(nameProblem('Slack', 'everyone')).toBe('Inhouse already uses that name.')
    expect(nameProblem('Shopify', 'everyone')).toBe('Inhouse already uses that name.')
    expect(nameProblem('A', 'everyone')).toBe('Use at least 2 letters or numbers, and start with a letter.')
    expect(nameProblem('7eleven', 'everyone')).toBe('Use at least 2 letters or numbers, and start with a letter.')
    expect(nameProblem('', 'everyone')).toMatch(/^Start with a letter or number/)
    expect(nameProblem('a'.repeat(41), 'everyone')).toMatch(/^Start with a letter or number/)
    expect(nameProblem('<b>x</b>', 'everyone')).toMatch(/^Start with a letter or number/)
    // A region, a pair or a plan: the marks a real tool's name carries; brackets, braces, backticks and line breaks stay out.
    for (const ok of ['HubSpot (EU)', 'Zapier + Gmail', 'Stripe, test', 'Notion: Sales', 'Sales/Ops']) expect(nameProblem(ok, 'everyone'), ok).toBeNull()
    for (const bad of ['Notion [EU]', 'Notion {x}', 'Notion `x`', 'Notion\nx', 'Notion; x']) expect(nameProblem(bad, 'everyone'), bad).toMatch(/^Start with a letter or number/)
  })

  test("a name with no Latin letters is fine for Just me, and refused for the whole team with why", () => {
    // The team's slug is made of the name's a to z and 0 to 9; a personal one adds its own characters.
    for (const name of ['知識', 'Почта', 'Éé']) {
      expect(nameProblem(name, 'me'), name).toBeNull()
      expect(detailsOk(name, '', 'me'), name).toBe(true)
      expect(nameProblem(name, 'everyone'), name).toBe('For the whole team, use at least 2 letters or numbers from A to Z, and start with a letter. Or pick Just me.')
      expect(detailsOk(name, '', 'everyone'), name).toBe(false)
    }
    // Just me still keeps the characters' own rule.
    expect(nameProblem('知識 [x]', 'me')).toMatch(/^Start with a letter or number/)
  })

  test('a personal slug is the name and four random characters, never the base slug, and still a valid slug', () => {
    expect(personalSlugOf('Notion', 'ab12')).toBe('notionab12')
    const a = personalSlugOf('Notion')
    const b = personalSlugOf('Notion')
    for (const s of [a, b]) expect(s).toMatch(/^notion[a-z0-9]{4}$/)
    expect(a).not.toBe(b)
    const long = personalSlugOf('x'.repeat(50))
    expect(long).toHaveLength(24)
    expect(long).toMatch(/^[a-z][a-z0-9]{1,23}$/)
  })

  test('a personal slug starts with a letter when the name has no Latin letters or starts with a digit', () => {
    expect(personalSlugOf('7eleven', 'ab12')).toBe('x7elevenab12')
    expect(personalSlugOf('Почта', 'ab12')).toBe('xab12')
    const digits = personalSlugOf('7'.repeat(50), 'ab12')
    expect(digits).toHaveLength(24)
    expect(digits).toMatch(/^[a-z][a-z0-9]{1,23}$/)
    const noLatin = personalSlugOf('工具', 'ab12')
    expect(noLatin).toBe('xab12')
    expect(noLatin).toMatch(/^[a-z][a-z0-9]{1,23}$/)
  })

  test('the reserved slugs are the contract\'s', () => {
    expect([...RESERVED_SLUGS].sort()).toEqual([...RESERVED_CONNECTION_SLUGS].sort())
  })
})

describe('known servers', () => {
  test('settings match the exact endpoint only, and are a copy', () => {
    const known = [{ endpoint: 'https://mcp.example.com/mcp', settings: { plain_tools: 'yes' } }]
    expect(settingsFor('https://mcp.example.com/mcp', known)).toEqual({ plain_tools: 'yes' })
    expect(settingsFor('https://MCP.example.com:443/mcp', known)).toEqual({ plain_tools: 'yes' })
    for (const other of ['https://mcp.example.com/mcp2', 'https://mcp.example.com', 'http://mcp.example.com/mcp', 'nope']) expect(settingsFor(other, known), other).toEqual({})
    const got = settingsFor('https://mcp.example.com/mcp', known)
    got.plain_tools = 'changed'
    expect(known[0]!.settings.plain_tools).toBe('yes')
  })
})

describe('addresses on screen', () => {
  test('host, short address, and the sign-in page named first (the authorize address, else the login server)', () => {
    expect(hostOf('https://mcp.kestreldesk.com/mcp')).toBe('mcp.kestreldesk.com')
    expect(hostOf('not an address')).toBe('not an address')
    expect(shortAddress('https://mcp.kestreldesk.com/mcp')).toBe('mcp.kestreldesk.com/mcp')
    expect(shortAddress('https://parcelwise.com/')).toBe('parcelwise.com')
    // A moved address is named only when it is another address, whatever the spelling of the same one.
    expect(movedTo('https://mcp.example.com/mcp', 'https://mcp.example.com/mcp/')).toBe('https://mcp.example.com/mcp/')
    expect(movedTo('https://mcp.example.com', 'https://mcp.example.com/')).toBeNull()
    expect(movedTo('https://mcp.example.com/mcp?x=1', 'https://mcp.example.com/mcp?x=1')).toBeNull()
    expect(shortAddress('https://mcp.example.com/mcp?project_ref=abc')).toBe('mcp.example.com/mcp?project_ref=abc')
    expect(signInHost({ authorize: 'https://auth.kestreldesk.com/authorize', issuer: 'https://id.kestreldesk.com' })).toBe('auth.kestreldesk.com')
    expect(signInHost({ authorize: null, issuer: 'https://id.kestreldesk.com' })).toBe('id.kestreldesk.com')
    expect(signInHost({ authorize: null, issuer: null })).toBeNull()
  })

  test('signInChanges names each sign-in part that changed, as a person reads it, and nothing that didn\'t', () => {
    const before = { metadata: ['https://a.example.com/.well-known/oauth-protected-resource/mcp'], issuer: 'https://id.example.com', authorize: 'https://id.example.com/authorize', token: 'https://id.example.com/token', registration: null, revoke: null }
    expect(signInChanges(before, before)).toEqual([])
    expect(signInChanges(before, { ...before, token: 'https://id2.example.com/token', registration: 'https://id.example.com/register' })).toEqual([
      { label: 'Where Inhouse picks up the sign-in', was: 'id.example.com/token', now: 'id2.example.com/token' },
      { label: 'Where Inhouse registers itself', was: 'None', now: 'id.example.com/register' },
    ])
    expect(signInChanges(before, { ...before, metadata: [] })).toEqual([{ label: 'Details read from', was: 'a.example.com/.well-known/oauth-protected-resource/mcp', now: 'None' }])
  })

  test('signInChanges reads an address spelled another way as no change: a pathless one with or without its `/`, metadata in another order', () => {
    const meta = ['https://a.example.com/.well-known/oauth-protected-resource/mcp', 'https://a.example.com/.well-known/oauth-protected-resource']
    const stored = { metadata: meta, issuer: 'https://id.example.com/', authorize: 'https://id.example.com/authorize', token: 'https://id.example.com/token', registration: null, revoke: null }
    expect(signInChanges(stored, { ...stored, issuer: 'https://id.example.com', metadata: [...meta].reverse() })).toEqual([])
    expect(signInChanges(stored, { ...stored, issuer: 'https://id2.example.com' })).toEqual([{ label: 'Who you sign in with', was: 'id.example.com', now: 'id2.example.com' }])
  })
})

describe('the closed lists', () => {
  test('every outcome reads as one found kind, and only the two that aren\'t an MCP answer ask for something other than a sign-in or a key', () => {
    const kinds = DetectOutcomeSchema.options.map(o => [o, foundOf({ outcome: o, connector: null })])
    expect(kinds).toEqual([['open', 'open'], ['signin', 'signin'], ['signin_needs_app', 'app'], ['key', 'key'], ['blocked', 'refused'], ['not_mcp', 'refused']])
  })
  test('no MCP server is the built connector choice only when detect named a connector; no other outcome is, whatever it names', () => {
    expect(foundOf({ outcome: 'not_mcp', connector: 'fixture-rest' })).toBe('connector')
    expect(foundOf({ outcome: 'not_mcp', connector: null })).toBe('refused')
    for (const o of DetectOutcomeSchema.options.filter(x => x !== 'not_mcp')) expect(foundOf({ outcome: o, connector: 'fixture-rest' }), o).not.toBe('connector')
  })
  test('every state is a step: waiting for a login or a key is the sign-in step, a credential with no confirmed tool is the review, live is done', () => {
    expect(ConnectionStateSchema.options.map(s => [s, stepOfState(s)])).toEqual([
      ['waiting_signin', 'signin'], ['waiting_key', 'signin'], ['needs_review', 'review'], ['live', 'connected'], ['sign_in_again', 'signin'], ['needs_key', 'signin'], ['unavailable', 'review'],
    ])
  })
})

describe('the key\'s place', () => {
  test('the common one reads as it is sent; the hub\'s header rules are checked first', () => {
    expect(keyPlaceLine({ header: 'Authorization', prefix: 'Bearer ' })).toBe('Authorization: Bearer <key>')
    expect(keyPlaceLine({ header: 'X-Api-Key', prefix: '' })).toBe('X-Api-Key: <key>')
    expect(keyPlaceProblem({ header: 'Authorization', prefix: 'Bearer ' })).toBeNull()
    expect(keyPlaceProblem({ header: 'X-Api-Key', prefix: '' })).toBeNull()
    for (const header of ['Host', 'host', 'Content-Length', 'Cookie', 'Mcp-Session-Id', 'mcp-protocol-version', 'Bad Header', '', 'a'.repeat(65)]) {
      expect(keyPlaceProblem({ header, prefix: '' }), header).not.toBeNull()
    }
    expect(keyPlaceProblem({ header: 'Authorization', prefix: 'Basic' })).toBe('Use a word and a space, such as "Bearer ".')
    // The hub's own rule for the Authorization prefix: a letter first, then letters, digits and hyphens, then one space.
    for (const ok of ['Bearer ', 'Token ', 'Api-Key ', 'B2 ']) expect(keyPlaceProblem({ header: 'Authorization', prefix: ok }), ok).toBeNull()
    for (const bad of ['', '2fa ', '.x ', '~x ', '+x ', 'a_b ', 'a.b ', ' Bearer ', 'Bearer  ', 'Bearer']) expect(keyPlaceProblem({ header: 'Authorization', prefix: bad }), bad).toBe('Use a word and a space, such as "Bearer ".')
    expect(keyPlaceProblem({ header: 'X-Key', prefix: 'a\nb' })).toBe('The prefix is 32 plain characters at most.')
  })
})

describe('the defaults on connect, as the hub gave them', () => {
  test('only before any tool was confirmed; the lists follow `start`, a tool the hub left out is named apart with its reason, and only confirmable tools are sent', () => {
    const tools = [
      tool('b_read', { class: 'read', start: 'read' }), tool('a_read', { class: 'read', start: 'read' }), tool('capped', { class: 'read', start: 'off' }),
      tool('send', { class: 'send', start: 'ask' }), tool('drop', { class: 'destructive', start: 'off' }), tool('gone_one', { hidden: 'gone', start: null }),
      tool('wide', { hidden: 'rejected', start: null, rejectedWhy: 'schema_too_wide' }), tool('bad_name', { hidden: 'rejected', start: null, rejectedWhy: 'name' }),
    ]
    expect(firstConnect(tools)).toBe(true)
    expect(firstConnect([...tools, tool('done', { mode: 'off', confirmedHash: hash(4) })])).toBe(false)
    // The review's groups are the Permissions tab's (by class), each tool at the level its start means.
    const g = reviewGroups(tools, {})
    expect([g.read, g.write].map(l => l.map(r => [r.name, r.level]))).toEqual([[['a_read', 'allow'], ['b_read', 'allow'], ['capped', 'blocked']], [['drop', 'blocked'], ['send', 'approve']]])
    expect(rejectedTools(tools).map(t => [t.name, t.rejectedWhy])).toEqual([['bad_name', 'name'], ['wide', 'schema_too_wide']])
    expect(defaultTools(tools).map(t => t.name)).toEqual(['b_read', 'a_read', 'capped', 'send', 'drop'])
  })
  test('a first connect takes the defaults with no review: reads allowed, every other tool (one the server left unclassed too) asks each time, and only confirmable tools are sent', () => {
    const tools = [
      tool('get_order', { class: 'read', readOnlyHint: true, start: 'read' }), tool('send_sms', { class: 'send', start: 'ask' }),
      tool('unclassed', { class: 'write', readOnlyHint: null, start: 'ask' }), tool('gone_one', { hidden: 'gone', start: null }),
    ]
    const d = connectDefaults(tools)!
    expect(d.body).toEqual({ defaults: [{ name: 'get_order', defHash: hash(9) }, { name: 'send_sms', defHash: hash(8) }, { name: 'unclassed', defHash: hash(9) }] })
    expect(d.counts).toEqual({ read: 1, write: 0, ask: 2, off: 0 })
    // After connect an Admin reviews (a changed or new tool), and a list with nothing to confirm is said, never sent.
    expect(connectDefaults([...tools, tool('done', { mode: 'read', confirmedHash: hash(4) })])).toBeNull()
    expect(connectDefaults([tool('gone_one', { hidden: 'gone', start: null })])).toBeNull()
  })
  test('the connected line counts every tool the agent can use (a blocked one is not), and says the whole team can only for a team connection', () => {
    expect(usableLine('Desk', countModes(['read', 'read', 'ask', 'off']), false)).toBe('Your Inhouse agent can use 3 Desk tools, for the whole team.')
    expect(usableLine('Desk', countModes(['write']), true)).toBe('Your Inhouse agent can use 1 Desk tool.')
    // A server that marks nothing read-only is usable all the same: each use asks first.
    expect(usableLine('Desk', countModes(['ask', 'ask']), false)).toBe('Your Inhouse agent can use 2 Desk tools, for the whole team.')
    expect(usableLine('Desk', countModes(['off']), false)).toBe("Your Inhouse agent can't use any Desk tools yet.")
    expect(startTally(2, 1, 0)).toBe('2 always allowed, 1 needs approval, 0 blocked')
  })
})

describe('a credential before it is sent', () => {
  test('a key or secret is 1 to the limit of printable characters with no space, checked with a plain message that never echoes it', () => {
    expect(credentialProblem('abc-DEF_123', 4096)).toBeNull()
    expect(credentialProblem('a'.repeat(4096), 4096)).toBeNull()
    for (const bad of ['two words', 'tab\there', 'new\nline', 'caf\u00e9', 'a'.repeat(4097)]) {
      const p = credentialProblem(bad, 4096)
      expect(p, bad).toBe("That has a space or a character we can't send. Paste it again.")
      expect(p).not.toContain(bad)
    }
    expect(credentialProblem('a'.repeat(513), 512)).not.toBeNull()
    expect(credentialProblem('', 4096)).toBeNull()
  })
})

describe('the steps window\'s words', () => {
  const base = { name: 'GitHub', kind: 'signin' as const, renew: null, keyInstead: false, leaving: false, loginHost: 'github.com', line: null }
  test('the line under the title says what was found, what a renewal asks or where the browser goes, the key choice first', () => {
    expect(foundSub(base)).toBe('Found it. Sign in with your GitHub account.')
    expect(foundSub({ ...base, kind: 'app' })).toBe("Found it. GitHub needs your team's own app.")
    expect(foundSub({ ...base, kind: 'key' })).toBe('Found it. GitHub connects with an API key.')
    expect(foundSub({ ...base, line: 'Your tickets and customers.' })).toBe('Your tickets and customers.')
    expect(foundSub({ ...base, renew: 'signin' })).toBe('GitHub signs in with your GitHub account.')
    expect(foundSub({ ...base, leaving: true })).toBe('Opening github.com.')
    expect(foundSub({ ...base, leaving: true, keyInstead: true, kind: 'app' })).toBe('Use your GitHub API key instead of signing in.')
  })
  test('where to find an app or a key: GitHub\'s own places for GitHub, the usual place anywhere else', () => {
    expect(appWhere('github.com', 'GitHub')).toContain('OAuth Apps')
    expect(appWhere('auth.kestreldesk.com', 'Kestreldesk')).toContain("auth.kestreldesk.com's developer settings")
    expect(appWhere(null, 'Kestreldesk')).toContain("Kestreldesk's developer settings")
    expect(keyWhere('api.githubcopilot.com', 'GitHub')).toContain('Fine-grained tokens')
    expect(keyWhere('mcp.kestreldesk.com', 'Kestreldesk')).toContain("In Kestreldesk's settings")
  })
})
