// Slack's requests (routes 180 and 181) through serveWebhook, as server/index.ts serves them. Ways they can fail:
//  1. a forged, unsigned, changed or old request is read, stored or answered anything but 401;
//  2. a repeat delivery, or the two events one tag makes, is acted on twice;
//  3. someone not linked, a guest, a bot, an app or a person from another company gets more than they should, or someone
//     else sees it;
//  4. a message that isn't for Inhouse is kept, or one's words are kept once it's dealt with;
//  5. a failure on our side is answered so that Slack gives up, or loses the message.
import { fc, test } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { idPerson, resetSlack, SECRET, slackWorld, stores } from './test-support.ts'
import { MAX_BODY_BYTES, signSlackBody, slackSigned } from './signature.ts'

let w: ReturnType<typeof slackWorld>
beforeEach(async () => {
  await resetSlack()
  w = slackWorld()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await turnOn()
})
afterEach(() => vi.restoreAllMocks())
const at = async (role: 'member' | 'admin' = 'admin') => ({ actorId: idPerson(await w.as(role)), requestId: crypto.randomUUID(), nowMs: Date.now() })
async function turnOn() {
  const rev = (await stores.slack.setup()).rev
  await stores.slack.save({ on: { teamId: 'T0TEST0001', botUserId: 'U0TESTBOT1', origin: 'https://inhouse.example.com' }, channels: [{ id: 'C0TEST0001', name: 'ops-alerts' }], ifRev: rev }, await at())
}
const linked = async (userId = 'U0TESTADA1') => stores.slack.link({ teamId: 'T0TEST0001', userId, name: 'Ada' }, await at('member'))
const inbox = async () => (await env.DB.prepare('SELECT * FROM slack_inbox ORDER BY received_at_ms').all<{ key: string; payload_json: string | null; done_at_ms: number | null }>()).results
const said = () => [...w.slack.whispers.map(m => [m.channel, m.user, m.text]), ...w.slack.messages.map(m => [m.channel, null, m.text])]
const nothing = async () => {
  expect(await inbox()).toEqual([])
  expect(w.slack.requests).toEqual([])
}
const NOT_HERE = 'Inhouse isn’t on in this channel. An Admin can add it, or you can message Inhouse directly.'
const LINK = 'Link your Slack account first, so Inhouse knows it’s you. Then ask again.'
const REMOVED = 'You’re not on the team in Inhouse any more. If an Admin adds you back, link Slack again.'

