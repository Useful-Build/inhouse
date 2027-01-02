// The product client over a fake `fetch`. Ways it could break what the product shell and the settings UI rely on, written
// down before the tests:
//  - a refusal that maps to the wrong `AgentError` (code, reason, the record as it is now), or a body that isn't ours
//    treated as one of ours;
//  - an answer that doesn't parse reaching the snapshot, or `me()` set from one;
//  - a failed write that stays applied, tells nobody or tells twice, or keeps a snapshot object it should have given back;
//  - a stale `ifRev` that doesn't show the current record, or a write that sends no `ifRev` at all;
//  - a 401 or a 403 "not invited" that isn't the signed-out state, or that still shows the rest (the lists' own refusals);
//  - a first load that reads in a row what could be read together, or that shows the app or a list only when the last read is in;
//  - a read a Member can't make (the audit log) that is asked for anyway, or `me()` that arrives after the page is ready;
//  - `loadMore` that fetches the same page twice when called twice;
//  - a request that leaves the app's origin, carries a cookie it shouldn't, or sends a body in the wrong type;
//  - the stub parts (a run, the library) that stop refusing;
//  - a failed first read (`meta`) that the shell shows as "Not connected yet": a 401 must be the signed-out screen, any
//    other failure the load error, and Retry must bring the app back without a reload.
import { fc, test as fcTest } from '@fast-check/vitest'
import { describe, expect, test, vi } from 'vitest'
import { AgentDataSchema, AgentStateSchema, MeSchema } from '../../../shared/contract'
import type { AgentClient, AgentNotice } from '../types'
import { AgentError } from '../types'
import { HttpAgent } from './client'
import { can, iso, me, ME_ID, record, refusal, server } from './testing/fake-server'
import type { Answer, Req } from './testing/fake-server'
import { MESSAGE } from './transport'
import { startScreen } from '../../shell/start-screen'

const member = (id: string, o: Record<string, unknown> = {}) => ({ id, name: id, email: `${id}@example.test`, title: null, role: 'member', status: 'active', photo: null, rev: 1, ...o })
const line = (id: number) => ({ id, at: iso(id * 1000), actorId: ME_ID, who: 'Sam', what: 'Changed', detail: '' })

/** The reads a brand Admin's first load makes. */
const reads = (o: { me?: unknown; members?: unknown[]; settings?: Record<string, unknown[]> } = {}): Record<string, Answer> => ({
  'GET /api/me': { body: o.me ?? me() },
  'GET /api/settings/personal': { body: { items: o.settings?.personal ?? [] } },
  'GET /api/settings/brand': { body: { items: o.settings?.brand ?? [] } },
  'GET /api/settings/technical': { body: { items: o.settings?.technical ?? [] } },
  'GET /api/members': { body: { items: o.members ?? [member(ME_ID, { role: 'admin' }), member('m_dana')], nextCursor: null } },
  'GET /api/audit': { body: { items: [line(2), line(1)], nextCursor: null } },
  'GET /api/memory': { body: { team: [], personal: [] } },
  // The chats, the models, the usage and the pause state.
  'GET /api/chats?limit=50': { body: { items: [], nextCursor: null } },
  'GET /api/models': { body: { default: 'opus', modes: [] } },
  'GET /api/usage': { body: EMPTY_USAGE },
  'GET /api/pause': { body: { paused: false, at: null, by: null } },
  // Activity and the bell.
  'GET /api/activity?limit=100': { body: { items: [], nextCursor: null } },
  'GET /api/notifications': { body: { items: [] } },
  // The Library.
  'GET /api/library?limit=100': { body: { items: [], nextCursor: null } },
  // Route 52.
  'GET /api/routines': { body: { routines: [], deleted: [], enabled: {} } },
  'GET /api/skills': { body: [{ n: 'pdf', d: 'Makes a PDF.', icon: 'picture_as_pdf', need: 0, by: 'Inhouse', used: '' }] },
  // Route 57.
  'GET /api/today': { body: { items: [], aside: {}, newAt: {}, check: { lastAt: null, nextAt: null }, summary: null } },
  // The Tools page.
  'GET /api/tools': { body: TOOLS },
})
const TOOLS = {
  connected: ['slack'], channels: [], beingConnected: [], lastRead: { default: iso(0) },
  catalog: [{ k: 'shopify', name: 'Shopify', desc: 'd', need: 0, accountId: 'shopify:store' }],
  details: { slack: { accountId: 'slack:workspace', name: 'Slack', desc: 'd', ex: [], read: 'r', draft: 'd', run: 'r', conn: 'c', site: 'slack.com', since: iso(1000), paused: false, canDisconnect: true } },
  connection: {}, setup: {}, readDone: 1,
}
const DESK = 'mcp:desk'
/** The tools with a connection by address left waiting for its sign-in. */
const WITH_DESK = { ...TOOLS, details: { ...TOOLS.details, [DESK]: {
  accountId: DESK, name: 'Desk', desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', paused: false,
  connection: { id: DESK, state: 'waiting_signin', path: 'signin', trusted: false, changed: 0 },
} } }
const EMPTY_USAGE = {
  month: 'November', cap: { minor: 32000, currency: 'USD' }, alertAt: 80, total: { minor: 0, currency: 'USD' }, conversations: 0, questionsAsked: 0, jobsRun: 0,
  daily: [], breakdown: { person: [], job: [], model: [], tool: [] }, monthKey: '2026-11', months: ['2026-11'],
}

async function loaded(routes: Record<string, Answer | ((r: Req) => Answer)>) {
  const s = server(routes)
  const agent = new HttpAgent({ fetch: s.fetch, now: () => 5000 })
  const heard: AgentNotice[] = []
  agent.onNotice(n => heard.push(n))
  await agent.whenLoaded()
  return { agent, heard, ...s }
}
const errorOf = (p: Promise<unknown>): Promise<unknown> => p.then(() => 'resolved', (e: unknown) => e)
/** Every read the app starts with: all but the Library's, which its page asks for. */
const firstReads = () => Object.keys(reads()).filter(k => !k.startsWith('GET /api/library'))
const unread = (agent: HttpAgent) => Object.entries(agent.read().resources).filter(([, r]) => r.status !== 'ready').map(([k]) => k)

describe('reads', () => {
  test('before anything is read: the same loading objects every time, in the product shape, and nothing asked of the server', () => {
    const s = server({})
    const c = new HttpAgent({ fetch: s.fetch })
    expect(c.read()).toBe(c.read())
    expect(c.getSnapshot()).toBe(c.getSnapshot())
    expect(c.me()).toBeNull()
    expect(AgentDataSchema.parse(c.read()).status).toBe('loading')
    AgentStateSchema.parse(c.getSnapshot())
    expect(s.calls).toEqual([])
  })

  test('the first reads: me first, one fetch per resource, same origin, no cookie leaving it, and read() stays stable', async () => {
    const { agent, calls } = await loaded(reads({ settings: { personal: [record('g:theme', 'Dark', 3), record('m:learn', true, 2)], brand: [record('g:tz', 'Europe/London', 1)] } }))
    expect(calls[0].path).toBe('/api/me')
    expect(calls.map(c => `${c.method} ${c.path}`).sort()).toEqual(firstReads().sort())
    for (const c of calls) { expect(c.credentials).toBe('same-origin'); expect(c.path.startsWith('/api/')).toBe(true) }
    expect(AgentDataSchema.parse(agent.read())).toMatchObject({ status: 'ready', people: { members: [{ id: ME_ID }, { id: 'm_dana' }] }, meta: { currentUser: { id: ME_ID, role: 'Admin' } } })
    expect(MeSchema.parse(agent.me()).memberId).toBe(ME_ID)
    expect(agent.getSnapshot()).toMatchObject({ settings: { 'g:theme': 'Dark', 'g:tz': 'Europe/London' }, toggles: { 'm:learn': true } })
    expect(unread(agent)).toEqual(['library'])
    expect(agent.read()).toBe(agent.read())
    expect(agent.auditExportUrl()).toBe('/api/audit/export.csv')
    expect(agent.dataExportUrl()).toBe('/api/data-access/export')
    expect(agent.signOutUrl()).toBe('/cdn-cgi/access/logout')
  })

  test('Export everything\'s check (route 96) resolves on its size and rejects with the refusal, reason included', async () => {
    const ok = await loaded({ ...reads(), 'GET /api/data-access/export/check': { body: { stores: 24, items: 1234 } } })
    await expect(ok.agent.checkDataExport()).resolves.toBeUndefined()
    expect(ok.calls.map(c => `${c.method} ${c.path}`)).toContain('GET /api/data-access/export/check')
    const big = await loaded({ ...reads(), 'GET /api/data-access/export/check': refusal(409, 'conflict', { reason: 'too_large' }) })
    await expect(big.agent.checkDataExport()).rejects.toMatchObject({ code: 'conflict', reason: 'too_large' })
    // A refusal isn't the signed-out state.
    expect(big.agent.read().resources.meta.status).toBe('ready')
  })

  test("the change history's file is read, not navigated to: a refusal rejects and the app stays signed in", async () => {
    const ok = await loaded({ ...reads(), 'GET /api/audit/export.csv': { body: 'rows' } })
    await expect((await ok.agent.downloadAuditCsv()).text()).resolves.toContain('rows')
    const down = await loaded({ ...reads(), 'GET /api/audit/export.csv': refusal(503, 'unavailable') })
    await expect(down.agent.downloadAuditCsv()).rejects.toMatchObject({ code: 'unavailable' })
    expect(down.agent.read().resources.meta.status).toBe('ready')
  })

  test('me() is there before read().status is ready', async () => {
    const seen: string[] = []
    const r = reads()
    const s = server({ ...r, 'GET /api/settings/brand': () => { seen.push('settings'); return r['GET /api/settings/brand'] } })
    const agent = new HttpAgent({ fetch: s.fetch })
    agent.subscribe(() => { seen.push(`${agent.read().status}:${agent.me() ? 'me' : 'no-me'}`) })
    await agent.whenLoaded()
    expect(seen.filter(x => x.startsWith('ready'))).not.toContain('ready:no-me')
  })

  test('a Member reads the team and the audit log as an Admin does', async () => {
    const member1 = await loaded(reads({ me: me({ role: 'member', can: can(false) }) }))
    expect(member1.calls.map(c => c.path)).toEqual(expect.arrayContaining(['/api/members', '/api/audit']))
    expect(member1.agent.read().resources.audit.status).toBe('ready')
    expect(member1.agent.read().resources.members.status).toBe('ready')
  })

  test.each([
    ['a 401', refusal(401, 'unauthorized'), { status: 'error', error: 'unauthorized' }],
    ['a 403 not invited', refusal(403, 'forbidden', { reason: 'not_invited' }), { status: 'error', error: 'forbidden', reason: 'not_invited' }],
    ['a 403 removed', refusal(403, 'forbidden', { reason: 'removed' }), { status: 'error', error: 'forbidden', reason: 'removed' }],
  ])('%s on me() is the signed-out state: meta says so and nothing else is read', async (_n, answer, meta) => {
    // The other reads start with it and are refused as well (a person who is out is refused everything): none of those
    // refusals reaches the state, so what shows is the one state `meta` tells.
    const others = Object.fromEntries(Object.keys(reads()).filter(k => k !== 'GET /api/me').map(k => [k, answer]))
    const { agent } = await loaded({ 'GET /api/me': answer, ...others })
    expect(agent.read().resources.meta).toEqual(meta)
    expect(agent.read().status).toBe('loading')
    expect(agent.me()).toBeNull()
    expect(Object.entries(agent.read().resources).filter(([k, r]) => k !== 'meta' && r.status === 'error')).toEqual([])
  })

  /** `server`'s answers with a way to hold some paths until they are let go: the order the answers come back in is the test's. */
  function held(routes: Record<string, Answer | ((r: Req) => Answer)>, hold: string[]) {
    const s = server(routes)
    const started: string[] = []
    const gates = new Map(hold.map(path => {
      let resolve!: () => void
      const promise = new Promise<void>(r => { resolve = r })
      return [path, { promise, resolve }] as const
    }))
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const path = new URL(String(input), 'http://x.test').pathname
      started.push(path)
      await gates.get(path)?.promise
      return s.fetch(input, init)
    }
    return { fetch, started, let: (path: string) => gates.get(path)!.resolve() }
  }

  test('the first reads all start before any answer: one round trip, `me` first', async () => {
    const first = firstReads().map(k => k.replace('GET ', '').split('?')[0]!)
    const h = held(reads(), first)
    const agent = new HttpAgent({ fetch: h.fetch })
    const done = agent.whenLoaded()
    await vi.waitFor(() => expect(h.started).toHaveLength(first.length))
    expect(h.started[0]).toBe('/api/me')
    expect(agent.read().resources.meta.status).toBe('loading')
    for (const path of new Set(h.started)) h.let(path)
    await done
    expect(unread(agent)).toEqual(['library'])
  })

  test('the app and the chat list show while the slowest list is still on its way', async () => {
    const h = held(reads(), ['/api/notifications'])
    const agent = new HttpAgent({ fetch: h.fetch })
    const done = agent.whenLoaded()
    await vi.waitFor(() => expect(agent.read().resources.chat.status).toBe('ready'))
    expect(agent.read().status).toBe('ready')
    expect(agent.read().resources.notifications.status).toBe('loading')
    h.let('/api/notifications')
    await done
    expect(agent.read().resources.notifications.status).toBe('ready')
  })

  test('a list that failed before `me` came back is shown once it has, and never before', async () => {
    const h = held({ ...reads(), 'GET /api/members': refusal(503, 'unavailable') }, ['/api/me'])
    const agent = new HttpAgent({ fetch: h.fetch })
    const done = agent.whenLoaded()
    await vi.waitFor(() => expect(agent.read().resources.chat.status).toBe('ready'))
    expect(agent.read().resources.members.status).toBe('loading')
    h.let('/api/me')
    await done
    expect(agent.read().resources.members).toEqual({ status: 'error', error: 'unavailable' })
    expect(agent.read().resources.meta.status).toBe('ready')
  })

  test('an answer that does not parse never reaches the snapshot, and its schema message is logged', async () => {
    const logged: unknown[] = []
    const real = console.error
    console.error = (...a: unknown[]) => { logged.push(a) }
    try {
      const { agent } = await loaded({ ...reads(), 'GET /api/members': { body: { items: [{ id: 'm_x', name: 7 }], nextCursor: null } }, 'GET /api/audit': { text: 'not json' } })
      expect(agent.read().people.members).toEqual([])
      expect(agent.read().resources.members).toEqual({ status: 'error', error: 'unknown' })
      expect(agent.read().resources.audit).toEqual({ status: 'error', error: 'unknown' })
      expect(agent.read().resources.meta.status).toBe('ready')
      expect(logged.length).toBeGreaterThanOrEqual(2)
      const bad = await loaded({ ...reads({ me: { ...me(), role: 'owner' } }) })
      expect(bad.agent.me()).toBeNull()
      expect(bad.agent.read().resources.meta).toEqual({ status: 'error', error: 'unknown' })
    } finally { console.error = real }
  })

  test('retry reads a failed resource again and tells the listeners; the others stay as they were', async () => {
    let fail = true
    const r = reads()
    const { agent } = await loaded({ ...r, 'GET /api/members': () => (fail ? refusal(503, 'unavailable') : r['GET /api/members']) })
    expect(agent.read().resources.members).toEqual({ status: 'error', error: 'unavailable' })
    expect(agent.read().resources.audit.status).toBe('ready')
    fail = false
    let heard = 0
    agent.subscribe(() => { heard++ })
    await agent.retry('members')
    expect(agent.read().resources.members).toEqual({ status: 'ready' })
    expect(agent.read().people.members).toHaveLength(2)
    expect(heard).toBeGreaterThanOrEqual(1)
    await expect(agent.retry('library')).resolves.toBeUndefined()
  })

  test('a retry over a list already held keeps it ready, with its rows, until the new answer lands', async () => {
    let n = 0
    const { agent } = await loaded({ ...reads(), 'GET /api/tools': () => { n += 1; return { body: n === 1 ? TOOLS : { ...TOOLS, connected: [], beingConnected: ['slack'] } } } })
    const p = agent.retry('tools')
    // While the re-read is out the held list stays ready and drawn: no loading status for the page to skeleton on.
    expect(agent.read().resources.tools).toEqual({ status: 'ready' })
    expect(agent.read().tools.connected).toEqual(['slack'])
    await p
    expect(n).toBe(2)
    expect(agent.read().tools.beingConnected).toEqual(['slack'])
    expect(agent.read().resources.tools).toEqual({ status: 'ready' })
  })

  test('a retry with nothing held goes back to loading, as a first load does', async () => {
    let fail = true
    const r = reads()
    const { agent } = await loaded({ ...r, 'GET /api/members': () => (fail ? refusal(503, 'unavailable') : r['GET /api/members']) })
    expect(agent.read().resources.members).toEqual({ status: 'error', error: 'unavailable' })
    fail = false
    const p = agent.retry('members')
    expect(agent.read().resources.members).toEqual({ status: 'loading' })
    await p
    expect(agent.read().resources.members).toEqual({ status: 'ready' })
    expect(agent.read().people.members).toHaveLength(2)
  })

  test('a failed re-read over a list already held keeps the list, still ready, told like a failed refresh', async () => {
    let fail = false
    const { agent } = await loaded({ ...reads(), 'GET /api/tools': () => (fail ? refusal(503, 'unavailable') : { body: TOOLS }) })
    const before = agent.read().tools
    fail = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let calls: unknown[][] = []
    try { await agent.retry('tools'); calls = warn.mock.calls } finally { warn.mockRestore() }
    expect(calls).toEqual([['Inhouse: could not read the tools again.', expect.anything()]])
    expect(agent.read().resources.tools).toEqual({ status: 'ready' })
    expect(agent.read().tools).toEqual(before)
  })

  test('a failed retry over the held team list keeps it ready too', async () => {
    let fail = false
    const r = reads()
    const { agent } = await loaded({ ...r, 'GET /api/members': () => (fail ? refusal(503, 'unavailable') : r['GET /api/members']) })
    fail = true
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try { await agent.retry('members') } finally { warn.mockRestore() }
    expect(agent.read().resources.members).toEqual({ status: 'ready' })
    expect(agent.read().people.members).toHaveLength(2)
  })
})

