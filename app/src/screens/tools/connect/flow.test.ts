// The connect screens' pure rules. Ways they could break, written first:
//  - a pasted address is sent as something detect refuses (a query, a user part, http), or fixed quietly instead of refused in words;
//  - a host names a tool with a reserved word or no letters, so the first Continue is refused for a name the team never typed;
//  - the review sends a tool the hub left out, a tool twice, or a tool at a hash it wasn't shown at, or marks a write as a read;
//  - the two lists move a row when its box is checked, or lose a tool;
//  - the mirrors drift: the reserved slugs, the known-server settings, the closed lists of states and outcomes;
//  - a key goes under a header the hub refuses, or its place is shown as something other than where it goes.
import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { CONNECT_REASON_TEXT } from '../../../../shared/connect-reasons'
import { ConnectionStateSchema, DetectInputSchema, DetectOutcomeSchema, RESERVED_CONNECTION_SLUGS } from '../../../../shared/contract/connections'
import type { ConnectionTool } from '../../../agent/types'
import {
  RESERVED_SLUGS, STEP_IDS, credentialProblem, confirmTools, foundOf, groupTools, hostOf, keyPlaceLine, detailsOk, keyPlaceProblem, movedTo, nameOfHost, nameProblem, parseAddress, settingsFor, shortAddress, signInChanges,
  signInHost, slugOfId, slugOfName, startMarks, stepOfState, summaryOf, tally, firstConnect, startGroups, startTally, defaultTools, countModes, countsLine, connectedLine,
} from './flow'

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
  test('a host names the tool by its first useful label', () => {
    expect(nameOfHost('mcp.kestreldesk.com')).toBe('Kestreldesk')
    expect(nameOfHost('parcelwise.com')).toBe('Parcelwise')
    expect(nameOfHost('api.ledgerline.io:8443')).toBe('Ledgerline')
    expect(nameOfHost('helpdesk.mcp-fixtures.example.com')).toBe('Helpdesk')
    expect(nameOfHost('localhost')).toBe('Localhost')
    expect(nameOfHost('')).toBe('')
  })
  test("Slack's own server is named so it can be saved: its name is not the reserved slug, and every reserved host label is still refused", () => {
    for (const host of ['mcp.slack.com', 'slack.com', 'mcp.slack.com:443']) {
      const name = nameOfHost(host)
      expect(name, host).toBe('Slack workspace')
      expect(detailsOk(name, ''), host).toBe(true)
      expect(slugOfName(name)).toBe('slackworkspace')
    }
    expect(detailsOk('Slack', '')).toBe(false)
    // Any other host whose label is a reserved slug still lands on a name the screen refuses in words (and so must show them).
    expect(nameProblem(nameOfHost('mcp.code.example.com'))).toBe('Inhouse already uses that name.')
    expect(nameProblem(nameOfHost('slack.example.com'))).toBe('Inhouse already uses that name.')
  })
  test('the slug is the name\'s letters and digits, 24 at most; reserved, short and number-first names are refused in words', () => {
    expect(slugOfName("Kestrel Desk & Co's")).toBe('kestreldeskcos')
    expect(slugOfName('x'.repeat(50))).toHaveLength(24)
    expect(nameProblem('Kestrel Desk')).toBeNull()
    expect(nameProblem('Slack')).toBe('Inhouse already uses that name.')
    expect(nameProblem('Shopify')).toBe('Inhouse already uses that name.')
    expect(nameProblem('A')).toBe('Use at least 2 letters or numbers, and start with a letter.')
    expect(nameProblem('7eleven')).toBe('Use at least 2 letters or numbers, and start with a letter.')
    expect(nameProblem('')).toMatch(/^Start with a letter or number/)
    expect(nameProblem('a'.repeat(41))).toMatch(/^Start with a letter or number/)
    expect(nameProblem('<b>x</b>')).toMatch(/^Start with a letter or number/)
    // A region, a pair or a plan: the marks a real tool's name carries; brackets, braces, backticks and line breaks stay out.
    for (const ok of ['HubSpot (EU)', 'Zapier + Gmail', 'Stripe, test', 'Notion: Sales', 'Sales/Ops']) expect(nameProblem(ok), ok).toBeNull()
    for (const bad of ['Notion [EU]', 'Notion {x}', 'Notion `x`', 'Notion\nx', 'Notion; x']) expect(nameProblem(bad), bad).toMatch(/^Start with a letter or number/)
  })
  test('the reserved slugs are the contract\'s, and an id round-trips only for a well-formed slug', () => {
    expect([...RESERVED_SLUGS].sort()).toEqual([...RESERVED_CONNECTION_SLUGS].sort())
    expect(slugOfId('mcp:kestrel')).toBe('kestrel')
    for (const bad of ['slack:workspace', 'mcp:', 'mcp:K', 'mcp:a', 'mcp:a-b', 'mcp:kestrel:x']) expect(slugOfId(bad), bad).toBeNull()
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
      { label: 'Token address', was: 'id.example.com/token', now: 'id2.example.com/token' },
      { label: 'Registration', was: 'None', now: 'id.example.com/register' },
    ])
    expect(signInChanges(before, { ...before, metadata: [] })).toEqual([{ label: 'Details read from', was: 'a.example.com/.well-known/oauth-protected-resource/mcp', now: 'None' }])
  })

  test('signInChanges reads an address spelled another way as no change: a pathless one with or without its `/`, metadata in another order', () => {
    const meta = ['https://a.example.com/.well-known/oauth-protected-resource/mcp', 'https://a.example.com/.well-known/oauth-protected-resource']
    const stored = { metadata: meta, issuer: 'https://id.example.com/', authorize: 'https://id.example.com/authorize', token: 'https://id.example.com/token', registration: null, revoke: null }
    expect(signInChanges(stored, { ...stored, issuer: 'https://id.example.com', metadata: [...meta].reverse() })).toEqual([])
    expect(signInChanges(stored, { ...stored, issuer: 'https://id2.example.com' })).toEqual([{ label: 'Login server', was: 'id.example.com', now: 'id2.example.com' }])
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
    expect(STEP_IDS).toEqual(['address', 'signin', 'review', 'connected'])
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
    const g = startGroups(tools)
    expect([g.on, g.ask, g.off].map(l => l.map(t => t.name))).toEqual([['a_read', 'b_read'], ['send'], ['capped', 'drop']])
    expect(g.rejected.map(t => [t.name, t.rejectedWhy])).toEqual([['bad_name', 'name'], ['wide', 'schema_too_wide']])
    expect(defaultTools(tools).map(t => t.name)).toEqual(['b_read', 'a_read', 'capped', 'send', 'drop'])
  })
  test('the counts in words: only what is there, and nothing at all says so', () => {
    expect(countsLine(countModes(['read', 'read', 'off']))).toBe('2 always allowed, 1 blocked.')
    expect(countsLine(countModes(['read', 'write', 'ask', 'ask']))).toBe('2 always allowed, 2 need approval.')
    expect(countsLine(countModes(['ask']))).toBe('1 needs approval.')
    expect(countsLine(countModes([]))).toBe('Nothing is allowed yet.')
    expect(connectedLine('Desk', countModes(['off']))).toBe("Your Inhouse agent can't use anything in Desk yet. 1 tool is blocked until an admin allows it from the tool's page.")
    // A server that marks nothing read-only is usable all the same: each use asks first, and the line says so.
    expect(connectedLine('Desk', countModes(['ask', 'ask']))).toBe('Your Inhouse agent can use Desk now. 2 tools need approval before each use.')
    expect(connectedLine('Desk', countModes(['read', 'ask']))).toBe('Your Inhouse agent can read Desk now. 1 tool needs approval before each use.')
    expect(startTally(2, 1, 0)).toBe('2 always allowed, 1 needs approval, 0 blocked')
  })
})

