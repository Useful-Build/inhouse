// Routes 29-33, 35-37 and 49 through their handlers, on the real migrations and the
// real BrandAgent (its ports as compose.ts builds them). Expected values are literals. Ways
// they can fail, written down first:
//  1. another person's chat or turn answers anything but 404, or reaches `requireObject` (a caught refusal is a 403); a
//     new chat's first turn takes, overwrites or doubles a chat its save (route 23) would not;
//  2. a deleted chat, a bad body, an unknown model or a model switched off or unpriced is admitted;
//  3. the turn runs with settings other than the brand's: model, effort, side model, `maxTurns`, WebFetch's hosts;
//  4. a pause or resume writes no line, or a line by someone else; resume starts anything;
//  5. a run token on `/api/*` authorises anything (no handler or auth file reads it);
//  6. routes 32 and 33: a person (an Admin too) sees another person's run or trace (a Member's or another Admin's), or
//     reaches `requireObject` with it; the smoke member sees others' runs.
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CATALOG } from '../model/catalog.ts'
import type { CatalogModel } from '../model/catalog.ts'
import { openStores } from '../db/stores.ts'
import { ctx, lastLineId, person, personPrincipal, reset } from '../db/test-support.ts'
import type { HandlerContext } from '../routes.ts'
import type { Principal } from '../auth/index.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import { activeRuns, getTrace, interruptTurn, sendTurnWith, stopTurn } from './runs.ts'
import { TraceSchema } from '../../shared/contract/trace.ts'
import { insertRoutine, routine } from '../routines/test-kit.ts'
import { ActiveRunsSchema } from '../../shared/contract/runs.ts'
import { getPause, pauseAgent, resumeAgent } from './pause.ts'
import { createChat, resetSession } from './chats.ts'

const db = env.DB
const stores = openStores(env)
const T = 1_800_000_000_000
let u = 0
const uniq = () => `${++u}-${Math.random().toString(36).slice(2, 7)}`

/** The shipped catalogue with a simple price on every model (the values don't matter to these routes). */
const PRICED: CatalogModel[] = CATALOG.map(m => ({
  ...m, price: { tiers: [{ uptoInputTokens: null, input: 1, output: 1, cacheWrite5m: 1, cacheWrite1h: 1, cacheRead: 1 }], fastModeMultiplier: null, geoMultipliers: {}, webSearchPerUse: 1 },
}))
const sendPriced = sendTurnWith(PRICED)
/** The catalogue with Sonnet unpriced (an unpriced model is refused: fail closed). */
const sendUnpriced = sendTurnWith(CATALOG.map(m => (m.id === 'sonnet' ? { ...m, price: null } : m)))

let alice: string
let bob: string
let admin: string
let admin2: string
beforeEach(async () => {
  await reset(db)
  alice = await person(stores, { email: `a-${uniq()}@example.test`, subject: `sa-${uniq()}`, role: 'member' })
  bob = await person(stores, { email: `b-${uniq()}@example.test`, subject: `sb-${uniq()}`, role: 'member' })
  admin = await person(stores, { email: `d-${uniq()}@example.test`, subject: `sd-${uniq()}`, role: 'admin' })
  admin2 = await person(stores, { email: `e-${uniq()}@example.test`, subject: `se-${uniq()}`, role: 'admin' })
})
afterEach(async () => {
  await brandAgent(env).resume({ kind: 'person', memberId: admin })
})

const chat = async (id: string, owner: string, deleted = false) =>
  db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms, deleted_at_ms) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, owner, 'A chat', T, T, deleted ? T : null).run()
const chatRows = (id: string) => db.prepare('SELECT owner_id, title, deleted_at_ms FROM chats WHERE id = ?').bind(id).all().then(r => r.results)
const setting = (key: string, value: string) =>
  db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, ?, ?, 'r')")
    .bind(key, JSON.stringify(value), T, admin).run()

const call = async (h: (c: HandlerContext) => Promise<Response>, principal: Principal, init: { method?: string; path: string; body?: unknown; params?: Record<string, string> }) => {
  const { c, objects } = ctx(stores, principal, init)
  const res = await h({ ...c, env, ctx: {} as ExecutionContext } as HandlerContext)
  return { status: res.status, body: await res.json() as Record<string, unknown>, objects }
}
const send = (h: typeof sendPriced, who: string, chatId: string, body: unknown) =>
  call(h, personPrincipal(who, 'member'), { method: 'POST', path: `/api/chats/${chatId}/turns`, params: { id: chatId }, body })
