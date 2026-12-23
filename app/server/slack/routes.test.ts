// Routes 182 to 187 over the real D1 and the hub's own bot code with the fake Slack. Ways they can fail:
//  1. a Member turns it on, picks a channel or lists them;
//  2. a channel shared with another company, private or archived is picked, or one Inhouse didn't join;
//  3. a stale save changes anything, or a change has no audit line;
//  4. a person is linked by anything but their own finished sign-in: another person's state, a used or old one, another
//     workspace's account, a guest's, or one that's already someone else's;
//  5. a removed person's link still names them.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { SlackTeammateSchema } from '../../shared/contract/slack.ts'
import { lastLineId, linesSince } from '../db/test-support.ts'
import { finishSlackLink, getSlack, listSlackChannels, putSlack, removeSlackLink, startSlackLink } from './routes.ts'
import { LINK_START_MS } from './store.ts'
import { idPerson, resetSlack, slackWorld, stores } from './test-support.ts'

type World = ReturnType<typeof slackWorld>
type Person = Awaited<ReturnType<World['as']>>
let w: World
beforeEach(async () => {
  await resetSlack()
  w = slackWorld()
})
const read = async (r: Response) => ({ status: r.status, body: (await r.json()) as { error?: { code: string; reason?: string; current?: unknown } } & Record<string, unknown> })
const put = (p: Person, body: unknown) => putSlack(w.asked(p, { method: 'PUT', path: '/api/slack', body })).then(read)
const get = async (p: Person) => SlackTeammateSchema.parse(await (await getSlack(w.asked(p, { path: '/api/slack' }))).json())
async function turnedOn(channelIds: string[] = []): Promise<Person> {
  const admin = await w.as('admin')
  expect((await put(admin, { on: true, channelIds, ifRev: 0 })).status).toBe(200)
  return admin
}

describe('turning it on', () => {
  it('an Admin turns it on with channels, which Inhouse joins, and one audit line says so', async () => {
    const admin = await w.as('admin')
    expect(await get(admin)).toEqual({ state: 'off', working: true, rev: 0, channels: [], me: { linked: false } })
    const mark = await lastLineId(env.DB)
    const r = await put(admin, { on: true, channelIds: ['C0TEST0005', 'C0TEST0001'], ifRev: 0 })
    expect(r).toMatchObject({ status: 200, body: { state: 'on', working: true, rev: 1, channels: [{ id: 'C0TEST0005', name: 'design' }, { id: 'C0TEST0001', name: 'ops-alerts' }] } })
    expect(w.slack.channels.get('C0TEST0005')!.is_member).toBe(true)
    expect((await linesSince(env.DB, mark)).map(l => [l.action, l.actor_id, JSON.parse(l.args_json)])).toEqual([['slack.settings', idPerson(admin), { on: true, added: ['C0TEST0005', 'C0TEST0001'], removed: [] }]])
    expect(await put(admin, { on: false, channelIds: ['C0TEST0001'], ifRev: 1 })).toMatchObject({ status: 200, body: { state: 'off', rev: 2, channels: [{ id: 'C0TEST0001' }] } })
    expect((await stores.slack.setup()).on).toBeNull()
  })

  it('a Member reads it and does nothing else, and Slack is never asked for them', async () => {
    const member = await w.as('member')
    expect((await get(member)).state).toBe('off')
    w.slack.requests = []
    expect((await put(member, { on: true, channelIds: [], ifRev: 0 })).status).toBe(403)
    expect((await listSlackChannels(w.asked(member, { path: '/api/slack/channels' }))).status).toBe(403)
    expect([w.slack.requests, (await stores.slack.setup()).rev]).toEqual([[], 0])
  })

  it.each([['C0TEST0003', 'shared_channel'], ['C0TEST0008', 'shared_channel'], ['C0TEST0004', 'archived'], ['C0TEST0006', 'not_public'], ['C0NOBODY01', 'not_found']])('%s is refused: %s', async (id, reason) => {
    const admin = await w.as('admin')
    expect(await put(admin, { on: true, channelIds: ['C0TEST0001', id], ifRev: 0 })).toEqual({ status: 409, body: { error: { code: 'conflict', reason, current: { channelId: id } } } })
    expect(await stores.slack.setup()).toEqual({ rev: 0, on: null, channels: [] })
  })

  it('a stale save changes nothing and answers with what stands', async () => {
    const admin = await turnedOn(['C0TEST0001'])
    const mark = await lastLineId(env.DB)
    expect(await put(admin, { on: false, channelIds: [], ifRev: 0 })).toMatchObject({ status: 409, body: { error: { code: 'conflict', current: { state: 'on', rev: 1 } } } })
    const at = { actorId: idPerson(admin), requestId: 'r', nowMs: 1 }
    const [a, b] = await Promise.all([stores.slack.save({ on: null, channels: [], ifRev: 1 }, at), stores.slack.save({ on: null, channels: [{ id: 'C0TEST0002', name: 'general' }], ifRev: 1 }, at)])
    expect(['ok' in a, 'ok' in b].filter(Boolean)).toHaveLength(1)
    expect((await stores.slack.setup()).rev).toBe(2)
    expect(await linesSince(env.DB, mark)).toHaveLength(1)
  })

  it('says when the app was removed from Slack, or was never there', async () => {
    const admin = await turnedOn()
    w.slack.failNext.set('auth.test', 'account_inactive')
    expect(await get(admin)).toMatchObject({ state: 'on', working: false })
    const c = w.asked(admin, { path: '/api/slack' })
    c.env.SLACK_SIGNING_SECRET = undefined
    expect(await (await getSlack(c)).json()).toMatchObject({ state: 'not_set_up' })
  })

  it('lists the public channels, marking the shared ones', async () => {
    const r = await listSlackChannels(w.asked(await w.as('admin'), { path: '/api/slack/channels' }))
    expect(await r.json()).toEqual({
      channels: [
        { id: 'C0TEST0001', name: 'ops-alerts', shared: false }, { id: 'C0TEST0002', name: 'general', shared: false }, { id: 'C0TEST0003', name: 'partner-shared', shared: true },
        { id: 'C0TEST0005', name: 'design', shared: false }, { id: 'C0TEST0008', name: 'vendor-connect', shared: true },
      ], nextCursor: null,
    })
  })
})

