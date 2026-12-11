// The demo's tools connected by address (the demo shows only what a brand's people see). Ways it could break,
// written first:
//  - the calls that set a tool up (detect, prepare, confirming tools) resolve in the demo, so a page that finds its way there shows a fake
//    connection, or refuse with a notice the person didn't ask for, or with something the screen can't say in its own words;
//  - the Admin's own step starts a sign-in, sends or keeps a key, or moves the sample connection on: it must refuse, and leave it as it was;
//  - the list's summary (tools.json) and the page's read (connections.json) say different states, paths or changed counts, so the row and
//    the page disagree;
//  - a Member reads a connection (its tools, as route 168, they read), or a scenario that has no tools connected (the first day, the morning check still reading, the hub
//    unable to answer) still lists or answers one;
//  - the changed tool isn't hidden in the snapshot the page reads, or the page's notice has nothing to count.
import { describe, expect, it, vi } from 'vitest'
import connectionsRaw from '@sample/connections.json'
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
const { MockAgent } = await import('./mock')
const { AgentError } = await import('./types')

const LARK = 'mcp:larkdesk'
const LEDGER = 'mcp:ledgerline'
const sample = connectionsRaw.connections as unknown as Record<string, { detail: { state: string; path: string; trusted: boolean }; tools: { hidden: string | null; mode: string }[] }>

describe('the calls that set a tool up are refused in the demo', () => {
  it('detect, prepare, confirming tools and trusting reject with an unavailable AgentError, and no notice is sent', async () => {
    const a = new MockAgent()
    const sent: unknown[] = []
    a.onNotice(n => sent.push(n))
    const calls: [string, () => Promise<unknown>][] = [
      ['detect', () => a.connections.detect('https://mcp.example.com/mcp')],
      ['prepare', () => a.connections.prepare({ slug: 'example', name: 'Example', about: '', binding: { transport: 'connector', connector: 'example', settings: {} } })],
      ['confirmTools', () => a.connections.confirmTools(LARK, { generation: 1, ifRev: 1, tools: [{ name: 'a', defHash: '0'.repeat(64), mode: 'read' }] })],
      ['setTrusted', () => a.connections.setTrusted(LARK, { trusted: true, ifRev: 1 })],
    ]
    for (const [name, call] of calls) {
      const e = await call().then(() => null, (x: unknown) => x)
      expect(e, name).toBeInstanceOf(AgentError)
      expect((e as InstanceType<typeof AgentError>).code, name).toBe('unavailable')
      expect((e as Error).message, name).toBe("Connecting a tool by address isn't available in this demo.")
    }
    expect(sent).toEqual([])
  })
})

describe('the Admin\'s step is a refusing stub', () => {
  it('starting a sign-in and giving a key each reject in their own plain words, with no notice, and the connection stays as it was', async () => {
    const a = new MockAgent()
    const sent: unknown[] = []
    a.onNotice(n => sent.push(n))
    const before = await a.connections.read(LEDGER)
    const signIn = await a.connections.startSignIn(LEDGER).then(() => null, (x: unknown) => x)
    const key = await a.connections.giveCredential(LEDGER, { kind: 'key', key: 'not-a-real-key' }).then(() => null, (x: unknown) => x)
    expect(signIn).toBeInstanceOf(AgentError)
    expect(key).toBeInstanceOf(AgentError)
    expect([(signIn as Error).message, (key as Error).message]).toEqual(["Signing in isn't available in this demo.", "Saving a key isn't available in this demo."])
    expect([(signIn as InstanceType<typeof AgentError>).code, (key as InstanceType<typeof AgentError>).code]).toEqual(['unavailable', 'unavailable'])
    expect(sent).toEqual([])
    expect(await a.connections.read(LEDGER)).toEqual(before)
    expect(a.read().tools.details[LEDGER]?.connection?.state).toBe('waiting_signin')
  })
})