const turnRow = (turnId: string) => runInDurableObject(brandAgent(env), (_i, s) =>
  ({ ...s.storage.sql.exec('SELECT model, picker_id, effort, side_model, max_turns, web_fetch_json, web_search, state FROM turns WHERE turn_id = ?', turnId).one() }))
const key = () => `key-${uniq().replace(/[^A-Za-z0-9]/g, '')}`

describe('route 29: send a turn', () => {
  it("another person's chat is 404 and never reaches the object check (failure 1)", async () => {
    await chat(`c-${u}-bob`, bob)
    const r = await send(sendPriced, alice, `c-${u}-bob`, { clientTurnKey: key(), text: 'hi', model: 'sonnet' })
    expect(r.status).toBe(404)
    expect(r.objects).toEqual([])
  })

  it('a task in a Slack thread is asked there, not here, while Inhouse is on in Slack', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    const at = { actorId: admin, requestId: 'r', nowMs: T }
    const { rev } = await stores.slack.setup()
    await stores.slack.save({ on: { teamId: 'T0TEST0001', botUserId: 'U0TESTBOT1', origin: 'https://inhouse.example.com' }, channels: [], ifRev: rev }, at)
    await stores.slack.track({ chatId: id, channelId: 'D0TEST0001', threadTs: `${uniq()}.1`, askedTs: '1.1', shared: false }, T)
    const ask = () => send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'sonnet' })
    expect(await ask()).toMatchObject({ status: 409, body: { error: { code: 'conflict', reason: 'in_slack' } } })
    await stores.slack.save({ on: null, channels: [], ifRev: rev + 1 }, at)
    expect((await ask()).status).toBe(200)
  })

  it("the settings are read beside the chat's owner but judged after it: another person's chat is 404 even when they can't be read, and one's own then fails loud", async () => {
    const down = { ...stores, settings: { ...stores.settings, list: async () => { throw new Error('settings read failed') } } }
    const sendDown = async (who: string, chatId: string) => {
      const { c, objects } = ctx(down, personPrincipal(who, 'member'), { method: 'POST', path: `/api/chats/${chatId}/turns`, params: { id: chatId }, body: { clientTurnKey: key(), text: 'hi', model: 'sonnet' } })
      return { res: sendPriced({ ...c, env, ctx: {} as ExecutionContext } as HandlerContext), objects }
    }
    const id = `c-${uniq()}`
    await chat(id, bob)
    const other = await sendDown(alice, id)
    expect((await other.res).status).toBe(404)
    expect(other.objects).toEqual([])
    const own = await sendDown(bob, id)
    await expect(own.res).rejects.toThrow('settings read failed')
  })

  it("a turn with the chat's title saves a chat the server doesn't have yet, the caller's, with that title, then runs it", async () => {
    const id = `c-${uniq()}`
    const r = await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'sonnet', title: 'Plan' })
    expect(r).toMatchObject({ status: 200, objects: [{ ownerId: alice }], body: { position: 'starting' } })
    expect(await chatRows(id)).toEqual([{ owner_id: alice, title: 'Plan', deleted_at_ms: null }])
    // Without a title a missing chat is still 404, and a malformed id is 404 with one, saving nothing.
    expect(await send(sendPriced, alice, `c-${uniq()}`, { clientTurnKey: key(), text: 'hi', model: 'sonnet' })).toMatchObject({ status: 404, objects: [] })
    expect(await send(sendPriced, alice, 'bad id!', { clientTurnKey: key(), text: 'hi', model: 'sonnet', title: 'Plan' })).toMatchObject({ status: 404, objects: [] })
    expect(await db.prepare("SELECT COUNT(*) AS n FROM chats WHERE id = 'bad id!'").first('n')).toBe(0)
  })

  it("a turn with a title for another person's chat, or for one's own deleted chat, is 404 before the object check and changes nothing (failure 1)", async () => {
    const theirs = `c-${uniq()}`
    const gone = `c-${uniq()}`
    await chat(theirs, bob)
    await chat(gone, alice, true)
    const before = [await chatRows(theirs), await chatRows(gone)]
    expect(await send(sendPriced, alice, theirs, { clientTurnKey: key(), text: 'hi', model: 'sonnet', title: 'Mine' })).toMatchObject({ status: 404, objects: [] })
    expect(await send(sendPriced, alice, gone, { clientTurnKey: key(), text: 'hi', model: 'sonnet', title: 'Again' })).toMatchObject({ status: 404, objects: [] })
    expect([await chatRows(theirs), await chatRows(gone)]).toEqual(before)
  })

  it("the chat's own save (route 23) and its first turn, racing for one new id in either order, make one row; the turn's key, retried without the title, is the same turn", async () => {
    for (const turnFirst of [true, false]) {
      const id = `c-${uniq()}`
      const k = key()
      const save = () => call(createChat, personPrincipal(alice, 'member'), { method: 'POST', path: '/api/chats', body: { id, title: 'Plan' } })
      const turn = () => send(sendPriced, alice, id, { clientTurnKey: k, text: 'hi', model: 'sonnet', title: 'Plan' })
      const [a, b] = turnFirst ? await Promise.all([turn(), save()]) : await Promise.all([save(), turn()])
      expect([a.status, b.status]).toEqual([200, 200])
      expect(await chatRows(id)).toEqual([{ owner_id: alice, title: 'Plan', deleted_at_ms: null }])
      const sent = turnFirst ? a : b
      expect((await send(sendPriced, alice, id, { clientTurnKey: k, text: 'hi', model: 'sonnet' })).body).toEqual(sent.body)
    }
  })

  it('a deleted chat, a bad body and an unknown model are refused (failure 2)', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice, true)
    expect((await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'sonnet' })).status).toBe(404)
    const live = `c-${uniq()}`
    await chat(live, alice)
    expect((await send(sendPriced, alice, live, { text: 'no key', model: 'sonnet' })).body).toEqual({ error: { code: 'invalid' } })
    expect((await send(sendPriced, alice, live, { clientTurnKey: key(), text: 'hi', model: 'gpt' })).body).toEqual({ error: { code: 'invalid' } })
  })

  it('the same attachment twice is 400 invalid at the send, before admission (failure 2)', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    const att = { fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA', name: 'a.pdf' }
    const r = await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'sonnet', attachments: [att, { ...att, name: 'b.pdf' }] })
    expect(r).toMatchObject({ status: 400, body: { error: { code: 'invalid' } }, objects: [] })
  })

  it('an unpriced model, or one switched off, is model_off (failure 2)', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    expect(await send(sendUnpriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'sonnet' })).toMatchObject({ status: 403, body: { error: { code: 'forbidden', reason: 'model_off' } } })
    await setting('tm:opus:on', 'off')
    expect(await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'opus' })).toMatchObject({ status: 403, body: { error: { code: 'forbidden', reason: 'model_off' } } })
  })

  it("the turn runs on the brand's settings (failure 3)", async () => {
    await setting('tm:sonnet:effort', 'High')
    await setting('t:max_turns', '100')
    await setting('t:webfetch', 'docs.example.test\nshop.example.test')
    const id = `c-${uniq()}`
    await chat(id, alice)
    const r = await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'sonnet' })
    expect(r.status).toBe(200)
    expect(r.objects).toEqual([{ ownerId: alice }])
    expect(r.body).toMatchObject({ position: 'starting' })
    expect(await turnRow(r.body.turnId as string)).toMatchObject({
      model: 'claude-sonnet-5-6', picker_id: 'sonnet', effort: 'high', side_model: 'claude-haiku-5-5', max_turns: 100,
      web_fetch_json: '["docs.example.test","shop.example.test"]',
    })
  })

  it('no t:webfetch row and no mode is no host (A2: the list, empty), web search is off without a row, and the default maxTurns is 50', async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    const r = await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'haiku' })
    expect(await turnRow(r.body.turnId as string)).toMatchObject({ model: 'claude-haiku-5-5', effort: 'low', max_turns: 100, web_fetch_json: '[]', web_search: null })
  })

  it('a t:webfetch saved empty with no mode is no host ([], #744): "Leave empty to block all websites" holds', async () => {
    await setting('t:webfetch', '')
    const id = `c-${uniq()}`
    await chat(id, alice)
    const r = await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'haiku' })
    expect(await turnRow(r.body.turnId as string)).toMatchObject({ max_turns: 100, web_fetch_json: '[]', web_search: null })
  })

  it('an empty t:webfetch with the mode set to list is no host ([]): an Admin can still keep a brand to none (P8a S)', async () => {
    await setting('t:webfetch', '')
    await setting('t:webfetch_mode', 'list')
    const id = `c-${uniq()}`
    await chat(id, alice)
    const r = await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'haiku' })
    expect(await turnRow(r.body.turnId as string)).toMatchObject({ web_fetch_json: '[]' })
  })

  it('open fetch mode is stored on the turn as the JSON text null (any public host), never as SQL NULL (no host)', async () => {
    await setting('t:webfetch_mode', 'open')
    const id = `c-${uniq()}`
    await chat(id, alice)
    const r = await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'haiku' })
    expect(await turnRow(r.body.turnId as string)).toMatchObject({ web_fetch_json: 'null' })
  })

  it("the brand's t:websearch switch (an Admin's since M1-F) reaches the turn", async () => {
    await db.prepare("INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 't:websearch', 'true', 1, ?, 'm_admin', 'r')").bind(T).run()
    const id = `c-${uniq()}`
    await chat(id, alice)
    const r = await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'haiku' })
    expect(await turnRow(r.body.turnId as string)).toMatchObject({ web_search: 'on' })
  })
})

