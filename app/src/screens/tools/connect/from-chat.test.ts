// @vitest-environment jsdom
// A chat card's one-click catalog connect, and the way back to the chat. Ways it could mislead, written first:
//  - the click signs in somewhere other than the host the card named (a detect answer, or a sign-in page, on another host);
//  - a connection already set up under the name, at another address, is used (or overwritten) as if it were the entry;
//  - the return starts a second sign-in, or a review after connect is confirmed with the defaults;
//  - "connected" is said for a connection that isn't live, or "reads on" for reads the hub didn't turn on;
//  - the session's way back is trusted beyond its shape, or outlives its card.
import { describe, expect, test, vi } from 'vitest'
import type { ConnectionDetail, ConnectionTool, ConnectionsClient, DetectAnswer } from '../../../agent/types'
import { AgentError } from '../../../agent/types'
import { catalogEntry } from '../../../../shared/catalog'
import type { CatalogEntry } from '../../../../shared/catalog'
import { NOT_FOUND } from '../../../../shared/contract/error-codes'
import { STOP_TEXT, connectCatalog, connectedSummary, entryLoginHost, proposalName } from './from-chat'
import { chatConnectFor, connectedFor, forgetChatConnect, readChatConnect, rememberChatConnect, rememberConnected } from './pending'

const KLAVIYO = catalogEntry('klaviyo') as CatalogEntry
const DEST = { mcp: KLAVIYO.endpoint, metadata: [], issuer: KLAVIYO.signIn.issuer, authorize: KLAVIYO.signIn.authorize, token: KLAVIYO.signIn.token, registration: KLAVIYO.signIn.registration, revoke: null }
const found = (o: Partial<DetectAnswer> = {}): DetectAnswer => ({ outcome: 'signin', reason: null, era: null, destinations: DEST, connector: null, ...o })
const conn = (o: Partial<ConnectionDetail> = {}): ConnectionDetail => ({
  id: 'mcp:klaviyo', slug: 'klaviyo', name: 'Klaviyo', about: '', generation: 1, rev: 1, transport: 'https', path: 'signin', connector: null, destinations: DEST,
  era: null, settings: {}, trusted: false, paused: false, state: 'waiting_signin', list: null, ...o,
})
const tool = (name: string, read: boolean, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
  name, hubName: `klaviyo_${name}`, title: null, description: '', inputSchema: {}, defHash: `h_${name}`, mode: 'new', confirmedHash: null, hidden: null, readOnlyHint: read,
  class: read ? 'read' : 'write', start: read ? 'read' : 'ask', ...o,
})
const TOOLS = [tool('get_lists', true), tool('get_profiles', true), tool('create_campaign', false)]

function client(o: Partial<Record<keyof ConnectionsClient, unknown>> = {}) {
  const c = {
    read: vi.fn(async () => { throw new AgentError(NOT_FOUND, 'Not found.') }),
    detect: vi.fn(async () => found()),
    prepare: vi.fn(async () => conn()),
    startSignIn: vi.fn(async () => ({ authorizeUrl: 'https://mcp.klaviyo.com/authorize?state=s', host: 'mcp.klaviyo.com', expiresAt: { iso: '', ms: 0 } })),
    tools: vi.fn(async () => ({ generation: 2, rev: 3, list: null, manifest: false, tools: TOOLS })),
    confirmTools: vi.fn(async () => ({})),
    giveCredential: vi.fn(),
    ...o,
  }
  return c as unknown as ConnectionsClient & typeof c
}