describe('refusals become AgentErrors', () => {
  const cases: [number, string, string][] = [
    [400, 'invalid', 'invalid'], [401, 'unauthorized', 'unauthorized'], [403, 'forbidden', 'forbidden'], [404, 'not_found', 'not_found'],
    [409, 'conflict', 'conflict'], [429, 'rate_limited', 'rate_limited'], [503, 'unavailable', 'unavailable'], [500, 'unknown', 'unknown'],
    // A connected tool's unreadable answer is a 502 naming bad_answer.
    [502, 'bad_answer', 'bad_answer'],
  ]
  test.each(cases)('status %i with a body naming %s is code %s, with its reason', async (status, code, want) => {
    const { agent } = await loaded({ ...reads(), 'PUT /api/settings/personal/g:theme': refusal(status, code, { reason: 'not_owner' }) })
    const e = await errorOf(agent.setSetting('g:theme', 'Dark')) as AgentError
    expect(e).toBeInstanceOf(AgentError)
    expect([e.code, e.reason]).toEqual([want, 'not_owner'])
  })
  test.each([[401, 'unauthorized'], [503, 'unavailable'], [502, 'unknown']])(
    'status %i with no body of ours is %s', async (status, code) => {
      const { agent } = await loaded({ ...reads(), 'PUT /api/settings/personal/g:theme': { status, text: '<html>nope</html>' } })
      expect(((await errorOf(agent.setSetting('g:theme', 'Dark'))) as AgentError).code).toBe(code)
    })
  test('bad_answer says the tool\'s server sent an answer Inhouse can\'t read, not that it is unavailable', async () => {
    const { agent } = await loaded({ ...reads(), 'PUT /api/settings/personal/g:theme': refusal(502, 'bad_answer') })
    const e = await errorOf(agent.setSetting('g:theme', 'Dark')) as AgentError
    expect(e.message).toBe("The tool's server sent an answer Inhouse can't read.")
  })
  test('a lost connection is offline: the write rejects with it, tells once, and is taken back', async () => {
    // Reads work; every write's request is lost on the way.
    const s = server(reads({ settings: { personal: [record('g:theme', 'Dark', 3)] } }))
    const agent = new HttpAgent({ fetch: (i, init) => ((init?.method ?? 'GET') === 'GET' ? s.fetch(i, init) : Promise.reject(new TypeError('failed to fetch'))) })
    const heard: AgentNotice[] = []
    agent.onNotice(n => heard.push(n))
    await agent.whenLoaded()
    const before = agent.getSnapshot()
    const e = await errorOf(agent.setSetting('g:theme', 'Light')) as AgentError
    expect(e.code).toBe('offline')
    expect(heard).toEqual([{ type: 'error', code: 'offline', text: e.message }])
    expect(agent.getSnapshot()).toBe(before)
  })
  test('a body of ours with a code the server may send passes through as that code (cap reached)', async () => {
    const { agent } = await loaded({ ...reads(), 'PUT /api/settings/personal/g:theme': refusal(429, 'cap_reached') })
    expect(((await errorOf(agent.setSetting('g:theme', 'Dark'))) as AgentError).code).toBe('cap_reached')
  })
})