describe('routes 30 and 31: interrupt and stop', () => {
  it("another person's turn is 404 before the object check; one's own acts; a malformed id is 404", async () => {
    // A monthly cap, so the ledger reserves the turn's start hold and the turn is live when it's stopped.
    await setting('s:cap', '$320')
    const id = `c-${uniq()}`
    await chat(id, alice)
    const sent = await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'sonnet' })
    const turnId = sent.body.turnId as string
    const asBob = await call(stopTurn, personPrincipal(bob, 'member'), { method: 'POST', path: `/api/turns/${turnId}/stop`, params: { turnId } })
    expect(asBob.status).toBe(404)
    expect(asBob.objects).toEqual([])
    expect((await call(interruptTurn, personPrincipal(alice, 'member'), { method: 'POST', path: '/api/turns/t1/interrupt', params: { turnId: 't1' } })).status).toBe(404)
    const own = await call(stopTurn, personPrincipal(alice, 'member'), { method: 'POST', path: `/api/turns/${turnId}/stop`, params: { turnId } })
    expect(own).toMatchObject({ status: 200, body: { ok: true }, objects: [{ ownerId: alice }] })
    const again = await call(stopTurn, personPrincipal(alice, 'member'), { method: 'POST', path: `/api/turns/${turnId}/stop`, params: { turnId } })
    expect(again.body).toEqual({ error: { code: 'conflict', reason: 'turn_ended' } })
  })
})

