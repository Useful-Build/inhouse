// The demo's tools connected by address: the sample ones and the connect flow an Admin walks. Ways it could break,
// written first:
//  - the connect flow in the demo asks the address, opens a sign-in page, or keeps its connection past Reset demo, or the new tool never
//    reaches the Tools list (or a Member takes part in it); or the live sample tool (Larkdesk) takes part in it and moves on;
//  - the Admin's own step starts a sign-in on a live tool, or sends or keeps a key, or changes permissions while a login has expired: it must refuse, and leave it as it was;
//  - the list's summary (tools.json) and the page's read (connections.json) say different states, paths or changed counts, so the row and
//    the page disagree;
//  - a Member reads a connection (its tools, as route 168, they read), or a scenario that has no tools connected (the first day, the morning check still reading, the hub
//    unable to answer) still lists or answers one;
//  - the changed tool isn't hidden in the snapshot the page reads, or the page's notice has nothing to count.
//  - from the tool's page, a check, a new name or a replaced app doesn't take in the demo (the page and the list disagree, a
//    stale revision is taken), a replaced app keeps the old login or drops the tools' levels, or its Sign in again doesn't
//    bring the tool back; or a Member takes any of those steps.
//  - the demo's drafted about line isn't one the product's line could hold, saves itself, or is given to a Member.
import { describe, expect, it, vi } from 'vitest'
import { ConnectionAboutSchema } from '../../shared/contract/connections'
import { catalogEntry } from '../../shared/catalog'
import { knownLogoForEndpoint } from '../../shared/known-logo'
import connectionsRaw from '@sample/connections.json'
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
const { MockAgent } = await import('./mock')
await (await import('./testing/warm-engine')).warmMockEngine()
const { AgentError } = await import('./types')

const QUILL = 'mcp:quillbay'
const LARK = 'mcp:larkdesk'
const LEDGER = 'mcp:ledgerline'
const TIDE = 'mcp:tidewell'
const HIGGS = 'mcp:higgsfield'
const sample = connectionsRaw.connections as unknown as Record<string, { detail: { state: string; path: string; trusted: boolean }; tools: { hidden: string | null; mode: string }[] }>

describe('a tool the sample holds keeps its setup', () => {
  it('confirming its tools and trusting it reject with an unavailable AgentError, no notice is sent, and it stays as it was', async () => {
    const a = new MockAgent()
    a.setDemo({ scenario: 'Check failed' })
    const sent: unknown[] = []
    a.onNotice(n => sent.push(n))
    const before = await a.connections.tools(QUILL)
    const unfinished = await a.connections.read(LEDGER)
    const calls: [string, () => Promise<unknown>][] = [
      ['confirmTools', () => a.connections.confirmTools(QUILL, { generation: before.generation, ifRev: before.rev, tools: [{ name: before.tools[0]!.name, defHash: before.tools[0]!.defHash, mode: 'off' }] })],
      ['setTrusted', () => a.connections.setTrusted(LEDGER, { trusted: true, ifRev: unfinished.rev })],
    ]
    for (const [name, call] of calls) {
      const e = await call().then(() => null, (x: unknown) => x)
      expect(e, name).toBeInstanceOf(AgentError)
      expect((e as InstanceType<typeof AgentError>).code, name).toBe('unavailable')
      expect((e as Error).message, name).toBe("Connecting a tool by address isn't available in this demo.")
    }
    expect(sent).toEqual([])
    expect(await a.connections.tools(QUILL)).toEqual(before)
    expect(await a.connections.read(LEDGER)).toEqual(unfinished)
  })
})

/** What the connect dialog sends for an address, as the screen sends it. */
const prepareInput = (a: InstanceType<typeof MockAgent>, url: string, slug: string, name: string) =>
  a.connections.detect(url).then(d => ({ slug, name, about: '', binding: { transport: 'https' as const, path: 'signin' as const, destinations: d.destinations, settings: {} } }))