describe('writes', () => {
  const put = (key: string, scope = 'personal') => `PUT /api/settings/${scope}/${key}`

  test('a setting shows at once, is saved with the rev last read as ifRev, and takes the rev it answers with', async () => {
    let seen: Req | undefined
    const { agent, heard } = await loaded({
      ...reads({ settings: { personal: [record('g:theme', 'Dark', 3)] } }),
      [put('g:theme')]: r => { seen = r; return { body: record('g:theme', 'Light', 4) } },
      [put('m:learn')]: r => { seen = r; return { body: record('m:learn', true, 1) } },
    })
    const p = agent.setSetting('g:theme', 'Light')
    expect(agent.getSnapshot().settings['g:theme'], 'applied before the answer').toBe('Light')
    await p
    expect(JSON.parse(seen!.body!)).toEqual({ value: 'Light', ifRev: 3 })
    expect(seen!.headers['Content-Type']).toBe('application/json')
    await agent.setToggle('m:learn', true)
    expect(JSON.parse(seen!.body!)).toEqual({ value: true, ifRev: 0 })
    expect(agent.getSnapshot().toggles['m:learn']).toBe(true)
    expect(heard).toEqual([])
  })

  test('a setting or a switch leaves read() as it was (nothing it carries changed), and a member change does not', async () => {
    const { agent } = await loaded({ ...reads(), [put('m:ask', 'brand')]: { body: record('m:ask', true, 1) }, 'PUT /api/members/m_dana/role': { body: member('m_dana', { role: 'admin', rev: 2 }) } })
    const data = agent.read()
    await agent.setToggle('m:ask', true)
    expect(agent.read()).toBe(data)
    await agent.setMemberRole('m_dana', 'admin')
    expect(agent.read()).not.toBe(data)
  })

  test("the brand's name is its b:name setting: empty until set, and a save rebuilds read() with the new name", async () => {
    const unset = await loaded(reads())
    expect(unset.agent.read().meta.brand.name).toBe('')
    const { agent } = await loaded({ ...reads({ settings: { brand: [record('b:name', 'Northline Outdoor', 2)] } }), [put('b:name', 'brand')]: { body: record('b:name', 'Northline Trail', 3) } })
    expect(agent.read().meta.brand.name).toBe('Northline Outdoor')
    const before = agent.read()
    await agent.setSetting('b:name', 'Northline Trail')
    expect(agent.read()).not.toBe(before)
    expect(agent.read().meta.brand.name).toBe('Northline Trail')
  })

  test('each scope has its own route, by the key', async () => {
    const paths: string[] = []
    const all = (k: string, v: unknown): Answer => ({ body: record(k, v, 1) })
    const { agent } = await loaded({
      ...reads(),
      [put('g:tz', 'brand')]: r => { paths.push(r.path); return all('g:tz', 'Europe/Paris') },
      [put('stage', 'technical')]: r => { paths.push(r.path); return all('stage', 'Act') },
      [put('g:name')]: r => { paths.push(r.path); return all('g:name', 'ops') },
    })
    await agent.setSetting('g:tz', 'Europe/Paris'); await agent.setSetting('stage', 'Act'); await agent.setSetting('g:name', 'ops')
    expect(paths).toEqual(['/api/settings/brand/g:tz', '/api/settings/technical/stage', '/api/settings/personal/g:name'])
  })

  test('a failed write is taken back with the very objects it had, and tells once', async () => {
    const { agent, heard } = await loaded({ ...reads({ settings: { personal: [record('g:theme', 'Dark', 3)] } }), [put('g:theme')]: refusal(503, 'unavailable') })
    const before = { snap: agent.getSnapshot(), data: agent.read() }
    const p = agent.setSetting('g:theme', 'Light')
    expect(agent.getSnapshot().settings['g:theme']).toBe('Light')
    const e = await errorOf(p) as AgentError
    expect(e.code).toBe('unavailable')
    expect(agent.getSnapshot()).toBe(before.snap)
    expect(agent.read()).toBe(before.data)
    expect(heard).toEqual([{ type: 'error', code: 'unavailable', text: e.message }])
  })

  test('a stale ifRev puts the current record in the snapshot and the error, and the next write sends its rev', async () => {
    const answers: Answer[] = [refusal(409, 'conflict', { current: record('g:theme', 'Light', 7) }), { body: record('g:theme', 'Dark', 8) }]
    const bodies: unknown[] = []
    const { agent, heard } = await loaded({ ...reads({ settings: { personal: [record('g:theme', 'Dark', 3)] } }), [put('g:theme')]: r => { bodies.push(JSON.parse(r.body!)); return answers.shift()! } })
    const e = await errorOf(agent.setSetting('g:theme', 'System')) as AgentError
    expect([e.code, (e.current as { value: string }).value]).toEqual(['conflict', 'Light'])
    expect(agent.getSnapshot().settings['g:theme']).toBe('Light')
    expect(heard).toHaveLength(1)
    await agent.setSetting('g:theme', 'Dark')
    expect(bodies).toEqual([{ value: 'System', ifRev: 3 }, { value: 'Dark', ifRev: 7 }])
  })

  test('a setting or value outside the registry never leaves the client: invalid, one notice, nothing changed', async () => {
    const { agent, heard, calls } = await loaded(reads())
    const snap = agent.getSnapshot()
    const n = calls.length
    for (const run of [
      () => agent.setSetting('no:such', 'x'), () => agent.setSetting('g:theme', 'Neon'), () => agent.setSetting('m:ask', 'yes'), () => agent.setToggle('g:theme', true),
      () => agent.setSetting(`p:${ME_ID}`, 'Admin'), () => agent.setSetting('d:support', 'on'), () => agent.setSetting(`photo:${ME_ID}`, 'data:image/png;base64,AAAA'),
    ]) expect(((await errorOf(run())) as AgentError).code).toBe('invalid')
    expect(agent.getSnapshot()).toBe(snap)
    expect(calls).toHaveLength(n)
    expect(heard.every(x => x.type === 'error' && x.code === 'invalid')).toBe(true)
    expect(heard).toHaveLength(7)
  })

  test('a reset stores null and removes the value from both maps', async () => {
    const { agent } = await loaded({ ...reads({ settings: { personal: [record('g:theme', 'Dark', 3)] } }), [put('g:theme')]: { body: record('g:theme', null, 4) } })
    await agent.setSetting('g:theme', null)
    expect(agent.getSnapshot().settings['g:theme']).toBeUndefined()
  })

  fcTest.prop([fc.constantFrom(401, 409, 503)], { numRuns: 30 })(
    'any refusal of a setting write leaves the snapshot as it was and tells exactly once, with the same code it rejects with', async status => {
      const { agent, heard } = await loaded({ ...reads({ settings: { personal: [record('g:theme', 'Dark', 3)] } }), [put('g:theme')]: { status, text: '{}' } })
      const before = agent.getSnapshot()
      const e = await errorOf(agent.setSetting('g:theme', 'Light')) as AgentError
      expect(e).toBeInstanceOf(AgentError)
      expect(agent.getSnapshot()).toBe(before)
      expect(heard).toEqual([{ type: 'error', code: e.code, text: e.message }])
    })

  test('a 401 on a write puts the client in the signed-out state', async () => {
    const { agent } = await loaded({ ...reads(), [put('g:theme')]: refusal(401, 'unauthorized') })
    await errorOf(agent.setSetting('g:theme', 'Light'))
    expect(agent.read().resources.meta).toMatchObject({ status: 'error', error: 'unauthorized' })
  })

  test('the name is on the member record too: both are read again after it is saved', async () => {
    let people = [member(ME_ID, { role: 'admin', rev: 1 })]
    const { agent } = await loaded({
      ...reads(),
      'GET /api/members': () => ({ body: { items: people, nextCursor: null } }),
      'GET /api/me': () => ({ body: me({ name: 'Sam Example' }) }),
      [put('g:name')]: () => { people = [member(ME_ID, { role: 'admin', rev: 2, name: 'Sam Example' })]; return { body: record('g:name', 'Sam Example', 1) } },
    })
    await agent.setSetting('g:name', 'Sam Example')
    expect(agent.read().people.members[0]).toMatchObject({ name: 'Sam Example', rev: 2 })
    expect(agent.me()?.name).toBe('Sam Example')
  })

  test('a photo is sent as bytes with its type, and null removes it', async () => {
    const seen: Req[] = []
    let bytes: Uint8Array | undefined
    const r = reads()
    const s = server({
      ...r,
      'PUT /api/photo': q => { seen.push(q); return { body: { photoUrl: `/api/members/${ME_ID}/photo`, rev: 2 } } },
      'DELETE /api/photo': q => { seen.push(q); return { body: { photoUrl: null, rev: 3 } } },
    })
    const base = s.fetch
    const agent = new HttpAgent({ fetch: (i, init) => { if (init?.body instanceof Uint8Array) bytes = init.body; return base(i, init) } })
    await agent.whenLoaded()
    await agent.setPhoto(ME_ID, 'data:image/png;base64,iVBORw0KGgo=')
    expect(seen[0].headers['Content-Type']).toBe('image/png')
    expect([...bytes!]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    expect(agent.me()?.photoUrl).toBe(`/api/members/${ME_ID}/photo`)
    await agent.setPhoto(ME_ID, null)
    expect(seen[1].method).toBe('DELETE')
    expect(agent.me()?.photoUrl).toBeNull()
    expect(((await errorOf(agent.setPhoto('m_nobody', 'data:image/png;base64,AAAA'))) as AgentError).code).toBe('not_found')
    expect(((await errorOf(agent.setPhoto('m_dana', 'data:image/png;base64,AAAA'))) as AgentError).code).toBe('forbidden')
    expect(((await errorOf(agent.setPhoto(ME_ID, 'data:text/html;base64,AAAA'))) as AgentError).reason).toBe('bad_type')
  })

  test("the brand's logo: read with the brand's settings, sent as bytes with its type, taken back when refused, and null removes it", async () => {
    const PNG2 = 'data:image/png;base64,iVBORw0KGgoAAAA='
    const url = (v: string) => `/api/brand/logo?v=${v}`
    const seen: Req[] = []
    let answer: Answer = { body: { logoUrl: url('b') } }
    const { agent } = await loaded({
      ...reads(),
      'GET /api/settings/brand': { body: { items: [], logoUrl: url('a') } },
      'PUT /api/brand/logo': q => { seen.push(q); return answer },
      'DELETE /api/brand/logo': { body: { logoUrl: null } },
    })
    const shown = () => agent.read().meta.brand.logoUrl
    expect(shown()).toBe(url('a'))
    const saving = agent.setBrandLogo(PNG2)
    expect(shown(), 'the picked logo shows while it saves').toBe(PNG2)
    await saving
    expect(seen[0].headers['Content-Type']).toBe('image/png')
    expect(shown()).toBe(url('b'))
    answer = refusal(503, 'unavailable')
    expect(((await errorOf(agent.setBrandLogo(PNG2))) as AgentError).code).toBe('unavailable')
    expect(shown(), 'the saved logo is back').toBe(url('b'))
    answer = refusal(409, 'conflict', { current: { logoUrl: url('c') } })
    expect(((await errorOf(agent.setBrandLogo(PNG2))) as AgentError).code).toBe('conflict')
    expect(shown(), "someone else's logo").toBe(url('c'))
    expect(((await errorOf(agent.setBrandLogo('data:image/svg+xml;base64,AAAA'))) as AgentError).reason).toBe('bad_type')
    expect(seen).toHaveLength(3)
    await agent.setBrandLogo(null)
    expect(shown()).toBeNull()
  })

  test('members: invite, role and removal send the rev read, and a conflict shows the current record', async () => {
    const seen: Req[] = []
    const answers: Record<string, Answer> = {
      'POST /api/members/invites': { status: 201, body: member('m_new', { status: 'invited', email: 'robin@example.test' }) },
      'PUT /api/members/m_dana/role': { body: member('m_dana', { role: 'admin', rev: 2 }) },
      'DELETE /api/members/m_dana?ifRev=2': { body: member('m_dana', { status: 'removed', rev: 3 }) },
    }
    const { agent } = await loaded({ ...reads(), ...Object.fromEntries(Object.entries(answers).map(([k, a]) => [k, (r: Req) => { seen.push(r); return a }])) })
    await agent.inviteMember({ name: 'Robin Example', email: 'robin@example.test', role: 'member' })
    expect(agent.read().people.members.map(m => m.id)).toEqual([ME_ID, 'm_dana', 'm_new'])
    expect(JSON.parse(seen[0].body!)).toEqual({ name: 'Robin Example', email: 'robin@example.test', role: 'member' })
    await agent.setMemberRole('m_dana', 'admin')
    expect(JSON.parse(seen[1].body!)).toEqual({ role: 'admin', ifRev: 1 })
    expect(agent.read().people.members.find(m => m.id === 'm_dana')).toMatchObject({ role: 'admin', rev: 2 })
    await agent.removeMember('m_dana')
    expect(agent.read().people.members.find(m => m.id === 'm_dana')?.status).toBe('removed')
  })

  test('members: a stale rev and the last Admin are conflicts; an invalid invite or role never leaves the client', async () => {
    const { agent, calls } = await loaded({
      ...reads(),
      'PUT /api/members/m_dana/role': refusal(409, 'conflict', { current: member('m_dana', { role: 'admin', rev: 5 }) }),
      [`DELETE /api/members/${ME_ID}?ifRev=1`]: refusal(409, 'conflict', { reason: 'last_admin' }),
      'POST /api/members/invites': refusal(409, 'conflict', { reason: 'already_member' }),
    })
    const stale = await errorOf(agent.setMemberRole('m_dana', 'member')) as AgentError
    expect([stale.code, (stale.current as { rev: number }).rev]).toEqual(['conflict', 5])
    expect(agent.read().people.members.find(m => m.id === 'm_dana')).toMatchObject({ role: 'admin', rev: 5 })
    expect((await errorOf(agent.removeMember(ME_ID)) as AgentError).reason).toBe('last_admin')
    expect(agent.read().people.members.find(m => m.id === ME_ID)?.status).toBe('active')
    expect((await errorOf(agent.inviteMember({ name: 'A', email: 'a@example.test', role: 'member' })) as AgentError).reason).toBe('already_member')
    expect(agent.read().people.members).toHaveLength(2)
    const n = calls.length
    for (const run of [() => agent.inviteMember({ name: ' ', email: 'a@example.test', role: 'member' }), () => agent.inviteMember({ name: 'A', email: 'nope', role: 'member' }), () => agent.inviteMember({ name: 'A', email: 'a@example.test', role: 'inhouse' as never }), () => agent.setMemberRole('m_dana', 'inhouse' as never)]) {
      expect(((await errorOf(run())) as AgentError).code).toBe('invalid')
    }
    expect(calls).toHaveLength(n)
  })

  test('a refused invite sends one notice, and none when the caller tells the person itself', async () => {
    const { agent } = await loaded({ ...reads(), 'POST /api/members/invites': refusal(409, 'conflict', { reason: 'already_member' }) })
    const told: string[] = []
    agent.onNotice(n => told.push(n.type))
    const again = { name: 'A', email: 'a@example.test', role: 'member' as const }
    for (const input of [again, { ...again, email: 'nope' }]) await errorOf(agent.inviteMember(input, { quiet: true }))
    expect(told).toEqual([])
    expect((await errorOf(agent.inviteMember(again)) as AgentError).reason).toBe('already_member')
    expect(told).toEqual(['error'])
  })

  test('the name is written at the member rev, which a photo or a role change moved', async () => {
    let seen: unknown
    const { agent } = await loaded({ ...reads({ members: [member(ME_ID, { role: 'admin', rev: 4 })], settings: { personal: [record('g:name', 'Sam Mercer', 1)] } }), 'GET /api/me': { body: me() }, [put('g:name')]: r => { seen = JSON.parse(r.body!); return { body: record('g:name', 'Sam', 5) } } })
    await agent.setSetting('g:name', 'Sam')
    expect(seen).toEqual({ value: 'Sam', ifRev: 4 })
  })

})

/** A record the fake server revs the way the real one does: a write at any rev but the current one is a 409 with the record. */
function revved(key: string, first: { value: unknown; rev: number }, refuse?: (n: number) => Answer | undefined) {
  const rec = { ...first }
  let n = 0
  const sent: number[] = []
  const answer = (r: Req): Answer => {
    const { value, ifRev } = JSON.parse(r.body!) as { value: unknown; ifRev: number }
    sent.push(ifRev)
    const no = refuse?.(++n)
    if (no) return no
    if (ifRev !== rec.rev) return refusal(409, 'conflict', { current: record(key, rec.value, rec.rev) })
    rec.value = value; rec.rev++
    return { body: record(key, rec.value, rec.rev) }
  }
  return { answer, sent, rec }
}

describe('writes to one record go one at a time', () => {
  test('two overlapping toggles on one key: the second sends the rev the first answered with, both save, no notice, the last value stays', async () => {
    const k = revved('m:learn', { value: true, rev: 2 })
    const { agent, heard } = await loaded({ ...reads({ settings: { personal: [record('m:learn', true, 2)] } }), 'PUT /api/settings/personal/m:learn': k.answer })
    const first = agent.setToggle('m:learn', false)
    const second = agent.setToggle('m:learn', true)
    expect(agent.getSnapshot().toggles['m:learn'], 'the change shows at once').toBe(true)
    await Promise.all([first, second])
    expect(k.sent).toEqual([2, 3])
    expect(heard).toEqual([])
    expect(agent.getSnapshot().toggles['m:learn']).toBe(true)
    expect(k.rec).toEqual({ value: true, rev: 4 })
  })

  test('the screen shows the second change throughout, not the first answer', async () => {
    const k = revved('m:learn', { value: true, rev: 2 })
    const { agent } = await loaded({ ...reads({ settings: { personal: [record('m:learn', true, 2)] } }), 'PUT /api/settings/personal/m:learn': k.answer })
    const seen: unknown[] = []
    agent.subscribe(() => seen.push(agent.getSnapshot().toggles['m:learn']))
    await Promise.all([agent.setToggle('m:learn', false), agent.setToggle('m:learn', true)])
    expect(seen.at(-1)).toBe(true)
    // After the second change was applied, the value never goes back to the first write's.
    const second = seen.indexOf(true, 1)
    expect(seen.slice(second)).not.toContain(false)
  })

  test('two overlapping role changes on one member both save', async () => {
    let rev = 1
    const sent: number[] = []
    const { agent, heard } = await loaded({
      ...reads(),
      'PUT /api/members/m_dana/role': r => {
        const b = JSON.parse(r.body!) as { role: string; ifRev: number }
        sent.push(b.ifRev)
        if (b.ifRev !== rev) return refusal(409, 'conflict', { current: member('m_dana', { rev }) })
        rev++
        return { body: member('m_dana', { role: b.role, rev }) }
      },
    })
    await Promise.all([agent.setMemberRole('m_dana', 'admin'), agent.setMemberRole('m_dana', 'member')])
    expect(sent).toEqual([1, 2])
    expect(heard).toEqual([])
    expect(agent.read().people.members.find(m => m.id === 'm_dana')).toMatchObject({ role: 'member', rev: 3 })
  })

  test('the name saved twice in a row: each carries the member rev the earlier save left', async () => {
    let rev = 1
    const sent: number[] = []
    const { agent, heard } = await loaded({
      ...reads({ members: [member(ME_ID, { role: 'admin', rev: 1 })], settings: { personal: [record('g:name', 'Sam Mercer', 1)] } }),
      'GET /api/members': () => ({ body: { items: [member(ME_ID, { role: 'admin', rev })], nextCursor: null } }),
      'PUT /api/settings/personal/g:name': r => {
        const b = JSON.parse(r.body!) as { value: string; ifRev: number }
        sent.push(b.ifRev)
        if (b.ifRev !== rev) return refusal(409, 'conflict', { current: record('g:name', 'x', rev) })
        rev++
        return { body: record('g:name', b.value, rev) }
      },
    })
    await Promise.all([agent.setSetting('g:name', 'Sam A'), agent.setSetting('g:name', 'Sam B')])
    expect(sent).toEqual([1, 2])
    expect(heard).toEqual([])
  })

  test('the first of two overlapping writes refused: only it is taken back, and the second still saves at the rev the refusal gave', async () => {
    const k = revved('m:learn', { value: true, rev: 2 }, n => (n === 1 ? refusal(409, 'conflict', { current: record('m:learn', true, 5) }) : undefined))
    // The refusal's `current` rev is the one the second must send, so the fake holds the record at 5.
    k.rec.rev = 5
    const { agent, heard } = await loaded({ ...reads({ settings: { personal: [record('m:learn', true, 2)] } }), 'PUT /api/settings/personal/m:learn': k.answer })
    const first = errorOf(agent.setToggle('m:learn', false))
    const second = agent.setToggle('m:learn', true)
    expect(((await first) as AgentError).code).toBe('conflict')
    await second
    expect(k.sent).toEqual([2, 5])
    expect(heard).toHaveLength(1)
    expect(agent.getSnapshot().toggles['m:learn']).toBe(true)
  })

  test('a refusal on one of two writes to different keys takes back only its own change', async () => {
    const { agent, heard } = await loaded({
      ...reads(),
      'PUT /api/settings/personal/m:learn': refusal(503, 'unavailable'),
      'PUT /api/settings/brand/m:ask': { body: record('m:ask', true, 1) },
    })
    const refused = errorOf(agent.setToggle('m:learn', true))
    const kept = agent.setToggle('m:ask', true)
    expect(agent.getSnapshot().toggles).toMatchObject({ 'm:learn': true, 'm:ask': true })
    expect(((await refused) as AgentError).code).toBe('unavailable')
    await kept
    expect(agent.getSnapshot().toggles['m:learn']).toBeUndefined()
    expect(agent.getSnapshot().toggles['m:ask']).toBe(true)
    expect(heard).toHaveLength(1)
  })
})

describe('queued writes that are refused go back to what the server last confirmed', () => {
  const lost = refusal(503, 'unavailable')
  const key = 'PUT /api/settings/personal/g:theme'

  test('two switches or settings queued, both refused with nothing to show: the loaded value', async () => {
    const { agent, heard } = await loaded({ ...reads({ settings: { personal: [record('g:theme', 'Dark', 3)] } }), [key]: lost })
    const a = errorOf(agent.setSetting('g:theme', 'Light'))
    const b = errorOf(agent.setSetting('g:theme', 'System'))
    expect(agent.getSnapshot().settings['g:theme']).toBe('System')
    await Promise.all([a, b])
    expect(agent.getSnapshot().settings['g:theme']).toBe('Dark')
    expect(heard).toHaveLength(2)
  })

  test('two role changes queued, both refused: the loaded role', async () => {
    const { agent } = await loaded({ ...reads(), 'PUT /api/members/m_dana/role': lost })
    await Promise.all([errorOf(agent.setMemberRole('m_dana', 'admin')), errorOf(agent.setMemberRole('m_dana', 'member'))])
    expect(agent.read().people.members.find(m => m.id === 'm_dana')).toMatchObject({ role: 'member', rev: 1 })
    const both = await loaded({ ...reads(), 'PUT /api/members/m_dana/role': lost })
    await Promise.all([errorOf(both.agent.setMemberRole('m_dana', 'admin')), errorOf(both.agent.setMemberRole('m_dana', 'admin'))])
    expect(both.agent.read().people.members.find(m => m.id === 'm_dana')?.role).toBe('member')
  })

  test('two removals queued, both refused: the person is still there', async () => {
    const { agent } = await loaded({ ...reads(), 'DELETE /api/members/m_dana?ifRev=1': lost })
    await Promise.all([errorOf(agent.removeMember('m_dana')), errorOf(agent.removeMember('m_dana'))])
    expect(agent.read().people.members.find(m => m.id === 'm_dana')?.status).toBe('active')
  })

  test('two photos queued, both refused: the loaded photo', async () => {
    const own = `/api/members/${ME_ID}/photo`
    const { agent } = await loaded({ ...reads({ me: me({ photoUrl: own }), members: [member(ME_ID, { role: 'admin', photo: own })] }), 'PUT /api/photo': lost })
    await Promise.all([errorOf(agent.setPhoto(ME_ID, 'data:image/png;base64,iVBORw0KGgo=')), errorOf(agent.setPhoto(ME_ID, 'data:image/png;base64,iVBORw0KGgoAAAA='))])
    expect(agent.me()?.photoUrl).toBe(own)
    expect(agent.read().people.members.find(m => m.id === ME_ID)?.photo).toBe(own)
  })

  test('the first refused and the second saved: the second\'s value', async () => {
    const answers: Answer[] = [lost, { body: record('g:theme', 'System', 4) }]
    const { agent } = await loaded({ ...reads({ settings: { personal: [record('g:theme', 'Dark', 3)] } }), [key]: () => answers.shift()! })
    await Promise.all([errorOf(agent.setSetting('g:theme', 'Light')), agent.setSetting('g:theme', 'System')])
    expect(agent.getSnapshot().settings['g:theme']).toBe('System')
  })

  test('the first saved and the second refused: the first\'s value', async () => {
    const answers: Answer[] = [{ body: record('g:theme', 'Light', 4) }, lost]
    const { agent } = await loaded({ ...reads({ settings: { personal: [record('g:theme', 'Dark', 3)] } }), [key]: () => answers.shift()! })
    await Promise.all([agent.setSetting('g:theme', 'Light'), errorOf(agent.setSetting('g:theme', 'System'))])
    expect(agent.getSnapshot().settings['g:theme']).toBe('Light')
  })

  test('a role change refused while a photo is queued on the same member: each goes back on its own field', async () => {
    const own = `/api/members/${ME_ID}/photo`
    const { agent } = await loaded({
      ...reads({ me: me({ photoUrl: null }), members: [member(ME_ID, { role: 'admin' }), member('m_dana')] }),
      [`PUT /api/members/${ME_ID}/role`]: lost, 'PUT /api/photo': { body: { photoUrl: own, rev: 2 } },
      'GET /api/members': { body: { items: [member(ME_ID, { role: 'admin', photo: own, rev: 2 }), member('m_dana')], nextCursor: null } },
    })
    await Promise.all([errorOf(agent.setMemberRole(ME_ID, 'member')), agent.setPhoto(ME_ID, 'data:image/png;base64,iVBORw0KGgo=')])
    const mine = agent.read().people.members.find(m => m.id === ME_ID)!
    expect(mine.role, 'the refused role change is taken back').toBe('admin')
    expect(mine.photo, 'the photo that saved stays').toBe(own)
  })
})

describe('a refused write leaves a later queued write on the same field showing', () => {
  /** The second request of a path waits on `release`; the first is answered at once with `first`. */
  function held(routes: Record<string, Answer | ((r: Req) => Answer)>, path: string, first: Answer, second: Answer) {
    let release!: () => void
    const gate = new Promise<void>(r => { release = r })
    const s = server(routes)
    let n = 0
    const fetchIt: typeof fetch = async (i, init) => {
      if (String(i).endsWith(path) && (init?.method ?? 'GET') !== 'GET') {
        if (n++ === 0) return new Response(JSON.stringify(first.body ?? {}), { status: first.status ?? 200 })
        await gate
        return new Response(JSON.stringify(second.body ?? {}), { status: second.status ?? 200 })
      }
      return s.fetch(i, init)
    }
    return { fetch: fetchIt, release }
  }

  test('photos: the first refused, the second still in flight: the second\'s picture is on screen', async () => {
    const own = `/api/members/${ME_ID}/photo`
    const PNG2 = 'data:image/png;base64,iVBORw0KGgoAAAA='
    const h = held(reads({ me: me({ photoUrl: null }), members: [member(ME_ID, { role: 'admin' })] }), '/api/photo', refusal(503, 'unavailable'), { body: { photoUrl: own, rev: 2 } })
    const agent = new HttpAgent({ fetch: h.fetch })
    await agent.whenLoaded()
    const first = errorOf(agent.setPhoto(ME_ID, 'data:image/png;base64,iVBORw0KGgo='))
    const second = agent.setPhoto(ME_ID, PNG2)
    expect(((await first) as AgentError).code).toBe('unavailable')
    expect(agent.me()?.photoUrl, 'the second change stays on screen while it saves').toBe(PNG2)
    h.release()
    await second
    expect(agent.me()?.photoUrl).toBe(own)
  })

})

// The photo is on screen twice (the account menu from `me`, the team list from the person's row), and the client may hold
// no row for the person at all. Ways it could break, written down before the tests:
//  - a refusal goes back to what the screen showed when the write was made, which may be an earlier unsaved photo;
//  - "no photo", confirmed by the server, is treated as "nothing confirmed" and the screen's value is used instead;
//  - the confirmed photo is only known when the team list holds the person's row (not for a person who may not read the
//    team, or whose row is on a later page);
//  - a read of who is signed in, made after a name save or a role change, puts the old photo back in the account menu
//    while a new one is still being saved, or its answer isn't what a later refusal goes back to.
describe('a refused photo goes back to what the server has, whatever the client loaded', () => {
  const lost = refusal(503, 'unavailable')
  const own = `/api/members/${ME_ID}/photo`
  const PNG = 'data:image/png;base64,iVBORw0KGgo='
  const PNG2 = 'data:image/png;base64,iVBORw0KGgoAAAA='
  const NAME = 'PUT /api/settings/personal/g:name'
  /** A Member who may not read the team: the list is never read, so the client holds no row for them. */
  const alone = (photoUrl: string | null) => ({ ...reads({ me: me({ role: 'member', can: can(false), photoUrl }) }), 'GET /api/members': refusal(403, 'forbidden') })
  /** A person whose own row isn't in the team as read. */
  const offPage = (photoUrl: string | null) => ({ ...reads({ me: me({ photoUrl }) }), 'GET /api/members': { body: { items: [member('m_dana')], nextCursor: null } } })
  /** The team read after a save is refused for a person who may not read it, and the client says so on the console. */
  async function quiet<T>(run: () => Promise<T>): Promise<T> {
    const warn = console.warn
    console.warn = () => undefined
    try { return await run() } finally { console.warn = warn }
  }

  test('no photo loaded, two photos queued, both refused: no photo, in the account menu and in the team list', async () => {
    const { agent } = await loaded({ ...reads(), 'PUT /api/photo': lost })
    await Promise.all([errorOf(agent.setPhoto(ME_ID, PNG)), errorOf(agent.setPhoto(ME_ID, PNG2))])
    expect(agent.me()?.photoUrl).toBeNull()
    expect(agent.read().people.members.find(m => m.id === ME_ID)?.photo).toBeNull()
  })

  test.each([['a Member who may not read the team', alone], ['a person whose row is not on the page read', offPage]])(
    '%s, a photo loaded, two photos queued, both refused: the loaded photo', async (_who, routes) => {
      const { agent, calls } = await loaded({ ...routes(own), 'PUT /api/photo': lost })
      await Promise.all([errorOf(agent.setPhoto(ME_ID, PNG)), errorOf(agent.setPhoto(ME_ID, PNG2))])
      expect(agent.me()?.photoUrl).toBe(own)
      expect(agent.read().people.members.some(m => m.id === ME_ID), 'the client holds no row for them').toBe(false)
      expect(calls.filter(c => c.path === '/api/photo')).toHaveLength(2)
    })

  test.each([['a Member who may not read the team', alone], ['a person whose row is not on the page read', offPage]])(
    '%s: the first photo saved and the second refused: the served picture, not the first one\'s data', async (_who, routes) => {
      const answers: Answer[] = [{ body: { photoUrl: own, rev: 2 } }, lost]
      const { agent } = await loaded({ ...routes(null), 'PUT /api/photo': () => answers.shift()! })
      await quiet(() => Promise.all([agent.setPhoto(ME_ID, PNG), errorOf(agent.setPhoto(ME_ID, PNG2))]))
      expect(agent.me()?.photoUrl).toBe(own)
    })

  test('the first photo refused with the photo as it is now, the second refused with nothing to show: the photo the first refusal told of', async () => {
    const answers: Answer[] = [refusal(409, 'conflict', { current: { photoUrl: own, rev: 2 } }), lost]
    const { agent } = await loaded({ ...offPage(null), 'PUT /api/photo': () => answers.shift()! })
    await Promise.all([errorOf(agent.setPhoto(ME_ID, PNG)), errorOf(agent.setPhoto(ME_ID, PNG2))])
    expect(agent.me()?.photoUrl).toBe(own)
  })

  test('the team read after a photo is saved says it has since gone (removed on another device), and the next photo is refused: no photo', async () => {
    const answers: Answer[] = [{ body: { photoUrl: own, rev: 2 } }, lost]
    // The team's rows are served with no photo: by the read after the save the saved photo is gone again (removed elsewhere, so the row's rev moved on).
    let reads2 = 0
    const { agent } = await loaded({ ...reads(), 'GET /api/members': () => ({ body: { items: [member(ME_ID, { role: 'admin', rev: reads2++ === 0 ? 1 : 3 }), member('m_dana')], nextCursor: null } }), 'PUT /api/photo': () => answers.shift()! })
    await Promise.all([agent.setPhoto(ME_ID, PNG), errorOf(agent.setPhoto(ME_ID, PNG2))])
    expect(agent.me()?.photoUrl).toBeNull()
    expect(agent.read().people.members.find(m => m.id === ME_ID)?.photo).toBeNull()
  })

  test.each<[string, (a: HttpAgent) => Promise<void>]>([
    ['a name save', a => a.setSetting('g:name', 'Sam B')],
    ['their own role change', a => a.setMemberRole(ME_ID, 'member')],
  ])('%s with a photo waiting behind it: the account menu keeps the new photo, it never goes back to the old one', async (_what, first) => {
    let photo: string | null = null
    const { agent, heard } = await loaded({
      ...reads({ settings: { personal: [record('g:name', 'Sam Mercer', 1)] } }),
      'GET /api/me': () => ({ body: me({ photoUrl: photo }) }),
      'GET /api/members': () => ({ body: { items: [member(ME_ID, { role: 'admin', photo }), member('m_dana')], nextCursor: null } }),
      [NAME]: { body: record('g:name', 'Sam B', 2) },
      [`PUT /api/members/${ME_ID}/role`]: { body: member(ME_ID, { rev: 2 }) },
      'PUT /api/photo': () => { photo = own; return { body: { photoUrl: own, rev: 2 } } },
    })
    const seen: unknown[] = []
    const saved = [first(agent), agent.setPhoto(ME_ID, PNG)]
    agent.subscribe(() => seen.push(agent.me()?.photoUrl))
    await Promise.all(saved)
    expect(heard).toEqual([])
    expect(seen.filter(p => p !== PNG && p !== own), 'only the new photo, then the served one').toEqual([])
    expect(seen.at(-1)).toBe(own)
  })

  test('who is signed in is read again while a photo waits, and the photo is then refused: what that read said, not what was loaded', async () => {
    // Another device gave this person a photo after the first load; the read after the name save learns of it.
    let asked = 0
    const { agent } = await loaded({
      ...alone(null),
      'GET /api/me': () => ({ body: me({ role: 'member', can: can(false), photoUrl: asked++ === 0 ? null : own }) }),
      [NAME]: { body: record('g:name', 'Sam B', 2) },
      'PUT /api/photo': lost,
    })
    await quiet(() => Promise.all([agent.setSetting('g:name', 'Sam B'), errorOf(agent.setPhoto(ME_ID, PNG))]))
    expect(agent.me()?.photoUrl).toBe(own)
  })

  type Step = { kind: 'photo'; to: string | null; answer: 'saved' | 'lost' | 'changed elsewhere' } | { kind: 'name'; answer: 'saved' | 'lost' }
  const step: fc.Arbitrary<Step> = fc.oneof(
    { weight: 3, arbitrary: fc.record({ kind: fc.constant('photo' as const), to: fc.constantFrom(PNG, PNG2, null), answer: fc.constantFrom('saved' as const, 'lost' as const, 'changed elsewhere' as const) }) },
    { weight: 1, arbitrary: fc.record({ kind: fc.constant('name' as const), answer: fc.constantFrom('saved' as const, 'lost' as const) }) },
  )

  // Photo and name writes made together, each answered as drawn (saved, refused with nothing to show, or refused because
  // another device changed the photo first), by a server that keeps the photo and tells of it as the real one does.
  fcTest.prop([fc.constantFrom('mine' as const, 'not on the page' as const, 'not readable' as const), fc.boolean(), fc.array(step, { minLength: 1, maxLength: 6 })], { numRuns: 60 })(
    'any photo and name writes made together: the account menu shows the last photo chosen until its write answers, then what the server has', async (team, had, steps) => {
      let has = had
      let rev = 1
      const url = () => (has ? own : null)
      const photos = steps.flatMap(s => (s.kind === 'photo' ? [s.answer] : []))
      const names = steps.flatMap(s => (s.kind === 'name' ? [s.answer] : []))
      const photo = (r: Req): Answer => {
        const answer = photos.shift()!
        if (answer === 'lost') return lost
        rev++
        if (answer === 'changed elsewhere') { has = !has; return refusal(409, 'conflict', { current: { photoUrl: url(), rev } }) }
        has = r.method === 'PUT'
        return { body: { photoUrl: url(), rev } }
      }
      const { agent } = await loaded({
        // The name's record carries the member row's rev (the real settings read says so), whether or not the team list has the row.
        ...reads({ settings: { personal: [record('g:name', 'Sam Mercer', 1)] } }),
        'GET /api/me': () => ({ body: me({ ...(team === 'not readable' ? { role: 'member', can: can(false) } : {}), photoUrl: url() }) }),
        'GET /api/members': () => (team === 'not readable' ? refusal(403, 'forbidden') : {
          body: team === 'mine' ? { items: [member(ME_ID, { role: 'admin', photo: url(), rev }), member('m_dana')], nextCursor: null } : { items: [member('m_dana')], nextCursor: null },
        }),
        'PUT /api/photo': photo,
        'DELETE /api/photo': photo,
        // Like the real route: written at the member row's rev, or a 409 with the record as it is (so a stale rev is caught).
        [NAME]: r => {
          if (names.shift() === 'lost') return lost
          const b = JSON.parse(r.body!) as { value: string; ifRev: number }
          return b.ifRev === rev ? { body: record('g:name', b.value, ++rev) } : refusal(409, 'conflict', { current: record('g:name', 'elsewhere', rev) })
        },
      })
      await quiet(async () => {
        const settled = steps.map((s, i) => errorOf(s.kind === 'photo' ? agent.setPhoto(ME_ID, s.to) : agent.setSetting('g:name', `Sam ${i}`)))
        // Read as a renderer does, once the client has finished the change it is making: a refusal that carries the
        // record as it is now is two changes back to back (taken back, then the record put in).
        const seen: unknown[] = []
        agent.subscribe(() => queueMicrotask(() => seen.push(agent.me()?.photoUrl)))
        const results = await Promise.all(settled)
        // The server checks the rev a name is written at: a name it answered 'saved' to was written at the row's latest rev (the photo's answer, or a refusal's current).
        steps.forEach((st, i) => { if (st.kind === 'name' && st.answer === 'saved') expect(results[i], `name write ${i} saved`).toBe('resolved') })
        expect(agent.me()?.photoUrl, 'the account menu, once every write has answered').toBe(url())
        if (team === 'mine') expect(agent.read().people.members.find(m => m.id === ME_ID)?.photo, 'the team list').toBe(url())
        const last = steps.findLast(s => s.kind === 'photo')
        if (!last) return
        const moved = seen.findIndex(p => p !== last.to)
        expect(moved === -1 ? [] : seen.slice(moved).filter(p => p !== url()), 'after the last photo chosen, only what the server has').toEqual([])
      })
    })
})

describe('the rev a photo leaves on the member row', () => {
  const own = `/api/members/${ME_ID}/photo`
  const PNG = 'data:image/png;base64,iVBORw0KGgo='
  /** A person whose own row is not in the team list as read, on a server whose row is at `rev` and revs as the real one does. */
  function offPage(opts: { photoRev?: number; rev?: number } = {}) {
    let rev = opts.rev ?? 4
    const sent: { name: number[]; role: number[] } = { name: [], role: [] }
    const routes = {
      ...reads({ me: me({ photoUrl: null }), members: [member('m_dana')], settings: { personal: [record('g:name', 'Sam Mercer', 4)] } }),
      'GET /api/members': { body: { items: [member('m_dana')], nextCursor: null } },
      'PUT /api/photo': () => { rev = opts.photoRev ?? rev + 1; return { body: { photoUrl: own, rev } } },
      'DELETE /api/photo': () => { rev++; return { body: { photoUrl: null, rev } } },
      'PUT /api/settings/personal/g:name': (r: Req): Answer => {
        const b = JSON.parse(r.body!) as { value: string; ifRev: number }
        sent.name.push(b.ifRev)
        return b.ifRev === rev ? { body: record('g:name', b.value, ++rev) } : refusal(409, 'conflict', { current: record('g:name', 'elsewhere', rev) })
      },
      [`PUT /api/members/${ME_ID}/role`]: (r: Req): Answer => {
        const b = JSON.parse(r.body!) as { role: string; ifRev: number }
        sent.role.push(b.ifRev)
        return b.ifRev === rev ? { body: member(ME_ID, { role: b.role, rev: ++rev }) } : refusal(409, 'conflict', { current: member(ME_ID, { rev }) })
      },
    }
    return { routes, sent, rev: () => rev }
  }

  test('a person off the first page saves a photo, then their name: the name is written at the photo\'s rev, and saves with no notice', async () => {
    const o = offPage()
    const { agent, heard } = await loaded(o.routes)
    await agent.setPhoto(ME_ID, PNG)
    await agent.setSetting('g:name', 'Sam B')
    expect(o.sent.name).toEqual([5])
    expect(heard).toEqual([])
    expect(agent.getSnapshot().settings['g:name']).toBe('Sam B')
  })

  test('the same, queued together', async () => {
    const o = offPage()
    const { agent, heard } = await loaded(o.routes)
    await Promise.all([agent.setPhoto(ME_ID, PNG), agent.setSetting('g:name', 'Sam B')])
    expect(o.sent.name).toEqual([5])
    expect(heard).toEqual([])
  })

  test('a photo, then their own role: written at the photo\'s rev', async () => {
    const o = offPage()
    const { agent, heard } = await loaded({ ...o.routes, 'GET /api/members': { body: { items: [member('m_dana'), member(ME_ID, { role: 'admin', rev: 4 })], nextCursor: null } } })
    // The row is on the page here, but the photo answer's rev is what the role must carry (the team read is served from before the photo).
    await agent.setPhoto(ME_ID, PNG)
    await agent.setMemberRole(ME_ID, 'member')
    expect(o.sent.role).toEqual([5])
    expect(heard).toEqual([])
  })

  test('a photo removed likewise leaves its rev', async () => {
    const o = offPage()
    const { agent, heard } = await loaded(o.routes)
    await agent.setPhoto(ME_ID, null)
    await agent.setSetting('g:name', 'Sam B')
    expect(o.sent.name).toEqual([5])
    expect(heard).toEqual([])
  })

  test('a photo refused with the row as it is (a rev in current): the next name is written at that rev', async () => {
    // The row moved on elsewhere (rev 6); the name setting this client loaded says 4.
    const o = offPage({ rev: 6 })
    const { agent } = await loaded({ ...o.routes, 'PUT /api/photo': refusal(409, 'conflict', { current: { photoUrl: null, rev: 6 } }) })
    await errorOf(agent.setPhoto(ME_ID, PNG))
    expect(await errorOf(agent.setSetting('g:name', 'Sam B'))).toBe('resolved')
    expect(o.sent.name).toEqual([6])
  })

  test('a team page served before a write does not lower the row\'s rev or put its photo back', async () => {
    let page = 0
    const { agent } = await loaded({
      ...reads({ me: me({ photoUrl: null }), members: [member(ME_ID, { role: 'admin', rev: 1 })] }),
      'GET /api/members': { body: { items: [member(ME_ID, { role: 'admin', rev: 1 })], nextCursor: 'c' } },
      'GET /api/members?cursor=c': () => { page++; return { body: { items: [member('m_dana'), member(ME_ID, { role: 'admin', rev: 1, photo: null })], nextCursor: null } } },
      'PUT /api/photo': { body: { photoUrl: own, rev: 2 } },
    })
    await agent.setPhoto(ME_ID, PNG)
    expect(page, 'the first load, and the read after the photo, both from before it').toBe(2)
    const mine = agent.read().people.members.find(m => m.id === ME_ID)!
    expect(mine).toMatchObject({ rev: 2, photo: own })
    expect(agent.me()?.photoUrl).toBe(own)
    // And a re-read of the whole list that was served before the write.
    await agent.retry('members')
    expect(agent.read().people.members.find(m => m.id === ME_ID)).toMatchObject({ rev: 2, photo: own })
  })
})

describe('one member row is one lane', () => {
  test('a name saved while a photo uploads: both save, no notice, the name carries the rev the photo left', async () => {
    let rev = 1
    const sent: number[] = []
    const { agent, heard } = await loaded({
      ...reads({ members: [member(ME_ID, { role: 'admin', rev: 1 })], settings: { personal: [record('g:name', 'Sam Mercer', 1)] } }),
      'GET /api/members': () => ({ body: { items: [member(ME_ID, { role: 'admin', rev })], nextCursor: null } }),
      'PUT /api/photo': () => { rev++; return { body: { photoUrl: `/api/members/${ME_ID}/photo`, rev } } },
      'PUT /api/settings/personal/g:name': r => {
        const b = JSON.parse(r.body!) as { value: string; ifRev: number }
        sent.push(b.ifRev)
        if (b.ifRev !== rev) return refusal(409, 'conflict', { current: record('g:name', 'x', rev) })
        rev++
        return { body: record('g:name', b.value, rev) }
      },
    })
    await Promise.all([agent.setPhoto(ME_ID, 'data:image/png;base64,iVBORw0KGgo='), agent.setSetting('g:name', 'Sam B')])
    expect(sent).toEqual([2])
    expect(heard).toEqual([])
  })

  test('a name save refused with the record as it is: the next queued name save sends that rev, though the team read did not move', async () => {
    const sent: number[] = []
    const answers: Answer[] = [refusal(409, 'conflict', { current: record('g:name', 'Elsewhere', 9) }), { body: record('g:name', 'Sam C', 10) }]
    const { agent, heard } = await loaded({
      ...reads({ members: [member(ME_ID, { role: 'admin', rev: 1 })], settings: { personal: [record('g:name', 'Sam Mercer', 1)] } }),
      'PUT /api/settings/personal/g:name': r => { sent.push((JSON.parse(r.body!) as { ifRev: number }).ifRev); return answers.shift()! },
    })
    await Promise.all([errorOf(agent.setSetting('g:name', 'Sam B')), agent.setSetting('g:name', 'Sam C')])
    expect(sent).toEqual([1, 9])
    expect(heard).toHaveLength(1)
  })

  test('a role change and a photo on one member are one queue: the role sends the rev the photo left', async () => {
    let rev = 1
    const sent: number[] = []
    const { agent, heard } = await loaded({
      ...reads({ me: me(), members: [member(ME_ID, { role: 'admin', rev: 1 }), member('m_dana')] }),
      'GET /api/members': () => ({ body: { items: [member(ME_ID, { role: 'admin', rev }), member('m_dana')], nextCursor: null } }),
      'PUT /api/photo': () => { rev++; return { body: { photoUrl: `/api/members/${ME_ID}/photo`, rev } } },
      [`PUT /api/members/${ME_ID}/role`]: r => {
        const b = JSON.parse(r.body!) as { role: string; ifRev: number }
        sent.push(b.ifRev)
        if (b.ifRev !== rev) return refusal(409, 'conflict', { current: member(ME_ID, { rev }) })
        rev++
        return { body: member(ME_ID, { role: b.role, rev }) }
      },
    })
    await Promise.all([agent.setPhoto(ME_ID, 'data:image/png;base64,iVBORw0KGgo='), agent.setMemberRole(ME_ID, 'member')])
    expect(sent).toEqual([2])
    expect(heard).toEqual([])
  })
})

describe('a request that never answers', () => {
  test('is given up after the time limit: the lane is released, the change goes back, one notice, and the next write goes through', async () => {
    vi.useFakeTimers()
    try {
      const r = reads({ settings: { personal: [record('g:theme', 'Dark', 3)] } })
      const s = server(r)
      let puts = 0
      const fetchIt: typeof fetch = (i, init) => {
        if ((init?.method ?? 'GET') === 'GET') return s.fetch(i, init)
        if (puts++ > 0) return Promise.resolve(new Response(JSON.stringify(record('g:theme', 'System', 4)), { status: 200 }))
        return new Promise<Response>((_, reject) => { init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)) })
      }
      const agent = new HttpAgent({ fetch: fetchIt, timeoutMs: 30_000 })
      const heard: AgentNotice[] = []
      agent.onNotice(n => heard.push(n))
      await agent.whenLoaded()
      const first = errorOf(agent.setSetting('g:theme', 'Light'))
      const second = agent.setSetting('g:theme', 'System')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(((await first) as AgentError).code).toBe('unavailable')
      await second
      expect(agent.getSnapshot().settings['g:theme']).toBe('System')
      expect(heard).toHaveLength(1)
    } finally { vi.useRealTimers() }
  })
})

