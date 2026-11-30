// The `watchlist` op (Stage 1 M5-W) on the real D1 through `runTestFakes`: the e2e spec drives it on the test build, so
// what it does is proved here too. Ways it can fail, written first:
//  1. a call as someone who isn't an active person acts anyway, or in another person's chat;
//  2. the switch isn't what the body says (`off` lists or serves the tool, `on` doesn't);
//  3. the dry run isn't the one scripted (an error answered as ok, or a request not returned), or acts in a server scope.
import { env as baseEnv } from 'cloudflare:workers'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openStores } from '../../db/stores.ts'
import { person } from '../../db/test-support.ts'
import { runTestFakes, type TestFakesEnv } from '../test-fakes.ts'

const db = (baseEnv as unknown as { DB: D1Database }).DB
const env: TestFakesEnv = { DB: db }
const stores = openStores(baseEnv as never)
const DEF = {
  name: 'Low stock', script: 'return { complete: true, items: [] }', mode: 'threshold', rule: { field: 'daysOfStock', op: '<', value: 7 },
  entity: 'variantId', watch: ['title'], every: 120, urgent: false,
}
const OK = { kind: 'ok', result: { complete: true, items: [{ variantId: 'v1', daysOfStock: 3, title: 'Blue' }] }, tools: ['orders_search'] }
const op = (body: Record<string, unknown>) => runTestFakes({ op: 'watchlist', ...body }, env)
let me: string
let other: string

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  await db.batch([db.prepare('DELETE FROM watch_checks'), db.prepare("DELETE FROM notices WHERE id LIKE 'ws_%'")])
  const id = Math.random().toString(36).slice(2, 8)
  me = await person(stores, { email: `a-${id}@example.test`, subject: `a-${id}`, role: 'member' })
  other = await person(stores, { email: `b-${id}@example.test`, subject: `b-${id}`, role: 'member' })
})

describe('the watchlist op', () => {
  it('lists the tool only with the switch on', async () => {
    const off = await op({ action: 'list', as: { memberId: me }, switch: 'off' })
    const on = await op({ action: 'list', as: { memberId: me } })
    expect(off.status).toBe(200)
    expect((off.body as { tools: string[] }).tools).not.toContain('watchlist_suggest')
    expect((on.body as { tools: string[] }).tools).toContain('watchlist_suggest')
  })

  it('suggests as the person, returns the dry run\'s request in the chat\'s run scope, and the check is waiting', async () => {
    const a = await op({ action: 'suggest', as: { memberId: me }, args: DEF, dryRun: OK })
    expect(a.status).toBe(200)
    const body = a.body as { result: { structuredContent: Record<string, unknown> }; chatId: string; requests: { scope: Record<string, unknown> }[] }
    expect(body.result.structuredContent).toMatchObject({ state: 'suggested', tools: ['orders_search'] })
    expect(body.requests).toHaveLength(1)
    expect(body.requests[0]!.scope).toMatchObject({ kind: 'run', principalId: me })
    expect(await db.prepare('SELECT state, suggested_by, suggested_chat FROM watch_checks').first()).toEqual({ state: 'suggested', suggested_by: me, suggested_chat: body.chatId })
  })

  it('refuses a member who isn\'t an active person, and another person\'s chat, before anything runs', async () => {
    expect((await op({ action: 'suggest', as: { memberId: 'm_nobody' }, args: DEF, dryRun: OK })).status).toBe(400)
    const first = (await op({ action: 'suggest', as: { memberId: me }, args: DEF, dryRun: OK })).body as { chatId: string }
    expect((await op({ action: 'suggest', as: { memberId: other, chatId: first.chatId }, args: DEF, dryRun: OK })).status).toBe(400)
    expect(await db.prepare('SELECT count(*) AS n FROM watch_checks').first<number>('n')).toBe(1)
  })

  it('answers the scripted dry run\'s error as a refusal, and an unscripted dry run as unavailable', async () => {
    const e = (await op({ action: 'suggest', as: { memberId: me }, args: DEF, dryRun: { kind: 'error', why: 'script_error', detail: 'boom' } })).body as { result: { structuredContent: Record<string, unknown> } }
    expect(e.result.structuredContent).toMatchObject({ error: 'script_error' })
    const cap = (await op({ action: 'suggest', as: { memberId: me }, args: DEF, dryRun: { kind: 'error', why: 'over_cap' } })).body as { result: { structuredContent: Record<string, unknown> } }
    expect(cap.result.structuredContent).toMatchObject({ error: 'over_cap' })
    const none = (await op({ action: 'suggest', as: { memberId: me }, args: DEF })).body as { result: { structuredContent: Record<string, unknown> } }
    expect(none.result.structuredContent).toMatchObject({ error: 'unavailable' })
    expect(await db.prepare('SELECT count(*) AS n FROM watch_checks').first<number>('n')).toBe(0)
  })

  it('a body with an unknown field or an unknown dry run kind is a 400 and nothing runs', async () => {
    expect((await op({ action: 'suggest', as: { memberId: me }, args: DEF, extra: 1 })).status).toBe(400)
    expect((await op({ action: 'suggest', as: { memberId: me }, args: DEF, dryRun: { kind: 'maybe' } })).status).toBe(400)
  })
})