describe('the tools connected by address, as an Admin reads them', () => {
  it('the list holds both, in no `connected` list, with a summary that says what the page reads', async () => {
    const a = new MockAgent()
    const t = a.read().tools
    expect(Object.keys(t.details).filter(k => t.details[k]!.connection !== undefined).sort()).toEqual([LARK, LEDGER])
    expect(t.connected.some(k => k.startsWith('mcp:'))).toBe(false)
    expect(t.connectionsUnreadable).toBeUndefined()
    for (const id of [LARK, LEDGER]) {
      const summary = t.details[id]!.connection!
      const read = await a.connections.read(id)
      const hidden = (await a.connections.tools(id)).tools.filter(x => x.hidden === 'changed').length
      expect([summary.id, summary.state, summary.path, summary.trusted, summary.changed], id)
        .toEqual([read.id, read.state, read.path, read.trusted, hidden])
      expect([read.state, read.path, read.trusted], id).toEqual([sample[id]!.detail.state, sample[id]!.detail.path, sample[id]!.detail.trusted])
    }
  })
  it('Larkdesk is live with one changed tool hidden, one write that asks first and one new tool waiting for review; Ledgerline waits for a sign-in and has no tools yet', async () => {
    const a = new MockAgent()
    const lark = await a.connections.tools(LARK)
    expect(lark.tools.map(x => [x.name, x.mode, x.hidden])).toEqual([['search_tickets', 'read', null], ['get_customer', 'read', null], ['close_ticket', 'write', null], ['update_ticket', 'write', 'changed'], ['list_ticket_tags', 'new', null]])
    // The changed one no longer matches what an Admin confirmed; the rest do.
    expect(lark.tools.map(x => x.confirmedHash === x.defHash)).toEqual([true, true, true, false, false])
    expect(lark.tools.every(x => /^[0-9a-f]{64}$/.test(x.defHash))).toBe(true)
    const ledger = await a.connections.read(LEDGER)
    expect([ledger.state, ledger.list]).toEqual(['waiting_signin', null])
    expect((await a.connections.tools(LEDGER)).tools).toEqual([])
    // The login page's host is named before anyone leaves: both are .example, never a real site.
    for (const c of [await a.connections.read(LARK), ledger]) {
      const hosts = Object.values(c.destinations!).flat().filter((x): x is string => typeof x === 'string').map(x => new URL(x).hostname)
      expect(hosts.length).toBeGreaterThan(0)
      expect(hosts.every(h => h.endsWith('.example'))).toBe(true)
    }
  })
  it('a connection that isn\'t listed is not found; a Member is refused the connection and reads its tools', async () => {
    const a = new MockAgent()
    await expect(a.connections.read('mcp:nosuchtool')).rejects.toMatchObject({ code: 'not_found' })
    await expect(a.connections.tools('mcp:nosuchtool')).rejects.toMatchObject({ code: 'not_found' })
    a.setDemo({ scenario: 'Normal', viewAs: 'member' })
    await expect(a.connections.read(LARK)).rejects.toMatchObject({ code: 'forbidden' })
    expect((await a.connections.tools(LARK)).tools.map(x => x.name)).toEqual(['search_tickets', 'get_customer', 'close_ticket', 'update_ticket', 'list_ticket_tags'])
  })
})

describe('which scenarios have them', () => {
  it('Normal and Cap reached list them; the first day, Loading and Tool disconnected do not, and read none', async () => {
    for (const scenario of ['Normal', 'Cap reached'] as const) {
      const a = new MockAgent()
      a.setDemo({ scenario })
      expect(Object.values(a.read().tools.details).filter(d => d.connection !== undefined), scenario).toHaveLength(2)
      expect((await a.connections.read(LARK)).state, scenario).toBe('live')
    }
    for (const scenario of ['First day', 'Loading', 'Tool disconnected'] as const) {
      const a = new MockAgent()
      a.setDemo({ scenario })
      expect(Object.values(a.read().tools.details).some(d => d.connection !== undefined), scenario).toBe(false)
      await expect(a.connections.read(LARK), scenario).rejects.toMatchObject({ code: 'not_found' })
    }
  })
  it('Tool disconnected says it couldn\'t read them (the hub didn\'t answer); no other scenario does', () => {
    for (const scenario of ['Normal', 'Cap reached', 'First day', 'Loading', 'Tool disconnected'] as const) {
      const a = new MockAgent()
      a.setDemo({ scenario })
      expect(a.read().tools.connectionsUnreadable, scenario).toBe(scenario === 'Tool disconnected' ? true : undefined)
    }
  })
  it('the bell\'s "Larkdesk has a tool waiting for a check" notice opens Larkdesk\'s page, and is absent where the tool is', () => {
    const notice = (scenario: 'Normal' | 'Tool disconnected') => {
      const a = new MockAgent()
      a.setDemo({ scenario })
      return a.listNotifications().find(n => n.text.startsWith('Larkdesk has a tool waiting for a check'))
    }
    expect(notice('Normal')).toMatchObject({ who: 'Inhouse', unread: false, link: { to: 'tool', key: LARK } })
    expect(notice('Tool disconnected')).toBeUndefined()
  })
})