describe('connectCatalog', () => {
  test("a first click sets the entry up at its own address and signs in at the host the card named", async () => {
    const c = client()
    const step = await connectCatalog(c, KLAVIYO, { leave: true })
    expect(step).toEqual({ signIn: 'https://mcp.klaviyo.com/authorize?state=s', connection: conn() })
    expect(c.detect).toHaveBeenCalledWith(KLAVIYO.endpoint)
    expect(c.prepare).toHaveBeenCalledWith(expect.objectContaining({ slug: 'klaviyo', name: 'Klaviyo', binding: expect.objectContaining({ transport: 'https', path: 'signin', destinations: DEST }) }))
    expect(entryLoginHost(KLAVIYO)).toBe('mcp.klaviyo.com')
  })

  test.each([
    ['detect names another login host', { detect: vi.fn(async () => found({ destinations: { ...DEST, authorize: 'https://login.example.net/authorize' } })) }],
    ['detect says it needs a key', { detect: vi.fn(async () => found({ outcome: 'key' })) }],
  ])('%s: nothing is set up, and the card says to connect it from Connectors', async (_, o) => {
    const c = client(o)
    const step = await connectCatalog(c, KLAVIYO, { leave: true })
    expect(step).toEqual({ stop: 'moved', open: 'connect', connection: null })
    expect(c.prepare).not.toHaveBeenCalled()
    expect(c.startSignIn).not.toHaveBeenCalled()
  })

  test.each([
    ['another host than the step named', { authorizeUrl: 'https://evil.example/authorize', host: 'mcp.klaviyo.com' }],
    ['a host that disagrees with its own address', { authorizeUrl: 'https://mcp.klaviyo.com/authorize', host: 'evil.example' }],
    ['a page that is not https', { authorizeUrl: 'http://mcp.klaviyo.com/authorize', host: 'mcp.klaviyo.com' }],
    ['no address at all', { authorizeUrl: 'not a url', host: 'mcp.klaviyo.com' }],
  ])('a sign-in page on %s is never left for', async (_, s) => {
    const c = client({ startSignIn: vi.fn(async () => ({ ...s, expiresAt: { iso: '', ms: 0 } })) })
    expect(await connectCatalog(c, KLAVIYO, { leave: true })).toEqual({ stop: 'moved', open: 'tool', connection: conn() })
  })

  test('a connection already named for it, at another address, is left alone', async () => {
    const other = conn({ destinations: { ...DEST, mcp: 'https://mcp.example.org/mcp' } })
    const c = client({ read: vi.fn(async () => other) })
    expect(await connectCatalog(c, KLAVIYO, { leave: true })).toEqual({ stop: 'elsewhere', open: 'tool', connection: other })
    expect(c.prepare).not.toHaveBeenCalled()
    expect(c.startSignIn).not.toHaveBeenCalled()
  })

  test('a failed read is told, never taken as "not set up"', async () => {
    const c = client({ read: vi.fn(async () => { throw new AgentError('unavailable', 'Down.') }) })
    await expect(connectCatalog(c, KLAVIYO, { leave: true })).rejects.toThrow('Down.')
    expect(c.prepare).not.toHaveBeenCalled()
  })

  test("back from the sign-in: the hub's defaults are confirmed, reads on, and it is connected", async () => {
    const reads = [conn({ state: 'needs_review' }), conn({ state: 'live' })]
    // What the hub applied, read back after the confirm: one read it kept off, not the two reads that were sent.
    const after = [tool('get_lists', true, { mode: 'read' }), tool('get_profiles', true, { mode: 'off' }), tool('create_campaign', false, { mode: 'off' })]
    const lists = [TOOLS, after]
    const c = client({ read: vi.fn(async () => reads.shift()), tools: vi.fn(async () => ({ generation: 2, rev: 3, list: null, manifest: false, tools: lists.shift() })) })
    const step = await connectCatalog(c, KLAVIYO, { leave: false })
    expect(c.confirmTools).toHaveBeenCalledWith('mcp:klaviyo', { generation: 2, ifRev: 3, defaults: TOOLS.map(t => ({ name: t.name, defHash: t.defHash })) })
    expect(step).toEqual({ connected: conn({ state: 'live' }), counts: { read: 1, write: 0, ask: 0, off: 2 } })
    expect(c.startSignIn).not.toHaveBeenCalled()
    expect(c.detect).not.toHaveBeenCalled()
  })

  test('the return never starts a sign-in: one that did not finish says so', async () => {
    const c = client({ read: vi.fn(async () => conn()) })
    expect(await connectCatalog(c, KLAVIYO, { leave: false })).toEqual({ stop: 'unfinished', open: 'connect', connection: conn() })
    expect(c.startSignIn).not.toHaveBeenCalled()
    // Nor does a return whose connection is gone set one up.
    const none = client()
    expect(await connectCatalog(none, KLAVIYO, { leave: false })).toEqual({ stop: 'unfinished', open: 'connect', connection: null })
    expect(none.detect).not.toHaveBeenCalled()
  })

  test('a review after connect is the Admin\'s own: never the defaults', async () => {
    const c = client({ read: vi.fn(async () => conn({ state: 'needs_review' })), tools: vi.fn(async () => ({ generation: 2, rev: 3, list: null, manifest: false, tools: [tool('get_lists', true, { confirmedHash: 'h', mode: 'read' }), tool('new_one', true)] })) })
    expect(await connectCatalog(c, KLAVIYO, { leave: false })).toEqual({ stop: 'reviewFirst', open: 'connect', connection: conn({ state: 'needs_review' }) })
    expect(c.confirmTools).not.toHaveBeenCalled()
  })

  test('saved but not live is not "connected"', async () => {
    const reads = [conn({ state: 'needs_review' }), conn({ state: 'unavailable' })]
    const c = client({ read: vi.fn(async () => reads.shift()) })
    expect(await connectCatalog(c, KLAVIYO, { leave: false })).toEqual({ stop: 'notLive', open: 'tool', connection: conn({ state: 'unavailable' }) })
  })

  test('already live: counted from the tools it lists, nothing confirmed again', async () => {
    const c = client({ read: vi.fn(async () => conn({ state: 'live' })), tools: vi.fn(async () => ({ generation: 2, rev: 3, list: null, manifest: false, tools: [tool('a', true, { mode: 'read' }), tool('b', false, { mode: 'off' }), tool('c', true, { mode: 'new' }), tool('d', true, { mode: 'read', hidden: 'gone' })] })) })
    expect(await connectCatalog(c, KLAVIYO, { leave: true })).toEqual({ connected: conn({ state: 'live' }), counts: { read: 1, write: 0, ask: 0, off: 1 } })
    expect(c.confirmTools).not.toHaveBeenCalled()
  })
})