describe('the review', () => {
  const tools = [
    tool('list_tickets', { readOnlyHint: true }), tool('get_ticket', { readOnlyHint: true, mode: 'read', confirmedHash: hash(5), defHash: hash(5) }), tool('send_reply', { readOnlyHint: false }), tool('close_ticket'),
    tool('gone_one', { hidden: 'gone' }), tool('bad_one', { hidden: 'rejected' }), tool('moved', { hidden: 'changed', readOnlyHint: true }),
  ]
  test('a tool starts as a read only when it was confirmed a read at this definition: a new one starts unchecked, whatever its class, and a changed one starts again', () => {
    const marks = startMarks([
      tool('a', { readOnlyHint: true }), tool('b', { readOnlyHint: false }), tool('c'),
      tool('d', { readOnlyHint: false, mode: 'read', confirmedHash: hash(1), defHash: hash(1) }),
      tool('e', { readOnlyHint: true, mode: 'write', confirmedHash: hash(2), defHash: hash(2) }),
      tool('f', { readOnlyHint: true, mode: 'read', confirmedHash: hash(3), defHash: hash(4) }),
      tool('g', { hidden: 'gone', readOnlyHint: true }),
    ])
    expect(marks).toEqual({ a: false, b: false, c: false, d: true, e: false, f: false })
  })
  test('the lists keep the starting grouping; a rejected tool is named apart and a gone one is in no list; the tally follows the boxes', () => {
    const start = startMarks(tools)
    const g = groupTools(tools, start)
    expect(g.reads.map(t => t.name)).toEqual(['get_ticket'])
    expect(g.writes.map(t => t.name)).toEqual(['close_ticket', 'list_tickets', 'moved', 'send_reply'])
    expect(g.rejected.map(t => t.name)).toEqual(['bad_one'])
    // Control: a box checked later changes the tally and not the lists (the caller passes the starting marks to the lists).
    const later = { ...start, send_reply: true, list_tickets: true, get_ticket: false }
    expect(groupTools(tools, start).reads.map(t => t.name)).toEqual(['get_ticket'])
    expect(tally(tools, later)).toEqual({ reads: 2, writes: 3 })
  })
  test('the confirm names every tool the person saw, once, at the hash they saw, and none the hub left out', () => {
    const marks = { ...startMarks(tools), send_reply: true }
    const sent = confirmTools(tools, marks)
    expect(sent.map(t => t.name).sort()).toEqual(['close_ticket', 'get_ticket', 'list_tickets', 'moved', 'send_reply'])
    expect(sent.find(t => t.name === 'send_reply')).toEqual({ name: 'send_reply', defHash: tools[2]!.defHash, mode: 'read' })
    // A write starts Ask each time; only one already On at this same definition stays On.
    expect(sent.find(t => t.name === 'close_ticket')!.mode).toBe('ask')
    expect(sent.some(t => t.name === 'gone_one' || t.name === 'bad_one')).toBe(false)
  })
  test('a review never turns a write On: only a tool On at the definition shown stays On, a changed one goes back to Ask each time', () => {
    const on = tool('send_reply', { mode: 'write', confirmedHash: hash(10), defHash: hash(10) })
    const moved = tool('close_ticket', { mode: 'write', confirmedHash: hash(1), defHash: hash(12), hidden: 'changed' })
    const asks = tool('add_note', { mode: 'ask', confirmedHash: hash(8), defHash: hash(8) })
    const marks = startMarks([on, moved, asks])
    expect(marks).toEqual({ send_reply: false, close_ticket: false, add_note: false })
    expect(confirmTools([on, moved, asks], marks).map(t => [t.name, t.mode])).toEqual([['send_reply', 'write'], ['close_ticket', 'ask'], ['add_note', 'ask']])
  })
  test('a rebind (the generation moved, the hash didn\'t) never carries On forward: the changed tool goes back to Ask each time', () => {
    const rebound = tool('send_reply', { mode: 'write', confirmedHash: hash(10), defHash: hash(10), hidden: 'changed' })
    const marks = startMarks([rebound])
    expect(marks).toEqual({ send_reply: false })
    expect(confirmTools([rebound], marks)).toEqual([{ name: 'send_reply', defHash: hash(10), mode: 'ask' }])
  })
  test('property: whatever the boxes, the confirm sends each open tool once as a read exactly when its box is checked, and the tally agrees', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.boolean(), fc.constantFrom(null, 'changed', 'gone', 'rejected' as const), fc.boolean()), { minLength: 1, maxLength: 25 }), rows => {
      const ts = rows.map(([hint, hidden], i) => tool(`t${i}`, { readOnlyHint: hint, hidden }))
      const marks: Record<string, boolean> = {}
      rows.forEach(([, hidden, box], i) => { if (hidden === null || hidden === 'changed') marks[`t${i}`] = box })
      const sent = confirmTools(ts, marks)
      expect(new Set(sent.map(s => s.name)).size).toBe(sent.length)
      for (const s of sent) expect(s.mode === 'read', s.name).toBe(marks[s.name] === true)
      expect(sent.filter(s => s.mode === 'read').length).toBe(tally(ts, marks).reads)
      expect(sent.length).toBe(tally(ts, marks).reads + tally(ts, marks).writes)
    }), { numRuns: 300 })
  })
  test('a row\'s text is the whole description, else the title (Wasim, 2026-11-29: nothing truncates)', () => {
    expect(summaryOf({ title: 'T', description: 'First line.\nSecond line.' })).toBe('First line.\nSecond line.')
    expect(summaryOf({ title: 'Only title', description: '' })).toBe('Only title')
    expect(summaryOf({ title: 'T', description: '  \n ' })).toBe('T')
    expect(summaryOf({ title: null, description: '' })).toBe('')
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