describe('the schemas chunk', () => {
  test('an open tab drops fields added to account, skill and export answers while still validating known permissions', async () => {
    const { ANSWERS } = await import('./schemas')
    const extra = { later: true }
    const account = me({ ...extra, can: { ...can(true), ...extra } })
    expect(MeSchema.safeParse(account).success).toBe(false)
    expect(ANSWERS.me.parse(account)).toEqual(me())
    expect(ANSWERS.me.safeParse(me({ can: { ...can(true), invite: 'yes' } })).success).toBe(false)
    const reference = { path: 'references/forms.md', title: 'Forms', body: '# Forms' }
    const references = [{ ...reference, ...extra }]
    const page = { body: null, tools: [], updatedAt: iso(1000) }
    expect(ANSWERS.skillPage.parse({ ...page, references, ...extra })).toEqual({ ...page, references: [reference] })
    const skill = { n: 'Forms', d: 'Read forms', icon: 'file', need: 1, by: 'Sam', used: 'Today' }
    expect(ANSWERS.skill.parse({ ...skill, references })).toEqual({ ...skill, references: [reference] })
    expect(ANSWERS.dataExportCheck.parse({ stores: 1, items: 2, ...extra })).toEqual({ stores: 1, items: 2 })
  })

  test('a chunk that fails to load: a write rejects with unavailable and one notice, sends nothing, and nothing is left unhandled', async () => {
    const s = server(reads())
    const unhandled: unknown[] = []
    const on = (e: unknown) => { unhandled.push(e) }
    const proc = (globalThis as unknown as { process: { on(e: string, f: (x: unknown) => void): void; off(e: string, f: (x: unknown) => void): void } }).process
    proc.on('unhandledRejection', on)
    const err = console.error
    console.error = () => undefined
    try {
      const agent = new HttpAgent({ fetch: s.fetch, loadContract: () => Promise.reject(new TypeError('Failed to fetch dynamically imported module')) })
      const heard: AgentNotice[] = []
      agent.onNotice(n => heard.push(n))
      const e = await errorOf(agent.setSetting('g:theme', 'Dark')) as AgentError
      expect(e).toBeInstanceOf(AgentError)
      expect(e.code).toBe('unavailable')
      expect(heard).toEqual([{ type: 'error', code: 'unavailable', text: e.message }])
      expect(((await errorOf(agent.setPhoto(ME_ID, null))) as AgentError).code).toBe('unavailable')
      expect(s.calls.filter(c => c.method !== 'GET')).toEqual([])
      await new Promise(r => setTimeout(r, 0))
      expect(unhandled).toEqual([])
    } finally { console.error = err; proc.off('unhandledRejection', on) }
  })
})