describe('the signature', () => {
  it.each(['events', 'actions'] as const)('a forged, changed, old or unsigned %s request is 401, with nothing read or kept', async path => {
    // Hold the clock at a whole second so the 300 and 301 s edges are exact, whatever time stamping and checking take.
    vi.spyOn(Date, 'now').mockReturnValue(1_767_000_000_000)
    const raw = path === 'events' ? w.message() : `payload=${encodeURIComponent('{"type":"block_actions"}')}`
    const refused = [
      await w.deliver(path, raw, { secret: 'another-app-secret' }),
      await w.deliver(path, raw, { send: raw.replace(/a/, 'b') }),
      await w.deliver(path, raw, { ageS: 301 }),
      await w.deliver(path, raw, { ageS: -301 }),
      await w.deliver(path, raw, { headers: { 'X-Slack-Signature': '' } }),
      await w.deliver(path, raw, { headers: { 'X-Slack-Request-Timestamp': String(Math.floor(Date.now() / 1000) - 60) } }),
    ]
    expect(refused.map(r => r.status)).toEqual([401, 401, 401, 401, 401, 401])
    await nothing()
    expect((await w.deliver(path, raw, { ageS: 290 })).status).toBe(200)
  })

  it("matches Slack's own published example", async () => {
    const body = 'token=xyzz0WbapA4vBCDEFasx0q6G&team_id=T1DC2JH3J&team_domain=testteamnow&channel_id=G8PSS9T3V&channel_name=foobar&user_id=U2CERLKJA&user_name=roadrunner&command=%2Fwebhook-collect&text=&response_url=https%3A%2F%2Fhooks.slack.com%2Fcommands%2FT1DC2JH3J%2F397700885554%2F96rGlfmibIGlgcZRskXaIFfN&trigger_id=398738663015.47445629121.803a0bc887a14d10d2c447fce8b6703c'
    expect(await signSlackBody(new TextEncoder().encode(body), '1531420618', '8f742231b10e8888abcd99yyyzzz85a5')).toBe('v0=a2114d57b48eac39b9ad189dd8316235a7b4a8d21a10bd27519666489c69b503')
  })

  test.prop([fc.uint8Array({ maxLength: 200 }), fc.uint8Array({ maxLength: 200 }), fc.string({ minLength: 1 }), fc.string({ minLength: 1 })])('only the signed bytes under the same secret pass', async (body, other, secret, otherSecret) => {
    const headers = new Headers({ 'X-Slack-Request-Timestamp': '1000', 'X-Slack-Signature': await signSlackBody(body, '1000', secret) })
    expect(await slackSigned(body, headers, secret, 1_000_000)).toBe(true)
    expect(await slackSigned(other, headers, secret, 1_000_000)).toBe(String(other) === String(body))
    expect(await slackSigned(body, headers, otherSecret, 1_000_000)).toBe(otherSecret === secret)
  })

  it('with no secret set, or a body past the cap, Slack is told to come again or no', async () => {
    expect((await w.deliver('events', w.message(), { env: { SLACK_SIGNING_SECRET: undefined } })).status).toBe(503)
    expect((await w.deliver('events', w.message({ text: 'x'.repeat(MAX_BODY_BYTES) }))).status).toBe(400)
    await nothing()
  })

  it("answers Slack's address check only when it's signed", async () => {
    const raw = JSON.stringify({ type: 'url_verification', challenge: 'abc' })
    expect(await (await w.deliver('events', raw)).json()).toEqual({ challenge: 'abc' })
    expect((await w.deliver('events', raw, { secret: `${SECRET}x` })).status).toBe(401)
  })
})

describe('who is asking', () => {
  it('someone not linked gets a private link and nothing else', async () => {
    expect((await w.deliver('events', w.message())).status).toBe(200)
    expect(said()).toEqual([['C0TEST0001', 'U0TESTADA1', LINK]])
    expect(JSON.stringify(w.slack.whispers[0]!.blocks)).toContain('"url":"https://inhouse.example.com/tools/slack"')
    await w.deliver('events', w.message({ channel: 'D0TESTADA1' }))
    expect(said()[1]).toEqual(['D0TESTADA1', null, LINK])
  })

  it('a person removed from Inhouse is not linked any more', async () => {
    await linked()
    await env.DB.prepare("UPDATE members SET status = 'removed' WHERE id = (SELECT member_id FROM slack_links WHERE user_id = 'U0TESTADA1')").run()
    await w.deliver('events', w.message())
    expect(said()).toEqual([['C0TEST0001', 'U0TESTADA1', REMOVED]])
  })

  it('a guest is told no privately, linked or not', async () => {
    await linked('U0TESTGST1')
    await w.deliver('events', w.message({ user: 'U0TESTGST1' }))
    expect(said()).toEqual([['C0TEST0001', 'U0TESTGST1', 'Inhouse only answers full members of this workspace.']])
  })

  it.each([
    ['a bot', { bot_id: 'B0TEST0001' }], ['an app', { app_id: 'A0TEST0001' }], ['Inhouse itself', { user: 'U0TESTBOT1' }],
    ['another company', { user_team: 'T0OTHER001' }], ['an edit', { subtype: 'message_changed' }], ['a bot message', { subtype: 'bot_message' }],
    ['another workspace', { body: { team_id: 'T0OTHER001' } }], ['a private channel', { type: 'message', channel_type: 'group' }], ['a message that names nobody', { type: 'message', channel_type: 'channel', text: 'lunch?' }],
  ])('%s: nothing kept, nothing said', async (_who, over) => {
    expect((await w.deliver('events', w.message(over))).status).toBe(200)
    await nothing()
  })

  it.each(['U0TESTAPP1', 'U0TESTOUT1', 'U0TESTGON1'])('%s, whom only a lookup finds out, hears nothing', async user => {
    await linked(user)
    await w.deliver('events', w.message({ user }))
    expect(said()).toEqual([])
  })

  it('a linked person is told privately where it does not work', async () => {
    await linked()
    await w.deliver('events', w.message({ channel: 'C0TEST0002' }))
    await w.deliver('events', w.message({ body: { is_ext_shared_channel: true } }))
    expect(said().map(m => m[2])).toEqual(['Inhouse isn’t on in this channel. An Admin can add it, or you can message Inhouse directly.', 'Inhouse doesn’t work in channels shared with another company.'])
  })

  it.each([['private', { is_private: true }], ['archived', { is_archived: true }], ['shared across the company', { is_org_shared: true }], ['about to be shared', { is_pending_ext_shared: true }]])('a picked channel that has become %s is off, whatever the event says', async (_what, now) => {
    await linked()
    Object.assign(w.slack.channels.get('C0TEST0001')!, now)
    await w.deliver('events', w.message())
    expect(said()).toEqual([['C0TEST0001', 'U0TESTADA1', expect.stringMatching(/isn’t on in this channel|channels shared with another company/)]])
  })

  it.each(['missing_scope', 'channel_not_found'])('a channel Slack won’t show the bot (%s) is one it isn’t on in: the person is told', async refusal => {
    await linked()
    w.slack.failNext.set('conversations.info', refusal)
    await w.deliver('events', w.message({ channel: 'C0TEST0002' }))
    expect(said()).toEqual([['C0TEST0002', 'U0TESTADA1', NOT_HERE]])
  })

  it('a picked channel that has become private sends only the mention, and the person is told', async () => {
    await linked()
    w.slack.channels.get('C0TEST0001')!.is_private = true
    await w.deliver('events', w.message({ type: 'app_mention', channel_type: undefined }))
    expect(said()).toEqual([['C0TEST0001', 'U0TESTADA1', NOT_HERE]])
    expect(await inbox()).toMatchObject([{ payload_json: null, done_at_ms: expect.any(Number) }])
  })

  it('while it is off, nothing is kept or said', async () => {
    await stores.slack.save({ on: null, channels: [], ifRev: 1 }, await at())
    await w.deliver('events', w.message())
    await nothing()
  })
})