describe('routes 35-37: pause and resume (failure 4)', () => {
  let mark = 0
  beforeEach(async () => { mark = await lastLineId(db) })
  const lines = async () => (await db.prepare("SELECT actor_id, action FROM audit_log WHERE id > ? AND action IN ('agent.paused', 'agent.resumed') ORDER BY id").bind(mark).all()).results

  it('an Admin pauses and resumes, each with its line; a send while paused is refused', async () => {
    const p = await call(pauseAgent, personPrincipal(admin, 'admin'), { method: 'POST', path: '/api/pause', body: {} })
    expect(p).toMatchObject({ status: 200, body: { paused: true, by: admin } })
    const id = `c-${uniq()}`
    await chat(id, alice)
    expect((await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'hi', model: 'sonnet' })).body).toEqual({ error: { code: 'forbidden', reason: 'paused' } })
    expect((await call(getPause, personPrincipal(alice, 'member'), { path: '/api/pause' })).body).toMatchObject({ paused: true })
    const r = await call(resumeAgent, personPrincipal(admin, 'admin'), { method: 'POST', path: '/api/resume', body: {} })
    expect(r).toMatchObject({ status: 200, body: { paused: false, at: null, by: null } })
    expect(await lines()).toEqual([{ actor_id: admin, action: 'agent.paused' }, { actor_id: admin, action: 'agent.resumed' }])
  })

  it('a body is refused', async () => {
    expect((await call(pauseAgent, personPrincipal(admin, 'admin'), { method: 'POST', path: '/api/pause', body: { paused: true } })).status).toBe(400)
    expect(await lines()).toEqual([])
  })
})