describe('leaving the team is the signed-out state, whichever request meets it', () => {
  test.each([['removed'], ['not_invited']])('a 403 %s on a write puts meta in the signed-out state', async reason => {
    const { agent } = await loaded({ ...reads(), 'PUT /api/settings/personal/g:theme': refusal(403, 'forbidden', { reason }) })
    await errorOf(agent.setSetting('g:theme', 'Light'))
    expect(agent.read().resources.meta).toEqual({ status: 'error', error: 'forbidden', reason })
  })
  test('a 403 removed on a later read does too, and a plain 403 does not', async () => {
    let gone = false
    const r = reads()
    const { agent } = await loaded({ ...r, 'GET /api/members': () => (gone ? refusal(403, 'forbidden', { reason: 'removed' }) : r['GET /api/members']) })
    expect(agent.read().resources.meta.status).toBe('ready')
    gone = true
    await agent.retry('members')
    expect(agent.read().resources.meta).toEqual({ status: 'error', error: 'forbidden', reason: 'removed' })
    // The held list itself stays ready (as after a failed refresh): `meta` carries the signed-out state that is shown.
    expect(agent.read().resources.members).toEqual({ status: 'ready' })
  })
})

describe('a photo that is not valid base64', () => {
  const PHOTO = 'data:image/png;base64,'
  test('base64 of a length that is one over a multiple of four is invalid: a rejection and a notice, never a throw', async () => {
    const { agent, heard } = await loaded(reads())
    let p: Promise<void> | undefined
    expect(() => { p = agent.setPhoto(ME_ID, `${PHOTO}AAAAA`) }).not.toThrow()
    const e = await errorOf(p!) as AgentError
    expect(e.code).toBe('invalid')
    expect(heard).toHaveLength(1)
  })
  fcTest.prop([fc.string({ maxLength: 40 }), fc.constantFrom('', PHOTO, 'data:image/jpeg;base64,', 'data:image/webp;base64,')], { numRuns: 50 })(
    'setPhoto never throws on any text: it resolves or rejects with an AgentError', async (tail, head) => {
      const s = server({ ...reads(), 'PUT /api/photo': { body: { photoUrl: `/api/members/${ME_ID}/photo`, rev: 2 } } })
      const agent = new HttpAgent({ fetch: s.fetch })
      await agent.whenLoaded()
      let p: Promise<void> | undefined
      expect(() => { p = agent.setPhoto(ME_ID, head + tail) }).not.toThrow()
      const e = await errorOf(p!)
      expect(e === 'resolved' || e instanceof AgentError).toBe(true)
    })
})