describe('what the card says', () => {
  test('connected, in one line, from what the hub applied: never "on" when no read is', () => {
    expect(connectedSummary({ read: 8, write: 0, ask: 0, off: 4 })).toBe('Connected. 12 actions, 8 reads on.')
    expect(connectedSummary({ read: 1, write: 0, ask: 0, off: 0 })).toBe('Connected. 1 action, 1 read on.')
    expect(connectedSummary({ read: 0, write: 0, ask: 0, off: 12 })).toBe('Connected. 12 actions, all blocked. Allow what you need on its page in Connectors.')
    // No tool marked read-only: every one needs approval, and none has to be turned on first.
    expect(connectedSummary({ read: 0, write: 0, ask: 2, off: 1 })).toBe('Connected. 3 actions, each use asks first.')
  })
  test('an address card says the tool by name, where the card only knew a host', () => {
    expect(connectedSummary({ read: 2, write: 0, ask: 0, off: 0 }, 'Acme Ops')).toBe('Connected Acme Ops. 2 actions, 2 reads on.')
  })
  test('every stop says where to carry on, with no dash', () => {
    for (const f of Object.values(STOP_TEXT)) expect(f('Klaviyo')).toMatch(/^[^—–]+\.$/)
  })
  test("a tool's name: the catalog's, else only where it is (never a name made up from the host)", () => {
    expect(proposalName({ kind: 'catalog', catalogKey: 'klaviyo' })).toBe('Klaviyo')
    expect(proposalName({ kind: 'address', address: 'https://mcp.acme.io/mcp', host: 'mcp.acme.io' })).toBe('the tool at mcp.acme.io')
  })
})

describe('the way back to the chat', () => {
  const CARD = { chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE', questionId: 'q_CCCCCCCCCCCCCCCCCCCCCC', slug: 'klaviyo', kind: 'catalog' as const }
  test('kept for its slug, then forgotten', () => {
    sessionStorage.clear()
    rememberChatConnect(CARD)
    expect(readChatConnect()).toEqual(CARD)
    expect(chatConnectFor('klaviyo')).toEqual(CARD)
    expect(chatConnectFor('notion')).toBeNull()
    forgetChatConnect()
    expect(readChatConnect()).toBeNull()
  })
  test.each([
    ['a chat id with a slash', { ...CARD, chatId: 'c_/../x' }],
    ['a question id of another shape', { ...CARD, questionId: 'x' }],
    ['a slug that is not one', { ...CARD, slug: 'Klaviyo!' }],
    ['an address card with no address', { ...CARD, kind: 'address' }],
    ['another kind', { ...CARD, kind: 'job' }],
  ])('%s is never read back', (_, v) => {
    sessionStorage.setItem('inhouse.connect-chat', JSON.stringify(v))
    expect(readChatConnect()).toBeNull()
  })
  test('text that is not JSON is never read back', () => {
    sessionStorage.setItem('inhouse.connect-chat', '{')
    expect(readChatConnect()).toBeNull()
  })
})

describe('what a chat card connected', () => {
  const NOTE = { questionId: 'q_CCCCCCCCCCCCCCCCCCCCCC', id: 'mcp:acmeops', name: 'Acme Ops', counts: { read: 3, write: 0, ask: 1, off: 0 } }
  test('kept for its card, newest last, and replaced when the same card connects again', () => {
    sessionStorage.clear()
    rememberConnected(NOTE)
    rememberConnected({ ...NOTE, name: 'Acme Ops 2' })
    expect(connectedFor(NOTE.questionId)).toEqual({ ...NOTE, name: 'Acme Ops 2' })
    expect(connectedFor('q_DDDDDDDDDDDDDDDDDDDDDD')).toBeNull()
  })
  test.each([
    ['an id that is not a connection', { ...NOTE, id: 'shopify' }],
    ['a name that is too long', { ...NOTE, name: 'x'.repeat(41) }],
    ['a count that is not a whole number', { ...NOTE, counts: { ...NOTE.counts, read: 1.5 } }],
    ['a question id of another shape', { ...NOTE, questionId: 'x' }],
  ])('%s is never read back', (_, v) => {
    sessionStorage.setItem('inhouse.connect-done', JSON.stringify([v]))
    expect(connectedFor(NOTE.questionId)).toBeNull()
  })
})