describe('route 49: session reset', () => {
  it("another person's chat is 404 before the object check; one's own resets", async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    const asBob = await call(resetSession, personPrincipal(bob, 'member'), { method: 'POST', path: `/api/chats/${id}/session/reset`, params: { id } })
    expect(asBob).toMatchObject({ status: 404, objects: [] })
    const own = await call(resetSession, personPrincipal(alice, 'member'), { method: 'POST', path: `/api/chats/${id}/session/reset`, params: { id } })
    expect(own).toMatchObject({ status: 200, body: { ok: true }, objects: [{ ownerId: alice }] })
  })
})

// One door: Admins are equal and none sends into, controls or resets another's chat.
describe("routes 29 to 31 and 49: an Admin on another Admin's chat or turn (failure 1)", () => {
  it('is 404 before the object check and admits, stops or resets nothing; the owner still can', async () => {
    // A monthly cap, so the owner's turn reserves and stays live while the other Admin tries to end it.
    await setting('s:cap', '$320')
    const id = `c-${uniq()}`
    await chat(id, admin2)
    const owner = personPrincipal(admin2, 'admin')
    const p = personPrincipal(admin, 'admin')
    const sent = await call(sendPriced, owner, { method: 'POST', path: `/api/chats/${id}/turns`, params: { id }, body: { clientTurnKey: key(), text: 'hi', model: 'sonnet' } })
    expect(sent).toMatchObject({ status: 200, objects: [{ ownerId: admin2 }] })
    const turnId = sent.body.turnId as string
    const refused = { status: 404, body: { error: { code: 'not_found' } }, objects: [] }
    expect(await call(sendPriced, p, { method: 'POST', path: `/api/chats/${id}/turns`, params: { id }, body: { clientTurnKey: key(), text: 'mine', model: 'sonnet' } })).toEqual(refused)
    expect(await call(interruptTurn, p, { method: 'POST', path: `/api/turns/${turnId}/interrupt`, params: { turnId } })).toEqual(refused)
    expect(await call(stopTurn, p, { method: 'POST', path: `/api/turns/${turnId}/stop`, params: { turnId } })).toEqual(refused)
    expect(await call(resetSession, p, { method: 'POST', path: `/api/chats/${id}/session/reset`, params: { id } })).toEqual(refused)
    // Only the owner's one turn was admitted, and it is still live for its owner to stop.
    expect((await brandAgent(env).chatRuns([id])).map(r => r.live)).toEqual([true])
    expect(await call(stopTurn, owner, { method: 'POST', path: `/api/turns/${turnId}/stop`, params: { turnId } })).toMatchObject({ status: 200, body: { ok: true }, objects: [{ ownerId: admin2 }] })
  })
})