describe('a team of more than one page', () => {
  const pages = (rev = () => 1): Record<string, Answer | (() => Answer)> => ({
    ...reads(),
    'GET /api/members': { body: { items: [member(ME_ID, { role: 'admin' })], nextCursor: 'c' } },
    'GET /api/members?cursor=c': { body: { items: [member('m_dana')], nextCursor: 'd' } },
    'GET /api/members?cursor=d': () => ({ body: { items: [member('m_far', { rev: rev(), title: `Title ${rev()}` })], nextCursor: null } }),
  })

  test('the first load reads everyone, so nobody is missing from the page, the counts or the names', async () => {
    const { agent } = await loaded(pages())
    expect(agent.read().people.members.map(m => m.id)).toEqual([ME_ID, 'm_dana', 'm_far'])
    expect(agent.read().more.members).toBe(false)
  })

  test('a refresh reads everyone again, a person on the last page too', async () => {
    let rev = 1
    const { agent } = await loaded(pages(() => rev))
    rev = 2
    await agent.refresh('members')
    expect(agent.read().people.members.find(m => m.id === 'm_far')).toMatchObject({ rev: 2, title: 'Title 2' })
  })

  test('a page that fails fails the list, never a team with people missing; Retry reads it whole', async () => {
    let down = true
    const { agent } = await loaded({ ...pages(), 'GET /api/members?cursor=c': () => (down ? refusal(503, 'unavailable') : { body: { items: [member('m_dana')], nextCursor: null } }) })
    expect(agent.read().resources.members.status).toBe('error')
    expect(agent.read().people.members).toEqual([])
    down = false
    await agent.retry('members')
    expect(agent.read().people.members.map(m => m.id)).toEqual([ME_ID, 'm_dana'])
  })
})

describe('the last active Admin', () => {
  test.each([
    ['stepping down', `PUT /api/members/${ME_ID}/role`, (a: AgentClient) => a.setMemberRole(ME_ID, 'member')],
    ['being removed', `DELETE /api/members/${ME_ID}?ifRev=1`, (a: AgentClient) => a.removeMember(ME_ID)],
  ])('%s is refused with the rule, not as someone else\'s change, and nothing on screen stays changed', async (_what, route, write) => {
    const { agent, heard } = await loaded({ ...reads(), [route]: refusal(409, 'conflict', { reason: 'last_admin' }) })
    const e = await errorOf(write(agent)) as AgentError
    expect(e).toMatchObject({ code: 'conflict', reason: 'last_admin' })
    expect(heard).toEqual([{ type: 'error', code: 'conflict', text: 'There has to be at least one active Admin. Another Admin has to sign in first.' }])
    expect(agent.read().people.members.find(m => m.id === ME_ID)).toMatchObject({ role: 'admin', status: 'active' })
  })
})

describe('paging', () => {
  test('loadMore appends the next page and ignores a second call while one is in flight', async () => {
    let release: (() => void) | undefined
    const gate = new Promise<void>(r => { release = r })
    const r = reads()
    const s = server({
      ...r,
      'GET /api/audit': { body: { items: [line(4), line(3)], nextCursor: 'abc' } },
      'GET /api/audit?cursor=abc': { body: { items: [line(2), line(1)], nextCursor: null } },
    })
    const slow: typeof fetch = async (i, init) => { if (String(i).includes('cursor=abc')) await gate; return s.fetch(i, init) }
    const agent = new HttpAgent({ fetch: slow })
    await agent.whenLoaded()
    expect(agent.read().more).toEqual({ audit: true, members: false, chats: false, activity: false })
    const first = agent.loadMore('audit')
    const second = agent.loadMore('audit')
    release!()
    await Promise.all([first, second])
    expect(s.calls.filter(c => c.path.includes('cursor=abc'))).toHaveLength(1)
    expect(agent.read().auditLog.map(l => l.id)).toEqual([4, 3, 2, 1])
    expect(agent.read().more.audit).toBe(false)
    await agent.loadMore('audit')
    await agent.loadMore('members')
    expect(s.calls.filter(c => c.path.includes('cursor'))).toHaveLength(1)
  })
})

describe('Activity past the first page', () => {
  const entry = (n: number) => ({ at: { ms: 1_000_000 + n, iso: new Date(1_000_000 + n).toISOString() }, kind: 'read' as const, text: `Line ${n}`, who: 'Dana', why: '', result: '', by: { text: '', times: {} } })
  const texts = (a: HttpAgent) => [...a.read().activity.today, ...a.read().activity.earlier].map(l => l.text)

  test('loadMore appends the next page, and a refresh keeps the pages already read', async () => {
    let newest = { items: [entry(4), entry(3)], nextCursor: 'abc' as string | null }
    const s = server({ ...reads(), 'GET /api/activity?limit=100': { body: newest }, 'GET /api/activity?limit=100&cursor=abc': { body: { items: [entry(2), entry(1)], nextCursor: null } } })
    const agent = new HttpAgent({ fetch: s.fetch })
    await agent.whenLoaded()
    await agent.retry('activity')
    expect(agent.read().more.activity).toBe(true)
    await agent.loadMore('activity')
    expect(texts(agent)).toEqual(['Line 4', 'Line 3', 'Line 2', 'Line 1'])
    expect(agent.read().more.activity).toBe(false)
    await agent.retry('activity')
    expect(texts(agent)).toEqual(['Line 4', 'Line 3', 'Line 2', 'Line 1'])
  })
})