describe('linking a person', () => {
  /** Starts a sign-in as `p`; Slack then signs `user` in and sends the browser back with a code. */
  async function start(p: Person, user = 'U0TESTADA1') {
    const r = await startSlackLink(w.asked(p, { method: 'POST', path: '/api/slack/link' }))
    const url = new URL(((await r.json()) as { url: string }).url)
    const code = `code-${crypto.randomUUID()}`
    w.slack.codes.set(code, { user, nonce: url.searchParams.get('nonce')! })
    return `state=${url.searchParams.get('state')}&code=${code}`
  }
  const finish = async (p: Person, query: string, nowMs = Date.now()) => {
    const r = await finishSlackLink(w.asked(p, { path: `/api/slack/link/callback?${query}`, nowMs }))
    expect(r.status).toBe(303)
    return r.headers.get('Location')
  }

  it('links the account that signed in, once, with an audit line that holds no name', async () => {
    await turnedOn()
    const p = await w.as('member')
    const back = await start(p)
    const mark = await lastLineId(env.DB)
    expect(await finish(p, back)).toBe('/tools/slack?slack_link=linked')
    expect(await stores.slack.personFor('T0TEST0001', 'U0TESTADA1')).toEqual({ memberId: idPerson(p), role: 'member' })
    expect((await get(p)).me).toMatchObject({ linked: true, name: 'Ada' })
    expect((await linesSince(env.DB, mark)).map(l => [l.action, l.args_json])).toEqual([['slack.linked', '{"slackUserId":"U0TESTADA1"}']])
    expect(await finish(p, back)).toBe('/tools/slack?slack_link=expired')
  })

  it("refuses another person's sign-in, an old one, and one nobody started", async () => {
    await turnedOn()
    const [ada, eve] = [await w.as('member'), await w.as('member')]
    const back = await start(ada)
    expect(await finish(eve, back)).toBe('/tools/slack?slack_link=expired')
    expect(await finish(ada, back, Date.now() + LINK_START_MS + 1000)).toBe('/tools/slack?slack_link=expired')
    expect(await finish(ada, 'state=made-up&code=x')).toBe('/tools/slack?slack_link=expired')
    expect(await finish(ada, '')).toBe('/tools/slack?slack_link=expired')
    expect(await stores.slack.personFor('T0TEST0001', 'U0TESTADA1')).toBeNull()
  })

  it.each([['U0TESTGST1', 'guest'], ['U0TESTGST2', 'guest'], ['U0TESTOUT1', 'other_workspace'], ['U0TESTAPP1', 'other_workspace'], ['U0TESTGON1', 'other_workspace']])('%s is refused: %s', async (user, outcome) => {
    await turnedOn()
    const p = await w.as('member')
    expect(await finish(p, await start(p, user))).toBe(`/tools/slack?slack_link=${outcome}`)
    expect((await get(p)).me).toEqual({ linked: false })
  })

  it("never takes an account that's someone else's, until that person is gone", async () => {
    await turnedOn()
    const [ada, eve] = [await w.as('member'), await w.as('member')]
    await finish(ada, await start(ada))
    expect(await finish(eve, await start(eve))).toBe('/tools/slack?slack_link=taken')
    expect((await stores.slack.personFor('T0TEST0001', 'U0TESTADA1'))!.memberId).toBe(idPerson(ada))
    await env.DB.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(idPerson(ada)).run()
    expect(await stores.slack.personFor('T0TEST0001', 'U0TESTADA1')).toBeNull()
    expect(await finish(eve, await start(eve))).toBe('/tools/slack?slack_link=linked')
    expect((await stores.slack.personFor('T0TEST0001', 'U0TESTADA1'))!.memberId).toBe(idPerson(eve))
  })

  it('a cancel says so, unlinking is their own, and nothing starts while it is off', async () => {
    const admin = await turnedOn()
    const p = await w.as('member')
    const state = (await start(p)).split('&')[0]!
    expect(await finish(p, `${state}&error=access_denied`)).toBe('/tools/slack?slack_link=cancelled')
    await finish(p, await start(p))
    await removeSlackLink(w.asked(admin, { method: 'DELETE', path: '/api/slack/link' }))
    expect((await get(p)).me.linked).toBe(true)
    await removeSlackLink(w.asked(p, { method: 'DELETE', path: '/api/slack/link' }))
    expect((await get(p)).me.linked).toBe(false)
    await put(admin, { on: false, channelIds: [], ifRev: 1 })
    expect((await startSlackLink(w.asked(p, { method: 'POST', path: '/api/slack/link' }))).status).toBe(409)
  })
})