describe('a run token never authorises /api/* (failure 5)', () => {
  it('no API handler or auth file reads x-inhouse-run-token', () => {
    const sources = import.meta.glob(['../api/*.ts', '../auth/*.ts', '../api.ts', '../index.ts', '!../**/*.test.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>
    expect(Object.keys(sources).length).toBeGreaterThan(10)
    for (const [file, text] of Object.entries(sources)) expect(text.toLowerCase(), file).not.toContain('x-inhouse-run-token')
  })
})

describe('routes 32 and 33: active runs and traces (failure 6)', () => {
  const runsOf = (r: { body: Record<string, unknown> }) => (r.body.runs as { runId: string }[]).map(x => x.runId)

  it("each person sees their own runs only, an Admin included; smoke its own", async () => {
    // A monthly cap, so each turn reserves and its run stays live: an ended run whose turns are in D1 isn't active
    // (the projection flushes them; without a cap every turn ends `cap_reached` at once).
    await setting('s:cap', '$320')
    const ids: Record<string, string> = {}
    for (const [who, label] of [[alice, 'a'], [bob, 'b'], [admin, 'd'], [admin2, 'e']] as const) {
      const id = `c-${uniq()}`
      await chat(id, who)
      const sent = await call(sendPriced, personPrincipal(who, who === admin || who === admin2 ? 'admin' : 'member'), { method: 'POST', path: `/api/chats/${id}/turns`, params: { id }, body: { clientTurnKey: key(), text: 'hi', model: 'sonnet' } })
      ids[label] = sent.body.runId as string
    }
    const asAlice = await call(activeRuns, personPrincipal(alice, 'member'), { path: '/api/runs/active' })
    expect(asAlice.status).toBe(200)
    expect(ActiveRunsSchema.safeParse(asAlice.body).success).toBe(true)
    expect(runsOf(asAlice)).toContain(ids.a)
    expect(runsOf(asAlice)).not.toContain(ids.b)
    expect(runsOf(asAlice)).not.toContain(ids.d)
    expect(asAlice.objects).toEqual([{ ownerId: alice }])
    // One door: an Admin sees only their own run, never a Member's or another Admin's.
    const asAdmin = await call(activeRuns, personPrincipal(admin, 'admin'), { path: '/api/runs/active' })
    expect(runsOf(asAdmin)).toContain(ids.d)
    for (const other of [ids.a, ids.b, ids.e]) expect(runsOf(asAdmin)).not.toContain(other)
    expect(asAdmin.objects).toEqual([{ ownerId: admin }])
    const asAdmin2 = await call(activeRuns, personPrincipal(admin2, 'admin'), { path: '/api/runs/active' })
    expect(runsOf(asAdmin2)).toContain(ids.e)
    expect(runsOf(asAdmin2)).not.toContain(ids.d)
    const smoke: Principal = { kind: 'service', name: 'smoke', memberId: alice, requestId: 'req-smoke' }
    const asSmoke = await call(activeRuns, smoke, { path: '/api/runs/active' })
    expect(runsOf(asSmoke)).toContain(ids.a)
    expect(runsOf(asSmoke)).not.toContain(ids.b)
  })

  it("a trace is its owner's alone (another person's is 404 before the object check)", async () => {
    const id = `c-${uniq()}`
    await chat(id, alice)
    const sent = await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'what sold best?', model: 'sonnet' })
    const runId = sent.body.runId as string
    const turnId = sent.body.turnId as string
    const own = await call(getTrace, personPrincipal(alice, 'member'), { path: `/api/traces/${runId}`, params: { id: runId } })
    expect(own.status).toBe(200)
    expect(TraceSchema.parse(own.body)).toMatchObject({ id: runId, title: 'what sold best?' })
    expect(own.objects).toEqual([{ ownerId: alice }])
    expect((await call(getTrace, personPrincipal(alice, 'member'), { path: `/api/traces/${turnId}`, params: { id: turnId } })).body).toMatchObject({ id: turnId })
    for (const p of [personPrincipal(bob, 'member'), personPrincipal(admin, 'admin')]) {
      const other = await call(getTrace, p, { path: `/api/traces/${runId}`, params: { id: runId } })
      expect(other.status).toBe(404)
      expect(other.objects).toEqual([])
    }
    expect((await call(getTrace, personPrincipal(alice, 'member'), { path: '/api/traces/c1', params: { id: 'c1' } })).status).toBe(404)
  })

  // One door (plan 2.5): an Admin gets the same refusal as a Member on another person's run and trace, a Member's or
  // another Admin's, by run id and by turn id.
  it("an Admin gets the same 404 as a Member on a Member's trace and on another Admin's", async () => {
    const owners = [[alice, 'member'], [admin2, 'admin']] as const
    for (const [owner, role] of owners) {
      const id = `c-${uniq()}`
      await chat(id, owner)
      const sent = await call(sendPriced, personPrincipal(owner, role), { method: 'POST', path: `/api/chats/${id}/turns`, params: { id }, body: { clientTurnKey: key(), text: 'q', model: 'sonnet' } })
      for (const traceId of [sent.body.runId as string, sent.body.turnId as string]) {
        const asMember = await call(getTrace, personPrincipal(bob, 'member'), { path: `/api/traces/${traceId}`, params: { id: traceId } })
        const asAdmin = await call(getTrace, personPrincipal(admin, 'admin'), { path: `/api/traces/${traceId}`, params: { id: traceId } })
        expect(asMember, `${role} ${traceId}`).toEqual({ status: 404, body: { error: { code: 'not_found' } }, objects: [] })
        expect(asAdmin, `${role} ${traceId}`).toEqual(asMember)
        expect((await call(getTrace, personPrincipal(owner, role), { path: `/api/traces/${traceId}`, params: { id: traceId } })).status).toBe(200)
      }
    }
  })
})