describe('the parts that stay the stub until their phase', () => {
  const STUBS: [string, (c: AgentClient) => Promise<unknown>][] = [
    ['approve', c => c.approve('p')], ['editDraft', c => c.editDraft('p', 'x')],
    // A routine's switch and Run now, the Library's writes and tools pause are built.
  ]
  test.each(STUBS)('%s rejects with AgentError("unavailable") and sends one error notice', async (_n, call) => {
    const { agent, heard } = await loaded(reads())
    const e = await errorOf(call(agent))
    expect(e).toBeInstanceOf(AgentError)
    expect((e as AgentError).code).toBe('unavailable')
    expect(heard).toEqual([{ type: 'error', code: 'unavailable', text: (e as AgentError).message }])
  })

  test('a listener that unsubscribed hears nothing, and the lists are empty and stable', async () => {
    const { agent, heard } = await loaded(reads())
    expect(agent.link()).toBe('live')
    expect(heard).toEqual([])
    const quiet: AgentNotice[] = []
    agent.onNotice(n => quiet.push(n))()
    await errorOf(agent.setSetting('g:theme', 'Dark'))
    expect(quiet).toEqual([])
    expect(agent.listFiles()).toBe(agent.listFiles())
    expect(agent.listNotifications()).toBe(agent.listNotifications())
  })
})

describe('the first read failing: the screen the shell shows (start-screen.ts)', () => {
  /** A failure of `GET /api/me` that is not about who the person is: a refusal by status, or no answer at all. */
  const failure = fc.oneof(
    fc.constant({ kind: 'status' as const, status: 500 }),
    fc.constant({ kind: 'network' as const, status: 0 }),
  )

  fcTest.prop([failure], { numRuns: 20 })('a 5xx or a lost connection is the load error with its kind, and Retry brings the app', async f => {
    let failing = true
    const s = server(reads())
    const fetch: typeof globalThis.fetch = (input, init) => {
      if (failing && String(input).endsWith('/api/me')) return f.kind === 'network' ? Promise.reject(new TypeError('failed to fetch')) : Promise.resolve(new Response('{}', { status: f.status }))
      return s.fetch(input, init)
    }
    const agent = new HttpAgent({ fetch, now: () => 5000 })
    await agent.whenLoaded()
    expect(startScreen(agent.read())).toBe('load-error')
    expect(agent.read().resources.meta).toMatchObject({ status: 'error', error: expect.any(String) })
    expect(agent.read().resources.meta.error).not.toBe('unauthorized')
    failing = false
    await agent.retry('meta')
    expect(startScreen(agent.read())).toBe('app')
    expect(agent.read().status).toBe('ready')
    expect(agent.read().resources.members.status).toBe('ready')
  })

  test('two retries while meta reads again make one read, and the app stays up', async () => {
    let failing = true
    let release!: () => void
    const held = new Promise<void>(r => { release = r })
    const s = server(reads())
    let meCalls = 0
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (String(input).endsWith('/api/me')) {
        meCalls++
        if (failing) return new Response('{}', { status: 503 })
        await held
      }
      return s.fetch(input, init)
    }
    const agent = new HttpAgent({ fetch, now: () => 5000 })
    await agent.whenLoaded()
    expect(startScreen(agent.read())).toBe('load-error')
    failing = false
    const first = agent.retry('meta')
    const second = agent.retry('meta')
    expect(second).toBe(first)
    release()
    await Promise.all([first, second])
    expect(meCalls).toBe(2)
    expect(startScreen(agent.read())).toBe('app')
  })

  test('a 401 on me() is the signed-out screen, not "Not connected yet"', async () => {
    const { agent } = await loaded({ 'GET /api/me': refusal(401, 'unauthorized') })
    expect(startScreen(agent.read())).toBe('signed-out')
  })

  test('a 403 not invited or removed stays "You\'re not on this team"', async () => {
    for (const reason of ['not_invited', 'removed']) {
      const { agent } = await loaded({ 'GET /api/me': refusal(403, 'forbidden', { reason }) })
      expect(startScreen(agent.read())).toBe('not-on-team')
    }
  })

  test('a 401 mid-session swaps the app for the signed-out screen', async () => {
    const { agent } = await loaded({ ...reads(), 'PUT /api/settings/personal/g:theme': refusal(401, 'unauthorized') })
    expect(startScreen(agent.read())).toBe('app')
    await errorOf(agent.setSetting('g:theme', 'Light'))
    expect(startScreen(agent.read())).toBe('signed-out')
  })

  test('before the first answer it is "Not connected yet"', () => {
    expect(startScreen(new HttpAgent({ fetch: server({}).fetch }).read())).toBe('not-connected')
  })
})

describe('memory (P3 W6: routes 43 to 45)', () => {
  const iso2 = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
  const own = { key: 'mem_BBBBBBBBBBBBBBBBBBBBBB', text: 'Sort order tables by date', source: 'Sam told your Inhouse agent in a task', at: iso2(2), rev: 1, scope: 'person' }
  const team = { key: 'mem_AAAAAAAAAAAAAAAAAAAAAA', text: 'We restock on Fridays', source: 'Sam told your Inhouse agent in a task', at: iso2(1), rev: 3, scope: 'brand' }
  const page = { team: [{ group: 'Shared with the team', lines: [team] }], personal: [own] }

  test('reads both lists on start', async () => {
    const { agent } = await loaded({ ...reads(), 'GET /api/memory': { body: page } })
    expect(agent.read().memory).toEqual(page)
    expect(agent.read().resources.memory).toEqual({ status: 'ready' })
  })

  test('forget sends the line\'s rev to its route, marks it at once, and keeps the answer\'s rev; undo goes the same way', async () => {
    const { agent, calls } = await loaded({
      ...reads(), 'GET /api/memory': { body: page },
      'PUT /api/memory/personal/mem_BBBBBBBBBBBBBBBBBBBBBB/forgotten': r => ({ body: { ...own, rev: JSON.parse(r.body!).ifRev + 1, ...(JSON.parse(r.body!).forgotten ? { forgotten: true } : {}) } }),
    })
    const p = agent.forgetMemory(own.key, true)
    expect(agent.getSnapshot().forgot[own.key]).toBe(true)
    await p
    await agent.forgetMemory(own.key, false)
    expect(agent.getSnapshot().forgot[own.key]).toBeUndefined()
    expect(calls.filter(c => c.method === 'PUT').map(c => [c.path, JSON.parse(c.body!)])).toEqual([
      ['/api/memory/personal/mem_BBBBBBBBBBBBBBBBBBBBBB/forgotten', { forgotten: true, ifRev: 1 }],
      ['/api/memory/personal/mem_BBBBBBBBBBBBBBBBBBBBBB/forgotten', { forgotten: false, ifRev: 2 }],
    ])
    expect(agent.read().memory.personal[0].rev).toBe(3)
  })

  test('a team line goes to route 45; a conflict takes the line as it is now; an unknown key is refused locally', async () => {
    const current = { ...team, rev: 5, forgotten: true }
    const { agent, calls, heard } = await loaded({
      ...reads(), 'GET /api/memory': { body: page },
      'PUT /api/memory/brand/mem_AAAAAAAAAAAAAAAAAAAAAA/forgotten': { status: 409, body: { error: { code: 'conflict', current } } },
    })
    const e = await errorOf(agent.forgetMemory(team.key, true))
    expect(e).toMatchObject({ code: 'conflict' })
    expect(calls.filter(c => c.method === 'PUT').map(c => JSON.parse(c.body!))).toEqual([{ forgotten: true, ifRev: 3 }])
    expect(agent.read().memory.team[0].lines[0].rev).toBe(5)
    expect(agent.getSnapshot().forgot[team.key]).toBe(true)
    expect(heard.filter(n => n.type === 'error')).toHaveLength(1)
    expect(await errorOf(agent.forgetMemory('mem_CCCCCCCCCCCCCCCCCCCCCC', true))).toMatchObject({ code: 'not_found' })
  })
})

describe('team memory approval (P6a W2: routes 77 and 78)', () => {
  // Ways it could break, written down first: a decision sent at a rev the list never showed, or for a line it never
  // listed; a lost answer's retry (409 whose current already shows the decision) shown to the Admin as a conflict; a real
  // conflict (a newer rev, or a change at rev + 1 that left the line waiting) taken as done; an approved line that doesn't
  // reach the team's memory; a refusal nobody hears.
  const iso2 = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
  const waiting = { key: 'mem_WWWWWWWWWWWWWWWWWWWWWW', text: 'Kestrel wants PDFs', source: 'Sam told your Inhouse agent in a task', at: iso2(1), rev: 3, scope: 'brand', waiting: true }
  const { waiting: _w, ...approvedLine } = waiting
  const list = { facts: [{ ...waiting, kind: 'memory' }] }
  const PUT = 'PUT /api/memory/brand/mem_WWWWWWWWWWWWWWWWWWWWWW/approved'
  const before = { team: [], personal: [] }
  const after = { team: [{ group: 'Shared with the team', lines: [{ ...approvedLine, rev: 4 }] }], personal: [] }

  test('reads the list, then approves at its rev; the approved line is read into the team memory', async () => {
    let memoryReads = 0
    const { agent, calls } = await loaded({
      ...reads(), 'GET /api/memory': () => ({ body: memoryReads++ === 0 ? before : after }), 'GET /api/memory/waiting': { body: list },
      [PUT]: { body: { ...approvedLine, rev: 4 } },
    })
    expect(await agent.waitingMemory()).toEqual(list.facts)
    await agent.reviewMemory(waiting.key, 3, true)
    expect(calls.filter(c => c.method === 'PUT').map(c => [c.path, JSON.parse(c.body!)])).toEqual([['/api/memory/brand/mem_WWWWWWWWWWWWWWWWWWWWWW/approved', { approved: true, ifRev: 3 }]])
    expect(agent.read().memory).toEqual(after)
  })

  test("a proposal's card reads how it stands, then decides it at its own revision without the waiting list", async () => {
    const now = { ...waiting, kind: 'memory', proposed: 'Kestrel wants CSVs' }
    const { agent, calls } = await loaded({
      ...reads(), 'GET /api/memory': { body: before }, 'GET /api/memory/brand/mem_WWWWWWWWWWWWWWWWWWWWWW/proposals/3': { body: { state: 'waiting', now } },
      [PUT]: { body: { ...approvedLine, text: 'Kestrel wants CSVs', rev: 4 } },
    })
    expect(await agent.memoryProposal(waiting.key, 3)).toEqual({ state: 'waiting', now })
    await agent.reviewMemory(waiting.key, 3, true)
    expect(calls.filter(c => c.method === 'PUT').map(c => JSON.parse(c.body!))).toEqual([{ approved: true, ifRev: 3, proposal: 'change' }])
    expect(calls.some(c => c.path === '/api/memory/waiting')).toBe(false)
  })

  test('a reject sends approved false and reads nothing else', async () => {
    const { agent, calls } = await loaded({ ...reads(), 'GET /api/memory': { body: before }, 'GET /api/memory/waiting': { body: list }, [PUT]: { body: { ...approvedLine, rev: 4, forgotten: true } } })
    await agent.waitingMemory()
    const reads0 = calls.filter(c => c.path === '/api/memory').length
    await agent.reviewMemory(waiting.key, 3, false)
    expect(calls.filter(c => c.method === 'PUT').map(c => JSON.parse(c.body!))).toEqual([{ approved: false, ifRev: 3 }])
    expect(calls.filter(c => c.path === '/api/memory').length).toBe(reads0)
  })

  test("a lost answer's retry: a 409 whose current already shows the approve (rev + 1, active) is done, nobody is told, and memory is read again", async () => {
    let memoryReads = 0
    const { agent, heard } = await loaded({
      ...reads(), 'GET /api/memory': () => ({ body: memoryReads++ === 0 ? before : after }), 'GET /api/memory/waiting': { body: list },
      [PUT]: { status: 409, body: { error: { code: 'conflict', current: { ...approvedLine, rev: 4 } } } },
    })
    await agent.waitingMemory()
    await agent.reviewMemory(waiting.key, 3, true)
    expect(heard.filter(n => n.type === 'error')).toEqual([])
    expect(memoryReads).toBe(2)
    expect(agent.read().memory).toEqual(after)
  })

  test("a lost reject's retry: a 409 whose current is rev + 1 and forgotten is done", async () => {
    const { agent, heard } = await loaded({
      ...reads(), 'GET /api/memory': { body: before }, 'GET /api/memory/waiting': { body: list },
      [PUT]: { status: 409, body: { error: { code: 'conflict', current: { ...approvedLine, rev: 4, forgotten: true } } } },
    })
    await agent.waitingMemory()
    await agent.reviewMemory(waiting.key, 3, false)
    expect(heard.filter(n => n.type === 'error')).toEqual([])
  })

  test('a change at rev + 1 that left the line waiting is a conflict for an approve, not done; so is a newer rev', async () => {
    for (const current of [{ ...waiting, rev: 4 }, { ...approvedLine, rev: 5 }, { ...approvedLine, rev: 4, forgotten: true }]) {
      const { agent, heard } = await loaded({
        ...reads(), 'GET /api/memory': { body: before }, 'GET /api/memory/waiting': { body: list },
        [PUT]: { status: 409, body: { error: { code: 'conflict', current } } },
      })
      await agent.waitingMemory()
      const e = await errorOf(agent.reviewMemory(waiting.key, 3, true))
      expect(e, JSON.stringify(current)).toMatchObject({ code: 'conflict', current })
      expect(heard.filter(n => n.type === 'error'), JSON.stringify(current)).toHaveLength(1)
    }
  })

  test('a decision goes at the rev it was drawn with, and names what it was shown', async () => {
    const [change, retire] = [{ ...waiting, proposed: 'Kestrel wants paper' }, { ...waiting, retiring: true }]
    for (const [shown, body] of [[change, { approved: false, ifRev: 3, proposal: 'change' }], [retire, { approved: false, ifRev: 3, proposal: 'retire' }]] as const) {
      const newer = { ...shown, rev: 4 }
      let listReads = 0
      const { agent, calls } = await loaded({
        ...reads(), 'GET /api/memory': { body: before }, 'GET /api/memory/waiting': () => ({ body: { facts: [{ ...(listReads++ === 0 ? shown : newer), kind: 'memory' }] } }),
        [PUT]: { status: 409, body: { error: { code: 'conflict', current: newer } } },
      })
      await agent.waitingMemory()
      await agent.waitingMemory()
      expect(await errorOf(agent.reviewMemory(waiting.key, 3, false))).toMatchObject({ code: 'conflict', current: newer })
      expect(calls.filter(c => c.method === 'PUT').map(c => JSON.parse(c.body!))).toEqual([body])
    }
  })

  test('a line the list never showed is refused locally, nothing sent; a member is refused the list', async () => {
    const { agent, calls } = await loaded({ ...reads(), 'GET /api/memory': { body: before }, 'GET /api/memory/waiting': { body: list } })
    expect(await errorOf(agent.reviewMemory(waiting.key, 3, true))).toMatchObject({ code: 'not_found' })
    expect(calls.filter(c => c.method === 'PUT')).toEqual([])
    const m = await loaded({ ...reads({ me: me({ role: 'member', can: can(false) }) }), 'GET /api/memory': { body: before }, 'GET /api/memory/waiting': refusal(403, 'forbidden') })
    expect(await errorOf(m.agent.waitingMemory())).toMatchObject({ code: 'forbidden' })
  })
})