describe('once each', () => {
  it("Slack's retry and a tag's second event do nothing more", async () => {
    const ts = '1763900001.000100'
    const raw = w.message({ ts })
    await w.deliver('events', raw)
    await w.deliver('events', raw, { headers: { 'X-Slack-Retry-Num': '1' } })
    await w.deliver('events', w.message({ ts, type: 'app_mention', channel_type: undefined }))
    await Promise.all([w.deliver('events', raw), w.deliver('events', raw)])
    expect(w.slack.whispers).toHaveLength(1)
    expect(await inbox()).toMatchObject([{ key: 'message:C0TEST0001:1763900001.000100' }])
  })

  it("a tag's file is kept, whichever of its two events comes first", async () => {
    w.slack.failNext.set('users.info', 'internal_error')
    const ts = '1763900002.000100'
    await w.deliver('events', w.message({ ts, type: 'app_mention', channel_type: undefined }))
    await w.deliver('events', w.message({ ts, subtype: 'file_share', files: [{ id: 'F0TEST0001' }] }))
    expect((await inbox()).map(r => JSON.parse(r.payload_json!))).toMatchObject([{ fileIds: ['F0TEST0001'] }])
  })

  it('the words go once it is dealt with or Slack plainly refuses, and stay while Slack is down', async () => {
    await w.deliver('events', w.message())
    w.slack.failNext.set('chat.postEphemeral', 'user_not_in_channel')
    await w.deliver('events', w.message())
    expect(await inbox()).toMatchObject([{ payload_json: null, done_at_ms: expect.any(Number) }, { payload_json: null, done_at_ms: expect.any(Number) }])
    w.slack.failNext.set('users.info', 'internal_error')
    expect((await w.deliver('events', w.message({ text: '<@U0TESTBOT1> stock?' }))).status).toBe(200)
    const left = (await inbox())[2]!
    expect([left.done_at_ms, JSON.parse(left.payload_json!)]).toEqual([null, expect.objectContaining({ text: 'stock?', userId: 'U0TESTADA1' })])
    expect(w.slack.whispers).toHaveLength(1)
  })
})