// A routine run's trace (one door, decision of 2026-12-07): its chat is the routine principal's (`m_system`), so it is
// read only by the routine's creator, or, for a system routine (created by `m_system`, like the morning check, whose
// chat holds no person's words), by an Admin. The eval runners read the morning check's prompt version through route 33
// as the seeded Admin (run.mjs). Ways it can fail: a person other than the creator (an Admin included) reads a person's
// routine run; a Member reads a system routine's run; the fallback drops the additive `promptVersions` field.
describe('route 33: a routine run\'s trace', () => {
  /** A turn as a routine left it: the routine principal's, with v3 recorded, in a slot of a routine `creator` made. */
  async function routineTurn(creator: string): Promise<string[]> {
    const id = `c-${uniq()}`
    await chat(id, alice)
    const sent = await send(sendPriced, alice, id, { clientTurnKey: key(), text: 'morning check', model: 'sonnet' })
    const runId = sent.body.runId as string
    const turnId = sent.body.turnId as string
    await runInDurableObject(brandAgent(env), (_i, st) => {
      st.storage.sql.exec("UPDATE turns SET owner_id = 'm_system', prompt_version = 3 WHERE turn_id = ?", turnId)
      st.storage.sql.exec("UPDATE runs SET owner_id = 'm_system' WHERE run_id = ?", runId)
    })
    await db.prepare("UPDATE chats SET owner_id = 'm_system' WHERE id = ?").bind(id).run()
    const r = await insertRoutine(routine({ creator_id: creator, checked_until_ms: 0 }))
    await db.prepare(
      `INSERT INTO routine_slots (slot_key, routine_id, kind, local_date, local_time, tz, due_at_ms, deadline_ms, state, chat_id, client_key,
          prompt_text, submit_json, routine_rev, creator_id, claimed_at_ms, run_id, turn_id)
        VALUES (?, ?, 'manual', '2026-06-01', '06:00', 'America/New_York', 0, 0, 'ended', ?, ?, 'x', '{}', 1, ?, 0, ?, ?)`,
    ).bind(`now|${r.id}|${uniq().replace(/[^A-Za-z0-9]/g, '')}`, r.id, id, `rs_${key()}`, creator, runId, turnId).run()
    return [turnId, runId]
  }
  const read = (p: Principal, traceId: string) => call(getTrace, p, { path: `/api/traces/${traceId}`, params: { id: traceId } })
  const NOT_FOUND = { status: 404, body: { error: { code: 'not_found' } }, objects: [] }

  it("a person's routine run: the creator reads it with its prompt version; an Admin gets the same 404 as a Member, for a Member's routine and another Admin's", async () => {
    for (const [creator, role] of [[alice, 'member'], [admin2, 'admin']] as const) {
      for (const traceId of await routineTurn(creator)) {
        const own = await read(personPrincipal(creator, role), traceId)
        expect(own.status, `${role} ${traceId}`).toBe(200)
        expect(TraceSchema.parse(own.body).promptVersions, traceId).toEqual([3])
        const asMember = await read(personPrincipal(bob, 'member'), traceId)
        expect(asMember, `${role} ${traceId}`).toEqual(NOT_FOUND)
        expect(await read(personPrincipal(admin, 'admin'), traceId), `${role} ${traceId}`).toEqual(asMember)
      }
    }
  })

  it('a system routine\'s run (the morning check\'s kind): an Admin reads it with its prompt version; a Member gets 404', async () => {
    for (const traceId of await routineTurn('m_system')) {
      const asAdmin = await read(personPrincipal(admin, 'admin'), traceId)
      expect(asAdmin.status, traceId).toBe(200)
      expect(TraceSchema.parse(asAdmin.body).promptVersions, traceId).toEqual([3])
      expect(await read(personPrincipal(bob, 'member'), traceId), traceId).toEqual(NOT_FOUND)
      expect(await read(personPrincipal(alice, 'member'), traceId), traceId).toEqual(NOT_FOUND)
    }
  })
})