describe('files (route 41)', () => {
  const FILE = 'f_0123456789abcdefABCDEF'
  test('a 401 is the signed-out state and still rejects with its code', async () => {
    const { agent } = await loaded({ ...reads(), [`GET /api/files/${FILE}`]: refusal(401, 'unauthorized') })
    expect(await errorOf(agent.downloadFile(FILE))).toMatchObject({ code: 'unauthorized' })
    expect(agent.read().resources.meta).toMatchObject({ status: 'error', error: 'unauthorized' })
  })

  test('a 403 for a removed member is the signed-out state too', async () => {
    const { agent } = await loaded({ ...reads(), [`GET /api/files/${FILE}`]: refusal(403, 'forbidden', { reason: 'removed' }) })
    expect(await errorOf(agent.downloadFile(FILE))).toMatchObject({ code: 'forbidden' })
    expect(agent.read().resources.meta).toMatchObject({ status: 'error', error: 'forbidden' })
  })

  test('a 404 is only that file: the app stays signed in', async () => {
    const { agent } = await loaded({ ...reads(), [`GET /api/files/${FILE}`]: refusal(404, 'not_found') })
    expect(await errorOf(agent.downloadFile(FILE))).toMatchObject({ code: 'not_found' })
    expect(agent.read().resources.meta).toMatchObject({ status: 'ready' })
  })
})

describe('tools (routes C to E and the connect start)', () => {
  const SLACK = 'slack:workspace'
  test('the list is read with the rest, and a paused tool shows in the snapshot', async () => {
    const paused = { ...TOOLS, details: { slack: { ...TOOLS.details.slack, paused: true } } }
    const { agent } = await loaded({ ...reads(), 'GET /api/tools': { body: paused } })
    expect(agent.read().tools.connected).toEqual(['slack'])
    expect(agent.getSnapshot().toolPaused).toEqual({ slack: true })
    expect(agent.read().resources.tools.status).toBe('ready')
  })

  test('a pause shows at once, is sent to the account id (never the key), and the answer settles it', async () => {
    const { agent, calls } = await loaded({ ...reads(), [`PUT /api/tools/${SLACK}/paused`]: { body: { paused: true } } })
    const done = agent.setToolPaused('slack', true)
    expect(agent.getSnapshot().toolPaused).toEqual({ slack: true })
    await done
    expect(calls.filter(c => c.method === 'PUT').map(c => [c.path, JSON.parse(c.body!)])).toEqual([[`/api/tools/${SLACK}/paused`, { paused: true }]])
    expect(agent.read().tools.details.slack.paused).toBe(true)
  })

  test('a refused pause is taken back, rejects with the code and tells once', async () => {
    const { agent, heard } = await loaded({ ...reads(), [`PUT /api/tools/${SLACK}/paused`]: refusal(403, 'forbidden') })
    expect(await errorOf(agent.setToolPaused('slack', true))).toMatchObject({ code: 'forbidden' })
    expect(agent.getSnapshot().toolPaused).toEqual({})
    expect(heard.filter(n => n.type === 'error')).toHaveLength(1)
  })

  // A rolled-back write hands back the very snapshot it found (useSyncExternalStore and the contract's rollback cases read
  // identity): the paused flags derived from the tools must not be rebuilt when they come back unchanged.
  test('a refused or failed pause hands back the identical snapshot; one that works gives a new state with the pause', async () => {
    for (const answer of [refusal(403, 'forbidden'), refusal(503, 'unavailable'), (): Answer => { throw new TypeError('network down') }]) {
      const { agent } = await loaded({ ...reads(), [`PUT /api/tools/${SLACK}/paused`]: answer })
      const before = agent.getSnapshot()
      const data = agent.read()
      expect(await errorOf(agent.setToolPaused('slack', true))).toBeInstanceOf(AgentError)
      expect(agent.getSnapshot()).toBe(before)
      expect(agent.read()).toBe(data)
    }
    const { agent } = await loaded({ ...reads(), [`PUT /api/tools/${SLACK}/paused`]: { body: { paused: true } } })
    const before = agent.getSnapshot()
    await agent.setToolPaused('slack', true)
    expect(agent.getSnapshot()).not.toBe(before)
    expect(agent.getSnapshot().toolPaused).toEqual({ slack: true })
  })

  test('a tools read that changes the tools but no pause keeps the snapshot; read() moves', async () => {
    let n = 0
    const { agent } = await loaded({ ...reads(), 'GET /api/tools': () => { n += 1; return { body: n === 1 ? TOOLS : { ...TOOLS, connected: [], beingConnected: ['slack'] } } } })
    const before = agent.getSnapshot()
    const data = agent.read()
    await agent.retry('tools')
    expect(n).toBe(2)
    expect(agent.read()).not.toBe(data)
    expect(agent.read().tools.beingConnected).toEqual(['slack'])
    expect(agent.getSnapshot()).toBe(before)
  })

  test('the undo path (a write committed in between): a stale pause flag is replaced by what the tools say', async () => {
    let n = 0
    const { agent } = await loaded({
      ...reads(),
      [`PUT /api/tools/${SLACK}/paused`]: () => { n += 1; return n === 1 ? refusal(403, 'forbidden') : { body: { paused: true } } },
    })
    const flags = () => Object.fromEntries(Object.entries(agent.read().tools.details).filter(([, d]) => d.paused === true).map(([k]) => [k, true]))
    // Two pauses of the same tool: the second's change is on screen when the first is refused, so its rollback takes the
    // undo path (the tools go back to unpaused) and the derived flag must follow, not keep the stale { slack: true }.
    const first = agent.setToolPaused('slack', true)
    const second = agent.setToolPaused('slack', true)
    expect(agent.getSnapshot().toolPaused).toEqual({ slack: true })
    expect(await errorOf(first)).toMatchObject({ code: 'forbidden' })
    expect(agent.read().tools.details.slack.paused).toBe(false)
    expect(agent.getSnapshot().toolPaused).toEqual({})
    expect(agent.getSnapshot().toolPaused).toEqual(flags())
    await second
    expect(agent.getSnapshot().toolPaused).toEqual({ slack: true })
    expect(agent.getSnapshot().toolPaused).toEqual(flags())
    expect(n).toBe(2)
  })

  test('a key the read does not list is refused before anything is sent', async () => {
    const { agent, calls } = await loaded(reads())
    const before = calls.length
    expect(await errorOf(agent.setToolPaused('zendesk', true))).toMatchObject({ code: 'not_found' })
    expect(await errorOf(agent.disconnectTool('zendesk'))).toMatchObject({ code: 'not_found' })
    expect(await errorOf(agent.connectTool('zendesk'))).toMatchObject({ code: 'not_found' })
    expect(calls).toHaveLength(before)
  })

  test('disconnect sends the account id, reads the tools again and answers revoked as the server said', async () => {
    let reads_ = 0
    const { agent, calls } = await loaded({
      ...reads(),
      'GET /api/tools': () => { reads_ += 1; return { body: reads_ === 1 ? TOOLS : { ...TOOLS, connected: [], details: { slack: { ...TOOLS.details.slack, paused: undefined, canDisconnect: false, revokeFailed: true } } } } },
      [`POST /api/tools/${SLACK}/disconnect`]: { body: { revoked: false } },
    })
    expect(await agent.disconnectTool('slack')).toEqual({ revoked: false })
    expect(calls.filter(c => c.method === 'POST').map(c => c.path)).toEqual([`/api/tools/${SLACK}/disconnect`])
    expect(agent.read().tools.connected).toEqual([])
    // The open tool page stays: its details are kept, with the failed revoke, so nothing bounces to the list.
    expect(agent.read().tools.details.slack).toMatchObject({ canDisconnect: false, revokeFailed: true })
    expect(agent.getSnapshot().toolPaused).toEqual({})
  })

  test('remove deletes the connection, reads the tools again, and a failed read after it keeps the page', async () => {
    let reads_ = 0
    const { agent, calls, heard } = await loaded({
      ...reads(),
      'GET /api/tools': () => { reads_ += 1; return reads_ === 1 ? { body: WITH_DESK } : refusal(503, 'unavailable') },
      [`DELETE /api/tools/connections/${DESK}`]: { body: { revoked: true } },
    })
    expect(await agent.connections.remove(DESK)).toEqual({ revoked: true })
    expect(calls.filter(c => c.method === 'DELETE').map(c => c.path)).toEqual([`/api/tools/connections/${DESK}`])
    expect(reads_).toBe(2)
    // The list read again failed: what was read stays, and the page doesn't turn into "We couldn't load your tools".
    expect(agent.read().resources.tools.status).toBe('ready')
    expect(heard.filter(n => n.type === 'error')).toEqual([])
  })

  test('a remove that fails tells once in plain words; one already gone reads the tools again so its row leaves', async () => {
    const failed = await loaded({ ...reads(), 'GET /api/tools': { body: WITH_DESK }, [`DELETE /api/tools/connections/${DESK}`]: { status: 500, text: 'Error: D1_ERROR at line 4' } })
    expect(await errorOf(failed.agent.connections.remove(DESK))).toMatchObject({ code: 'unknown' })
    expect(failed.heard.filter(n => n.type === 'error').map(n => n.text)).toEqual([MESSAGE.unknown])
    expect(failed.agent.read().tools.details[DESK]).toBeDefined()

    let reads_ = 0
    const gone = await loaded({
      ...reads(),
      'GET /api/tools': () => { reads_ += 1; return { body: reads_ === 1 ? WITH_DESK : TOOLS } },
      [`DELETE /api/tools/connections/${DESK}`]: refusal(404, 'not_found'),
    })
    expect(await errorOf(gone.agent.connections.remove(DESK))).toMatchObject({ code: 'not_found' })
    expect(gone.heard.filter(n => n.type === 'error')).toHaveLength(1)
    expect(gone.agent.read().tools.details[DESK]).toBeUndefined()
  })

  test('a refused disconnect rejects with the code and tells once', async () => {
    const { agent, heard } = await loaded({ ...reads(), [`POST /api/tools/${SLACK}/disconnect`]: refusal(409, 'conflict', { reason: 'not_connected' }) })
    expect(await errorOf(agent.disconnectTool('slack'))).toMatchObject({ code: 'conflict' })
    expect(heard.filter(n => n.type === 'error')).toHaveLength(1)
  })

  // The Tools pages leave a refused pause, disconnect or remove to this notice, so every code must tell one, in words.
  test('a pause refused with any code, or lost on the way, tells once in that code\'s words', async () => {
    const STATUS: Record<string, number> = { invalid: 400, unauthorized: 401, cap_reached: 402, forbidden: 403, not_found: 404, conflict: 409, rate_limited: 429, unknown: 500, bad_answer: 502, unavailable: 503 }
    const network = (): Answer => { throw new TypeError('network down') }
    const cases = [...Object.entries(STATUS).map(([code, status]) => [code, refusal(status, code)] as const), ['offline', network] as const]
    expect(cases.map(([code]) => code).sort()).toEqual(Object.keys(MESSAGE).sort())
    for (const [code, answer] of cases) {
      const { agent, heard } = await loaded({ ...reads(), [`PUT /api/tools/${SLACK}/paused`]: answer })
      expect(await errorOf(agent.setToolPaused('slack', true)), code).toMatchObject({ code })
      expect(heard.filter(n => n.type === 'error').map(n => n.text), code).toEqual([MESSAGE[code as keyof typeof MESSAGE]])
    }
  })
})