describe('the connect flow in the demo', () => {
  it('a fresh live sample accepts level and trust edits without a check, rejects stale edits and resets', async () => {
    const a = new MockAgent()
    const before = await a.connections.tools(LARK)
    const tool = before.tools[0]!
    const { rev } = await a.connections.confirmTools(LARK, { generation: before.generation, ifRev: before.rev, tools: [{ name: tool.name, defHash: tool.defHash, mode: 'off' }] })
    expect((await a.connections.tool(LARK, tool.name))?.mode).toBe('off')
    await expect(a.connections.setTrusted(LARK, { trusted: true, ifRev: before.rev })).rejects.toMatchObject({ code: 'conflict' })
    await a.connections.setTrusted(LARK, { trusted: true, ifRev: rev })
    expect(a.read().tools.details[LARK]?.connection?.trusted).toBe(true)
    a.reset()
    expect(await a.connections.tools(LARK)).toEqual(before)
    await a.connections.setTrusted(LARK, { trusted: true, ifRev: before.rev })
    expect((await a.connections.read(LARK)).trusted).toBe(true)
  })

  it('Quillbay needs a new login and keeps all 120 tools and their levels when it signs in again', async () => {
    const a = new MockAgent()
    a.setDemo({ scenario: 'Check failed' })
    expect(a.read().tools.details[QUILL]?.connection).toMatchObject({ state: 'sign_in_again', path: 'signin', trusted: false })
    expect((await a.connections.read(QUILL)).state).toBe('sign_in_again')
    const { tools } = await a.connections.tools(QUILL)
    expect(tools).toHaveLength(120)
    expect(new Set(tools.map(t => t.name)).size).toBe(120)
    expect(new Set(tools.map(t => t.class))).toEqual(new Set(['read', 'write', 'destructive']))
    expect(tools.filter(t => t.hidden === 'rejected')).toHaveLength(1)
    const expired = await a.connections.read(QUILL)
    await a.connections.setTrusted(QUILL, { trusted: true, ifRev: expired.rev })
    expect(await a.connections.read(QUILL)).toMatchObject({ trusted: true, state: 'sign_in_again' })
    await a.connections.startSignIn(QUILL)
    expect(a.read().tools.details[QUILL]?.connection?.state).toBe('live')
    expect((await a.connections.tools(QUILL)).tools).toEqual(tools)
  })

  it('an address can ask for a key, need no login or refuse the check', async () => {
    const a = new MockAgent()
    expect(await a.connections.detect('https://appvale.example/mcp')).toMatchObject({ outcome: 'signin_needs_app', scopes: ['records:read'] })
    expect(await a.connections.detect('https://keyhaven.example/mcp')).toMatchObject({ outcome: 'key', destinations: { authorize: null } })
    expect(await a.connections.detect('https://offline.quillbay.example/mcp')).toMatchObject({ outcome: 'blocked', reason: 'unreachable' })
    const open = await prepareInput(a, 'https://openmere.example/mcp', 'openbay', 'Openbay')
    expect(await a.connections.detect(open.binding.destinations.mcp)).toMatchObject({ outcome: 'open', destinations: { issuer: null } })
    const c = await a.connections.prepare({ ...open, binding: { ...open.binding, path: 'none' } })
    expect(c).toMatchObject({ path: 'none', state: 'needs_review' })
    expect((await a.connections.tools(c.id)).tools).toHaveLength(6)
  })

  it('an address is found as a sign-in, a catalog tool by its own sign-in details, and nothing leaves the app', async () => {
    const asked = vi.fn(() => Promise.reject(new Error('the demo made a request')))
    vi.stubGlobal('fetch', asked)
    try {
      const a = new MockAgent()
      const own = await a.connections.detect('https://mcp.kestreldesk.com/mcp')
      expect(own).toMatchObject({ outcome: 'signin', reason: null, connector: null, destinations: { mcp: 'https://mcp.kestreldesk.com/mcp', authorize: 'https://mcp.kestreldesk.com/authorize' } })
      const klaviyo = await a.connections.detect('https://mcp.klaviyo.com/mcp')
      expect(klaviyo.destinations).toMatchObject({ mcp: 'https://mcp.klaviyo.com/mcp', issuer: 'https://mcp.klaviyo.com', registration: 'https://mcp.klaviyo.com/register' })
      expect(asked).not.toHaveBeenCalled()
    } finally { vi.unstubAllGlobals(); vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }) }
  })

  it('prepare waits for the sign-in, which is skipped: the tools are read, the safe defaults go on and the tool is live and in the Tools list', async () => {
    const a = new MockAgent()
    const id = 'mcp:kestreldesk'
    expect(a.read().tools.details[id]).toBeUndefined()
    const made = await a.connections.prepare(await prepareInput(a, 'https://mcp.kestreldesk.com/mcp', 'kestreldesk', 'Kestreldesk'))
    expect([made.id, made.state, made.path, made.trusted, made.list]).toEqual([id, 'waiting_signin', 'signin', false, null])
    expect(await a.connections.tools(id)).toMatchObject({ tools: [] })
    // The row is there at once, as the product's list shows a connect left unfinished.
    expect(a.read().tools.details[id]?.connection).toMatchObject({ id, state: 'waiting_signin', path: 'signin' })

    const start = await a.connections.startSignIn(id)
    expect(start.authorizeUrl).toBe('')
    const review = await a.connections.read(id)
    expect(review.state).toBe('needs_review')
    const snap = await a.connections.tools(id)
    expect(snap.tools.map(t => [t.name, t.hubName.startsWith('kestreldesk_'), t.start])).toEqual([
      ['search_records', true, 'read'], ['get_record', true, 'read'], ['list_recent', true, 'read'], ['create_record', true, 'ask'], ['update_record', true, 'ask'], ['delete_record', true, 'ask'],
    ])
    expect(snap.tools.every(t => t.confirmedHash === null && t.mode === 'new')).toBe(true)

    await a.connections.confirmTools(id, { generation: snap.generation, ifRev: snap.rev, defaults: snap.tools.map(t => ({ name: t.name, defHash: t.defHash })) })
    expect((await a.connections.read(id)).state).toBe('live')
    const done = await a.connections.tools(id)
    expect(done.tools.map(t => [t.name, t.mode])).toEqual([
      ['search_records', 'read'], ['get_record', 'read'], ['list_recent', 'read'], ['create_record', 'ask'], ['update_record', 'ask'], ['delete_record', 'ask'],
    ])
    expect(done.tools.every(t => t.confirmedHash === t.defHash)).toBe(true)
    expect(a.read().tools.details[id]).toMatchObject({ name: 'Kestreldesk', connection: { id, state: 'live', path: 'signin', changed: 0 } })
  })

  it('a connection made here gets the sample draft of what it\'s for, which only an update saves; a Member is refused it', async () => {
    const a = new MockAgent()
    const id = 'mcp:kestreldesk'
    await a.connections.prepare(await prepareInput(a, 'https://mcp.kestreldesk.com/mcp', 'kestreldesk', 'Kestreldesk'))
    await a.connections.startSignIn(id)
    const draft = await a.connections.draftAbout(id)
    expect(ConnectionAboutSchema.safeParse(draft).success).toBe(true)
    expect(draft).toBe(connectionsRaw.draftAbout)
    const before = await a.connections.read(id)
    expect(before.about).toBe('')
    await a.connections.update(id, { ifRev: before.rev, about: draft })
    expect(a.read().tools.details[id]?.desc).toBe(draft)
    a.setDemo({ scenario: 'Normal', viewAs: 'member' })
    await expect(a.connections.draftAbout(id)).rejects.toBeInstanceOf(AgentError)
  })

  it('trusting a first connect and an old revision: the trust moves the revision on, and a stale one is a conflict', async () => {
    const a = new MockAgent()
    const m = await a.connections.prepare(await prepareInput(a, 'https://mcp.klaviyo.com/mcp', 'klaviyo', 'Klaviyo'))
    await a.connections.startSignIn(m.id)
    const snap = await a.connections.tools(m.id)
    const { rev } = await a.connections.setTrusted(m.id, { trusted: true, ifRev: snap.rev })
    expect((await a.connections.read(m.id)).trusted).toBe(true)
    await expect(a.connections.confirmTools(m.id, { generation: snap.generation, ifRev: snap.rev, defaults: [{ name: 'search_records', defHash: snap.tools[0]!.defHash }] })).rejects.toMatchObject({ code: 'conflict' })
    await a.connections.confirmTools(m.id, { generation: snap.generation, ifRev: rev, defaults: snap.tools.map(t => ({ name: t.name, defHash: t.defHash })) })
    expect(a.read().tools.details[m.id]?.connection).toMatchObject({ state: 'live', trusted: true })
  })

  it('a name the sample or a live connection already holds is refused, an unfinished one is resumed, and a key connection waits for its key', async () => {
    const a = new MockAgent()
    const input = await prepareInput(a, 'https://mcp.kestreldesk.com/mcp', 'larkdesk', 'Larkdesk')
    await expect(a.connections.prepare(input)).rejects.toMatchObject({ code: 'invalid' })
    const first = await a.connections.prepare({ ...input, slug: 'kestreldesk', name: 'Kestreldesk' })
    expect((await a.connections.prepare({ ...input, slug: 'kestreldesk', name: 'Kestreldesk' })).id).toBe(first.id)
    // A key in place of the sign-in (Use an API key instead): it waits for its key, which the demo takes unread.
    const keyed = await a.connections.prepare({ ...input, slug: 'keydesk', binding: { transport: 'https', path: 'key', destinations: input.binding.destinations, key: { header: 'Authorization', prefix: 'Bearer ' }, settings: {} } })
    expect(keyed).toMatchObject({ path: 'key', state: 'waiting_key' })
    await a.connections.giveCredential(keyed.id, { kind: 'key', key: 'demo-key' })
    expect(await a.connections.read(keyed.id)).toMatchObject({ state: 'needs_review' })
    expect(JSON.stringify(await a.connections.read(keyed.id))).not.toContain('demo-key')
    await expect(a.connections.prepare({ ...input, slug: 'opendesk', binding: { transport: 'https', path: 'none', destinations: input.binding.destinations, settings: {} } })).rejects.toMatchObject({ code: 'unavailable' })
  })

  it('GitHub needs the team\'s own app: the first app is turned away, a second one signs in; a sign-in that waits moves to a key only at the generation read', async () => {
    const a = new MockAgent()
    const d = await a.connections.detect('https://api.githubcopilot.com/mcp/')
    expect(d).toMatchObject({ outcome: 'signin_needs_app', redirectUri: 'https://brand.inhouse.example/api/connect/callback' })
    expect(d.scopes).toContain('repo')
    const signin = { transport: 'https' as const, path: 'signin' as const, destinations: d.destinations, settings: {} }
    const m = await a.connections.prepare({ slug: 'github', name: 'GitHub', about: '', binding: signin })
    await a.connections.giveCredential(m.id, { kind: 'client', clientId: 'demo-id', clientSecret: 'demo-secret' })
    await a.connections.startSignIn(m.id)
    expect((await a.connections.read(m.id)).state).toBe('waiting_signin')
    const { takeReturnRefusal } = await import('../screens/tools/connect/pending')
    expect(takeReturnRefusal('github')).toMatchObject({ code: 'client_fault' })
    expect(JSON.stringify(await a.connections.read(m.id))).not.toContain('demo-secret')
    // The move to a key: a stale generation is a conflict, another address is refused; a key back to a sign-in only
    // while no key works (a refused key goes back), never once a key works.
    const key = { ...signin, path: 'key' as const, key: { header: 'Authorization', prefix: 'Bearer ' } }
    const at = (await a.connections.read(m.id)).generation
    await expect(a.connections.prepare({ slug: 'github', name: 'GitHub', about: '', rebind: { generation: at + 1 }, binding: key })).rejects.toMatchObject({ code: 'conflict' })
    await expect(a.connections.prepare({ slug: 'github', name: 'GitHub', about: '', rebind: { generation: at }, binding: { ...key, destinations: { ...d.destinations, mcp: 'https://elsewhere.example.com/mcp' } } })).rejects.toMatchObject({ code: 'invalid' })
    const moved = await a.connections.prepare({ slug: 'github', name: 'GitHub', about: '', rebind: { generation: at }, binding: key })
    expect(moved).toMatchObject({ id: m.id, path: 'key', state: 'waiting_key', generation: at + 1 })
    expect(await a.connections.prepare({ slug: 'github', name: 'GitHub', about: '', rebind: { generation: at + 1 }, binding: signin })).toMatchObject({ path: 'signin', state: 'waiting_signin', generation: at + 2 })
    await a.connections.prepare({ slug: 'github', name: 'GitHub', about: '', rebind: { generation: at + 2 }, binding: key })
    await a.connections.giveCredential(m.id, { kind: 'key', key: 'demo-key' })
    expect((await a.connections.read(m.id)).state).toBe('needs_review')
    await expect(a.connections.prepare({ slug: 'github', name: 'GitHub', about: '', rebind: { generation: (await a.connections.read(m.id)).generation }, binding: signin })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('a second app given after a turned-away one signs in', async () => {
    const a = new MockAgent()
    const d = await a.connections.detect('https://api.githubcopilot.com/mcp/')
    const m = await a.connections.prepare({ slug: 'github', name: 'GitHub', about: '', binding: { transport: 'https', path: 'signin', destinations: d.destinations, settings: {} } })
    await a.connections.giveCredential(m.id, { kind: 'client', clientId: 'demo-id', clientSecret: 'demo-secret' })
    await a.connections.startSignIn(m.id)
    await a.connections.giveCredential(m.id, { kind: 'client', clientId: 'demo-id', clientSecret: 'demo-secret-2' })
    await a.connections.startSignIn(m.id)
    expect((await a.connections.read(m.id)).state).toBe('needs_review')
  })

  it('the Tools list tells its listeners, and Reset demo takes the connection and its row away', async () => {
    const a = new MockAgent()
    const seen = vi.fn()
    a.subscribe(seen)
    const m = await a.connections.prepare(await prepareInput(a, 'https://mcp.kestreldesk.com/mcp', 'kestreldesk', 'Kestreldesk'))
    expect(seen).toHaveBeenCalled()
    const snapshot = a.getSnapshot()
    await a.connections.startSignIn(m.id)
    expect(a.getSnapshot()).not.toBe(snapshot)
    a.reset()
    expect(a.read().tools.details[m.id]).toBeUndefined()
    await expect(a.connections.read(m.id)).rejects.toMatchObject({ code: 'not_found' })
  })

  it('a Member is refused every step, and a scenario with no tools by address still takes a new one', async () => {
    const a = new MockAgent()
    a.setDemo({ scenario: 'Normal', viewAs: 'member' })
    await expect(a.connections.detect('https://mcp.kestreldesk.com/mcp')).rejects.toMatchObject({ code: 'forbidden' })
    a.setDemo({ scenario: 'First day', viewAs: 'admin' })
    const m = await a.connections.prepare(await prepareInput(a, 'https://mcp.kestreldesk.com/mcp', 'kestreldesk', 'Kestreldesk'))
    expect(a.read().tools.details[m.id]?.connection?.state).toBe('waiting_signin')
    expect((await a.connections.read(m.id)).id).toBe(m.id)
  })
})

describe('the Admin\'s step is a refusing stub', () => {
  it('starting a sign-in on a live tool and giving a key each reject in their own plain words, with no notice, and the connection stays as it was', async () => {
    const a = new MockAgent()
    const sent: unknown[] = []
    a.onNotice(n => sent.push(n))
    const before = await a.connections.read(LARK)
    const signIn = await a.connections.startSignIn(LARK).then(() => null, (x: unknown) => x)
    const key = await a.connections.giveCredential(LEDGER, { kind: 'key', key: 'not-a-real-key' }).then(() => null, (x: unknown) => x)
    expect(signIn).toBeInstanceOf(AgentError)
    expect(key).toBeInstanceOf(AgentError)
    expect([(signIn as Error).message, (key as Error).message]).toEqual(["Signing in isn't available in this demo.", "Saving a key isn't available in this demo."])
    expect([(signIn as InstanceType<typeof AgentError>).code, (key as InstanceType<typeof AgentError>).code]).toEqual(['unavailable', 'unavailable'])
    expect(sent).toEqual([])
    expect(await a.connections.read(LARK)).toEqual(before)
    expect(a.read().tools.details[LEDGER]?.connection?.state).toBe('waiting_signin')
  })
  it('Ledgerline, whose connect was left waiting for a sign-in, finishes it as any connect does: the sign-in is skipped, its tools get the defaults, and Reset demo puts it back', async () => {
    const a = new MockAgent()
    await a.connections.startSignIn(LEDGER)
    const snap = await a.connections.tools(LEDGER)
    expect(snap.tools.map(t => t.hubName.startsWith('ledgerline_'))).toEqual([true, true, true, true, true, true])
    await a.connections.confirmTools(LEDGER, { generation: snap.generation, ifRev: snap.rev, defaults: snap.tools.map(t => ({ name: t.name, defHash: t.defHash })) })
    expect(a.read().tools.details[LEDGER]).toMatchObject({ name: 'Ledgerline', desc: 'Invoices, payouts and refunds', connection: { state: 'live' } })
    a.reset()
    expect((await a.connections.read(LEDGER)).state).toBe('waiting_signin')
    expect(a.read().tools.details[LEDGER]?.connection?.state).toBe('waiting_signin')
  })
})

describe('the tools connected by address, as an Admin reads them', () => {
  it('the list holds all three, in no `connected` list, with a summary that says what the page reads', async () => {
    const a = new MockAgent()
    const t = a.read().tools
    expect(Object.keys(t.details).filter(k => t.details[k]!.connection !== undefined).sort()).toEqual([HIGGS, LARK, LEDGER, TIDE])
    expect(t.connected.some(k => k.startsWith('mcp:'))).toBe(false)
    expect(t.connectionsUnreadable).toBeUndefined()
    for (const id of [LARK, LEDGER, TIDE, HIGGS]) {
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
    // The changed one no longer matches what an Admin confirmed; the rest do.
    expect(lark.tools.map(x => x.confirmedHash === x.defHash)).toEqual([true, true, true, false, true])
    // The new one asks first until an Admin has looked, as the hub starts one the server adds.
    expect(lark.tools.filter(x => x.added).map(x => [x.name, x.mode])).toEqual([['list_ticket_tags', 'ask']])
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
  it('Tidewell is live with its tools left out of the agent\'s list: the row says so, and its page reads five tools an Admin can block', async () => {
    const a = new MockAgent()
    expect(a.read().tools.details[TIDE]!.connection).toMatchObject({ state: 'live', changed: 0, leftOut: true })
    expect(a.read().tools.details[LARK]!.connection).not.toHaveProperty('leftOut')
    // Renaming it or Check now keeps the notice: nothing listed its tools again.
    await a.connections.update(TIDE, { ifRev: (await a.connections.read(TIDE)).rev, name: 'Tidewell desk' })
    await a.connections.check(TIDE)
    expect(a.read().tools.details[TIDE]!.connection).toMatchObject({ leftOut: true })
  })
  it('Higgsfield is live at its catalog address, so it wears its logo and isn\'t offered again; making an image asks before each use, its reads don\'t', async () => {
    const a = new MockAgent()
    const { destinations } = await a.connections.read(HIGGS)
    const entry = catalogEntry('higgsfield')!
    expect(destinations).toMatchObject({ mcp: entry.endpoint, ...entry.signIn })
    expect(a.read().tools.details[HIGGS]!.connection).toMatchObject({ state: 'live', logo: knownLogoForEndpoint(entry.endpoint) })
    const { tools } = await a.connections.tools(HIGGS)
    expect(tools.map(x => [x.name, x.mode, x.hidden])).toEqual([['estimate_image_cost', 'read', null], ['job_status', 'read', null], ['show_generations', 'read', null], ['generate_image', 'ask', null]])
    // Only making an image spends, so its page never offers Always allow there.
    expect(tools.filter(x => x.spends).map(x => x.name)).toEqual(['generate_image'])
    // A new name keeps the logo: it comes from the address.
    await a.connections.update(HIGGS, { ifRev: (await a.connections.read(HIGGS)).rev, name: 'Studio' })
    expect(a.read().tools.details[HIGGS]).toMatchObject({ name: 'Studio', connection: { logo: 'higgsfield' } })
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

/** A localStorage that outlives a MockAgent, so a second one is a reload. */
const withStorage = async (run: (reload: () => InstanceType<typeof MockAgent>) => Promise<void>) => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
  try { await run(() => new MockAgent()) } finally { vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }) }
}
/** Connects Kestreldesk all the way through, as the dialog does. */
const connectKestrel = async (a: InstanceType<typeof MockAgent>) => {
  const m = await a.connections.prepare(await prepareInput(a, 'https://mcp.kestreldesk.com/mcp', 'kestreldesk', 'Kestreldesk'))
  await a.connections.startSignIn(m.id)
  const snap = await a.connections.tools(m.id)
  await a.connections.confirmTools(m.id, { generation: snap.generation, ifRev: snap.rev, defaults: snap.tools.map(t => ({ name: t.name, defHash: t.defHash })) })
  return m.id
}

describe('a connection made in the demo across a reload and Reset demo', () => {
  it('a reload keeps the row at once and the page (its connection and tools) once they load; Reset demo clears both, and a reload after it finds none', async () => {
    await withStorage(async reload => {
      const id = await connectKestrel(new MockAgent())
      const again = reload()
      // The row is there before anything lazy has loaded.
      expect(again.read().tools.details[id]).toMatchObject({ name: 'Kestreldesk', connection: { id, state: 'live', path: 'signin' } })
      const page = await again.connections.read(id)
      expect([page.state, page.name]).toEqual(['live', 'Kestreldesk'])
      expect((await again.connections.tools(id)).tools.map(t => t.mode)).toEqual(['read', 'read', 'read', 'ask', 'ask', 'ask'])
      again.reset()
      expect(again.read().tools.details[id]).toBeUndefined()
      expect(reload().read().tools.details[id]).toBeUndefined()
    })
  })
  it('Ledgerline finished in the demo is still finished after a reload, and a saved connection that does not agree with its id is left out', async () => {
    await withStorage(async reload => {
      const a = new MockAgent()
      await a.connections.startSignIn(LEDGER)
      const again = reload()
      expect(again.read().tools.details[LEDGER]?.connection?.state).toBe('needs_review')
      expect((await again.connections.read(LEDGER)).state).toBe('needs_review')
      localStorage.setItem('inhouse.demo.connections.v1', JSON.stringify({ v: 1, rows: { 'mcp:other': { connection: { id: 'mcp:another' } } }, made: { 'mcp:other': { detail: { id: 'mcp:other' }, tools: [] } } }))
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      expect(reload().read().tools.details['mcp:other']).toBeUndefined()
      expect(warn).toHaveBeenCalled()
      warn.mockRestore()
    })
  })
  it('a Reset demo while the connections are still loading takes the connection that was being made with it: no row comes back and nothing is saved', async () => {
    await withStorage(async () => {
      const a = new MockAgent()
      const input = await prepareInput(a, 'https://mcp.kestreldesk.com/mcp', 'kestreldesk', 'Kestreldesk')
      const pending = a.connections.prepare(input)
      a.reset()
      await pending
      expect(a.read().tools.details['mcp:kestreldesk']).toBeUndefined()
      expect(localStorage.getItem('inhouse.demo.connections.v1')).toBeNull()
    })
  })
})

describe('which scenarios have them', () => {
  it('Normal and Cap reached list them; the first day, Loading and Tool disconnected do not, and read none', async () => {
    for (const scenario of ['Normal', 'Cap reached'] as const) {
      const a = new MockAgent()
      a.setDemo({ scenario })
      expect(Object.values(a.read().tools.details).filter(d => d.connection !== undefined), scenario).toHaveLength(4)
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

describe('the tools read as the tool page asks for it', () => {
  it('a brief read carries no input schema and is never stale; one tool is read whole', async () => {
    const a = new MockAgent()
    const whole = await a.connections.tools(LARK)
    const brief = await a.connections.tools(LARK, { stored: true, brief: true })
    expect(brief.stale).toBe(false)
    expect(brief.tools.every(t => t.inputSchema === undefined)).toBe(true)
    expect(brief.tools.map(t => t.name)).toEqual(whole.tools.map(t => t.name))
    expect(await a.connections.tool(LARK, 'search_tickets')).toEqual(whole.tools.find(t => t.name === 'search_tickets'))
    expect((await a.connections.tool(LARK, 'search_tickets'))!.inputSchema).toBeDefined()
    expect(await a.connections.tool(LARK, 'no_such_tool')).toBeNull()
  })
})

describe('the tool page\'s own steps in the demo', () => {
  it('Larkdesk names its app (an ID only) and when it signed in; a check stamps its list now and lists the same tools', async () => {
    const a = new MockAgent()
    const d = await a.connections.read(LARK)
    expect(d.clientId).toBe('lkd-app-4f7c2a9e81d3')
    expect(d.signedInAt?.ms).toBeLessThan(d.list!.fetchedAt.ms)
    const before = await a.connections.tools(LARK)
    const none = { added: 0, addedAsk: 0, updated: 0, updatedAsk: 0, removed: 0 }
    expect(await a.connections.check(LARK)).toEqual({ listed: before.tools.length, changes: { ...none, updated: 1 } })
    const after = await a.connections.tools(LARK)
    expect(after.tools).toEqual(before.tools.map(t => (t.hidden === 'changed' ? { ...t, hidden: null, confirmedHash: t.defHash } : t)))
    // Once: the next check finds nothing.
    expect(await a.connections.check(LARK)).toEqual({ listed: before.tools.length, changes: none })
    expect(after.list!.fetchedAt.ms).toBeGreaterThan(before.list!.fetchedAt.ms)
    // The list's row keeps what the sample said of it, the scope a call asked for, and nothing waits any more.
    expect(a.read().tools.details[LARK]?.connection).toMatchObject({ state: 'live', changed: 0, stepUp: true })
  })
  it('a check of Higgsfield finds two new actions that ask first, once', async () => {
    const a = new MockAgent()
    const id = 'mcp:higgsfield'
    const before = await a.connections.tools(id)
    expect((await a.connections.check(id)).changes).toMatchObject({ added: 2, addedAsk: 2, updated: 0 })
    const after = await a.connections.tools(id)
    expect(after.tools.slice(before.tools.length).map(t => [t.title, t.mode, t.added])).toEqual([['Upscale an image', 'ask', true], ['Make a video', 'ask', true]])
    expect((await a.connections.check(id)).changes).toMatchObject({ added: 0 })
  })
  it('a new name and what it\'s for take at the revision read, on the page and in the list; a stale revision is a conflict', async () => {
    const a = new MockAgent()
    const { rev } = await a.connections.read(LARK)
    const e = await a.connections.update(LARK, { ifRev: rev + 1, name: 'Lark' }).then(() => null, (x: unknown) => x)
    expect((e as InstanceType<typeof AgentError>).code).toBe('conflict')
    expect(await a.connections.update(LARK, { ifRev: rev, name: 'Lark', about: 'Tickets' })).toMatchObject({ name: 'Lark', about: 'Tickets' })
    expect(a.read().tools.details[LARK]).toMatchObject({ name: 'Lark', desc: 'Tickets' })
  })
  it('a replaced app ends the login (Sign in again) and keeps every tool\'s level; the demo\'s sign-in brings it back live', async () => {
    const a = new MockAgent()
    const before = await a.connections.tools(LARK)
    await a.connections.giveCredential(LARK, { kind: 'client', clientId: 'lkd-app-new', clientSecret: 'not-kept' })
    const d = await a.connections.read(LARK)
    expect(d).toMatchObject({ state: 'sign_in_again', clientId: 'lkd-app-new' })
    expect(JSON.stringify(d)).not.toContain('not-kept')
    expect(a.read().tools.details[LARK]?.connection).toMatchObject({ state: 'sign_in_again' })
    expect(a.read().tools.details[LARK]?.connection?.stepUp).toBeUndefined()
    expect((await a.connections.tools(LARK)).tools).toEqual(before.tools)
    await a.connections.startSignIn(LARK)
    const back = await a.connections.read(LARK)
    expect(back.state).toBe('live')
    expect(back.signedInAt!.ms).toBeGreaterThan(d.signedInAt!.ms)
    expect((await a.connections.tools(LARK)).tools).toEqual(before.tools)
  })
  it('a Member is refused each of them', async () => {
    const a = new MockAgent()
    a.setDemo({ scenario: 'Normal', viewAs: 'member' })
    for (const call of [() => a.connections.check(LARK), () => a.connections.update(LARK, { ifRev: 4, name: 'Lark' }), () => a.connections.giveCredential(LARK, { kind: 'client', clientId: 'x', clientSecret: null })]) {
      expect(await call().then(() => null, (x: unknown) => x)).toBeInstanceOf(AgentError)
    }
  })
})

describe('removing a tool in the demo, as route 171', () => {
  it('a sample live tool leaves the list in any state, its name can be added again fresh, and its page is gone', async () => {
    const a = new MockAgent()
    await a.setToolPaused(LARK, true)
    expect(a.getSnapshot().toolPaused[LARK]).toBe(true)
    expect(await a.connections.remove(LARK)).toEqual({ revoked: true })
    expect(a.read().tools.details[LARK]).toBeUndefined()
    expect(a.getSnapshot().toolPaused[LARK]).toBeUndefined()
    await expect(a.connections.read(LARK)).rejects.toMatchObject({ code: 'not_found' })
    await expect(a.connections.remove(LARK)).rejects.toMatchObject({ code: 'not_found' })
    // The same name added again is a new connection: waiting for its sign-in, no tools, no last read of the old one.
    const again = await a.connections.prepare(await prepareInput(a, 'https://mcp.kestreldesk.com/mcp', 'larkdesk', 'Larkdesk'))
    expect([again.state, again.list]).toEqual(['waiting_signin', null])
    expect(a.read().tools.details[LARK]?.connection).toMatchObject({ state: 'waiting_signin', changed: 0 })
    expect(a.read().tools.details[LARK]?.connection?.lastRead).toBeUndefined()
  })

  it('one made here and an unfinished sample one go too; a Member is refused and nothing moves', async () => {
    const a = new MockAgent()
    const id = await connectKestrel(a)
    a.setDemo({ scenario: 'Normal', viewAs: 'member' })
    await expect(a.connections.remove(id)).rejects.toBeInstanceOf(AgentError)
    expect(a.read().tools.details[id]).toBeDefined()
    a.setDemo({ scenario: 'Normal', viewAs: 'admin' })
    await a.connections.remove(id)
    await a.connections.remove(LEDGER)
    expect([a.read().tools.details[id], a.read().tools.details[LEDGER]]).toEqual([undefined, undefined])
  })

  it('its waiting cards are withdrawn in both views and its "members can use changes" mark goes, so the name added again starts clean', async () => {
    const a = new MockAgent()
    a.setDemo({ scenario: 'Normal', viewAs: 'admin' })
    const larkCards = async () => (await a.actions()).filter(c => c.tool.accountId === LARK)
    expect((await larkCards()).map(c => [c.title, c.state])).toEqual([['Close ticket in Larkdesk', 'waiting']])
    expect(a.getSnapshot().settings['t:mcp_member_approve']).toBe(LARK)
    const heard: string[] = []
    a.onActionUpdated(u => { heard.push(u.actionId) })
    await a.connections.remove(LARK)
    const withdrawn = { state: 'withdrawn', can: { approve: false, deny: false, withdraw: false }, lapsed: 'The tool’s connection changed, so this was withdrawn. Ask the agent to propose it again.' }
    const [admin] = await larkCards()
    expect(admin).toMatchObject({ ...withdrawn, rev: 2 })
    expect(heard).toContain(admin.id)
    expect(a.getSnapshot().settings['t:mcp_member_approve']).toBeUndefined()
    a.setDemo({ scenario: 'Normal', viewAs: 'member' })
    const member = await larkCards()
    expect(member).toHaveLength(1)
    expect(member[0]).toMatchObject(withdrawn)
    a.setDemo({ scenario: 'Normal', viewAs: 'admin' })
    await a.connections.prepare(await prepareInput(a, 'https://mcp.kestreldesk.com/mcp', 'larkdesk', 'Larkdesk'))
    expect(a.getSnapshot().settings['t:mcp_member_approve']).toBeUndefined()
    expect((await larkCards()).filter(c => c.state === 'waiting')).toEqual([])
  })

  it('a reload keeps it removed; Reset demo brings the sample one back', async () => {
    await withStorage(async reload => {
      await new MockAgent().connections.remove(LARK)
      const again = reload()
      expect(again.read().tools.details[LARK]).toBeUndefined()
      again.reset()
      expect(again.read().tools.details[LARK]?.connection?.state).toBe('live')
      expect(reload().read().tools.details[LARK]).toBeDefined()
    })
  })
})

describe('a tool set to run without asking in the demo, as route 169', () => {
  it('a tool that became a read withdraws its waiting cards, with why, for either view; one that still changes things keeps them', async () => {
    const a = new MockAgent()
    a.setDemo({ scenario: 'Normal', viewAs: 'admin' })
    // A level change after a check must still withdraw waiting cards.
    await a.connections.check(LARK)
    const cards = async () => (await a.actions()).filter(c => c.tool.accountId === LARK)
    const set = async (mode: 'read' | 'write') => {
      const snap = await a.connections.tools(LARK)
      const tool = snap.tools.find(t => t.name === 'close_ticket')!
      await a.connections.confirmTools(LARK, { generation: snap.generation, ifRev: snap.rev, tools: [{ name: tool.name, defHash: tool.defHash, mode }] })
    }
    await set('write')
    expect((await cards()).map(c => c.state)).toEqual(['waiting'])
    await set('read')
    const over = { state: 'withdrawn', can: { approve: false, deny: false, withdraw: false }, lapsed: 'This tool now runs without asking, so this approval isn’t needed. Your Inhouse agent can use it right away.' }
    expect(await cards()).toMatchObject([over])
    a.setDemo({ scenario: 'Normal', viewAs: 'member' })
    expect(await cards()).toMatchObject([over])
  })
})
