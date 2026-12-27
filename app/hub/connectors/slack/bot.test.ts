// The teammate's calls to Slack as Inhouse's own bot (bot.ts), over the fake Slack: the pinned workspace, who counts as a
// member, the sign-in that links a person, files, and what a caller is told when Slack refuses or goes quiet.
import { describe, expect, it, vi } from 'vitest'
import { BOT_CLIENT_SECRET, BOT_TOKEN, FakeSlackBot } from '../../../test/upstreams/slack/bot'
import type { SlackBotAsks, SlackBotDo } from '../../index/contract'
import { slackBot, type SlackBotEnv } from './bot'

const NOW = Date.UTC(2026, 11, 23, 9)
const ENV: SlackBotEnv = { SLACK_CLIENT_ID: '0000000000.0000000001', SLACK_TEAM_ID: 'T0TEST0001', SLACK_CLIENT_SECRET: BOT_CLIENT_SECRET, SLACK_BOT_TOKEN: BOT_TOKEN, APP_ORIGIN: 'https://inhouse.example.com' }
const NONCE = 'n'.repeat(43)

function world(env: SlackBotEnv = ENV) {
  const slack = new FakeSlackBot()
  const ask = <K extends SlackBotDo>(what: K, args: SlackBotAsks[K]) => slackBot({ env, upstream: slack.fetch, nowMs: () => NOW }, { do: what, ...args })
  return { slack, ask }
}
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? 'ok' : r.error!.code)

describe('the setup', () => {
  it.each(Object.keys(ENV) as (keyof SlackBotEnv)[])('is off until %s is there, and Slack is never called', async name => {
    const w = world({ ...ENV, [name]: '' })
    expect(code(await w.ask('whoami', {}))).toBe('not_configured')
    expect(w.slack.requests).toEqual([])
  })
  it('refuses a bot that sits in another workspace', async () => {
    expect(await world().ask('whoami', {})).toMatchObject({ ok: true, value: { teamId: 'T0TEST0001', userId: 'U0TESTBOT1', origin: 'https://inhouse.example.com' } })
    expect(code(await world({ ...ENV, SLACK_TEAM_ID: 'T0OTHER001' }).ask('whoami', {}))).toBe('workspace_mismatch')
  })
  it('refuses a call it does not know, and an argument too many', async () => {
    const w = world()
    expect(code(await w.ask('toString' as never, {} as never))).toBe('invalid_args')
    expect(code(await w.ask('remove', { channelId: 'C0TEST0001', ts: '1.1', as_user: 'true' } as never))).toBe('invalid_args')
    expect(code(await w.ask('join', { channelId: 'D0TEST0001' }))).toBe('invalid_args')
    expect(w.slack.requests).toEqual([])
  })
})

describe('who someone is', () => {
  it.each([
    ['U0TESTADA1', 'member'], ['U0TESTGST1', 'guest'], ['U0TESTGST2', 'guest'], ['U0TESTGON1', 'gone'], ['U0TESTAPP1', 'bot'], ['U0TESTOUT1', 'outside'],
  ])('%s is a %s', async (userId, kind) => {
    expect(await world().ask('person', { userId })).toMatchObject({ ok: true, value: { userId, kind } })
  })
  it.each([['is_bot', 'bot'], ['deleted', 'gone'], ['team_id', 'outside'], ['is_restricted', 'guest'], ['is_ultra_restricted', 'guest']] as const)('nobody is a member when Slack leaves out %s', async (field, kind) => {
    const w = world()
    delete (w.slack.users.get('U0TESTADA1') as Record<string, unknown>)[field]
    const r = await w.ask('person', { userId: 'U0TESTADA1' })
    expect(r).toMatchObject({ ok: true, value: { kind } })
  })
})

describe('linking a person', () => {
  const finish = async (over: Record<string, unknown> = {}, user = 'U0TESTADA1', nonce = NONCE) => {
    const w = world()
    w.slack.codes.set('code-1', { user, nonce, claims: over })
    return { w, r: await w.ask('linkFinish', { code: 'code-1', nonce: NONCE }) }
  }
  it('sends the browser to Slack for this workspace, asking only who they are', async () => {
    const r = await world().ask('linkStart', { state: 's'.repeat(43), nonce: NONCE })
    const url = new URL(r.ok ? r.value.url : '')
    expect(url.origin + url.pathname).toBe('https://slack.com/openid/connect/authorize')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code', scope: 'openid', client_id: '0000000000.0000000001', state: 's'.repeat(43), nonce: NONCE, team: 'T0TEST0001',
      redirect_uri: 'https://inhouse.example.com/api/slack/link/callback',
    })
  })
  it('names the person the code proves, and never sends the bot token with it', async () => {
    const { w, r } = await finish()
    expect(r).toEqual({ ok: true, value: { teamId: 'T0TEST0001', person: { userId: 'U0TESTADA1', name: 'Ada', kind: 'member' } } })
    expect(JSON.stringify(r)).not.toContain(BOT_TOKEN)
    expect(code(await w.ask('linkFinish', { code: 'code-1', nonce: NONCE }))).not.toBe('ok')
  })
  it('refuses a code made for another sign-in, app, issuer or time', async () => {
    expect(code((await finish({}, 'U0TESTADA1', 'x'.repeat(43))).r)).toBe('state_invalid')
    expect(code((await finish({ aud: '0000000000.0000000002' })).r)).toBe('state_invalid')
    expect(code((await finish({ iss: 'https://evil.example.com' })).r)).toBe('state_invalid')
    expect(code((await finish({ exp: NOW / 1000 })).r)).toBe('state_invalid')
  })
  it('refuses another workspace, and says when the person is a guest', async () => {
    expect(code((await finish({}, 'U0TESTOUT1')).r)).toBe('workspace_mismatch')
    expect((await finish({}, 'U0TESTGST1')).r).toMatchObject({ ok: true, value: { person: { kind: 'guest' } } })
  })
})

describe('messages', () => {
  const at = { channelId: 'C0TEST0001', threadTs: '1763800000.000100' }
  it('posts into the thread, edits in place and takes it away', async () => {
    const w = world()
    const r = await w.ask('post', { ...at, text: 'Working on it', blocks: [{ type: 'divider' }] })
    const ts = r.ok ? r.value.ts : ''
    expect(w.slack.messages).toEqual([{ channel: 'C0TEST0001', ts, thread_ts: at.threadTs, user: 'U0TESTBOT1', text: 'Working on it', blocks: [{ type: 'divider' }] }])
    expect(await w.ask('edit', { channelId: at.channelId, ts, text: 'Done', blocks: [] })).toEqual({ ok: true, value: {} })
    expect(w.slack.messages[0]!.text).toBe('Done')
    expect(await w.ask('remove', { channelId: at.channelId, ts })).toEqual({ ok: true, value: {} })
    expect(w.slack.messages).toEqual([])
    expect(w.slack.violations).toEqual([])
  })
  it('whispers to one person', async () => {
    const w = world()
    await w.ask('whisper', { ...at, userId: 'U0TESTADA1', text: 'Link Slack', blocks: [] })
    expect(w.slack.whispers).toEqual([{ channel: 'C0TEST0001', user: 'U0TESTADA1', thread_ts: at.threadTs, text: 'Link Slack', blocks: [] }])
    expect([w.slack.messages, w.slack.violations]).toEqual([[], []])
  })
  it('tells a refusal, a limit and a lost answer apart', async () => {
    const w = world()
    expect(code(await w.ask('post', { channelId: 'C0TEST0005', text: 'x', blocks: [] }))).toBe('connect_refused')
    w.slack.rateLimitNext.add('chat.postMessage')
    expect(await w.ask('post', { ...at, text: 'x', blocks: [] })).toMatchObject({ ok: false, error: { code: 'rate_limited', retryAfterMs: 7000 } })
    w.slack.loseAnswer.add('chat.postMessage')
    expect(code(await w.ask('post', { ...at, text: 'x', blocks: [] }))).toBe('upstream_unavailable')
    w.slack.failNext.set('auth.test', 'token_revoked')
    expect(code(await w.ask('whoami', {}))).toBe('credentials_rejected')
  })
  it('reads the thread before a message, oldest first', async () => {
    const w = world()
    for (const [ts, text] of [['1.000001', 'first'], ['1.000002', 'second'], ['1.000003', 'the ask']] as const) {
      w.slack.messages.push({ channel: 'C0TEST0001', ts, thread_ts: '1.000001', user: 'U0TESTBEN1', text })
    }
    const r = await w.ask('thread', { channelId: 'C0TEST0001', threadTs: '1.000001', beforeTs: '1.000003' })
    expect(r.ok && r.value.messages.map(m => m.text)).toEqual(['first', 'second'])
  })
  it('gives the last messages of a long thread, not its first', async () => {
    const w = world()
    for (let i = 1; i <= 120; i++) w.slack.messages.push({ channel: 'C0TEST0001', ts: `1.${String(i).padStart(6, '0')}`, thread_ts: '1.000001', user: 'U0TESTBEN1', text: `m${i}` })
    const r = await w.ask('thread', { channelId: 'C0TEST0001', threadTs: '1.000001', beforeTs: '1.000120' })
    expect(r.ok && r.value.messages.map(m => m.text)).toEqual(Array.from({ length: 30 }, (_, i) => `m${i + 90}`))
  })
  it('says it is cut when the thread is too long to read up to the message, after a bounded number of calls', async () => {
    const w = world()
    for (let i = 1; i <= 600; i++) w.slack.messages.push({ channel: 'C0TEST0001', ts: `1.${String(i).padStart(6, '0')}`, thread_ts: '1.000001', user: 'U0TESTBEN1', text: `m${i}` })
    const r = await w.ask('thread', { channelId: 'C0TEST0001', threadTs: '1.000001', beforeTs: '1.000600' })
    expect(r).toMatchObject({ ok: true, value: { cut: true } })
    expect(w.slack.requests.filter(q => q.method === 'conversations.replies')).toHaveLength(10)
    expect(await w.ask('thread', { channelId: 'C0TEST0001', threadTs: '1.000001', beforeTs: '1.000120' })).toMatchObject({ ok: true, value: { cut: false } })
  })
  it('joins a public channel', async () => {
    const w = world()
    expect(await w.ask('join', { channelId: 'C0TEST0005' })).toMatchObject({ ok: true, value: { id: 'C0TEST0005', isMember: true } })
    expect(code(await w.ask('join', { channelId: 'C0TEST0006' }))).not.toBe('ok')
  })
})

describe('files', () => {
  const bytes = new TextEncoder().encode('sku,units\nTEE-1,4').buffer as ArrayBuffer
  it('puts a file in the thread and reads one back', async () => {
    const w = world()
    const sent = await w.ask('sendFile', { channelId: 'C0TEST0001', threadTs: '1.000001', name: 'stock.csv', bytes })
    const fileId = sent.ok ? sent.value.fileId : ''
    expect(w.slack.files.get(fileId)).toMatchObject({ name: 'stock.csv', sharedIn: { channel: 'C0TEST0001', thread_ts: '1.000001' } })
    const got = await w.ask('readFile', { fileId, maxBytes: 1000 })
    expect(got.ok && new TextDecoder().decode(got.value.bytes)).toBe('sku,units\nTEE-1,4')
    expect(code(await w.ask('readFile', { fileId, maxBytes: 5 }))).toBe('result_too_large')
  })
  it('names the files a thread message shared', async () => {
    const w = world()
    await w.ask('sendFile', { channelId: 'C0TEST0001', threadTs: '1.000001', name: 'stock.csv', bytes })
    const r = await w.ask('thread', { channelId: 'C0TEST0001', threadTs: '1.000001', beforeTs: '1764000000.000000' })
    expect(r.ok && r.value.messages).toContainEqual(expect.objectContaining({ files: ['stock.csv'] }))
  })
  it('stops at the limit even when Slack understates the size', async () => {
    const upstream = async (req: Request) => (new URL(req.url).host === 'files.slack.com' ? new Response('0123456789')
      : Response.json({ ok: true, file: { name: 'a.txt', size: 1, url_private_download: 'https://files.slack.com/files-pri/F0TEST0001' } }))
    const r = await slackBot({ env: ENV, upstream, nowMs: () => NOW }, { do: 'readFile', fileId: 'F0TEST0001', maxBytes: 5 })
    expect(code(r)).toBe('result_too_large')
  })
  it('gives up on a file whose bytes stop coming', async () => {
    vi.useFakeTimers()
    try {
      const upstream = async (req: Request) => (new URL(req.url).host !== 'files.slack.com' ? Response.json({ ok: true, file: { name: 'a.txt', size: 1, url_private_download: 'https://files.slack.com/files-pri/F0TEST0001' } })
        : new Response(new ReadableStream({ start(s) { req.signal.addEventListener('abort', () => s.error(new Error('aborted'))) } })))
      const r = slackBot({ env: ENV, upstream, nowMs: () => NOW }, { do: 'readFile', fileId: 'F0TEST0001', maxBytes: 5 })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(code(await r)).toBe('upstream_unavailable')
    } finally {
      vi.useRealTimers()
    }
  })
  it('an answer that is neither yes nor no is unclear, never a refusal: the post may be up', async () => {
    const post = (answer: unknown) => slackBot({ env: ENV, upstream: async () => Response.json(answer), nowMs: () => NOW }, { do: 'post', channelId: 'C0TEST0001', text: 'x', blocks: [] })
    expect(code(await post({}))).toBe('upstream_unavailable')
    expect(code(await post({ ok: false, error: 'restricted_action' }))).toBe('upstream_rejected')
  })
  it('sends the bot token to no other host, and follows no redirect', async () => {
    const hosts: string[] = []
    const from = (url: string) => async (req: Request) => {
      hosts.push(new URL(req.url).host)
      return req.url.endsWith('/api/files.info') ? Response.json({ ok: true, file: { name: 'a.txt', size: 1, url_private_download: url } }) : new Response(null, { status: 302, headers: { Location: 'https://evil.example.com/' } })
    }
    const read = (url: string) => slackBot({ env: ENV, upstream: from(url), nowMs: () => NOW }, { do: 'readFile', fileId: 'F0TEST0001', maxBytes: 5 })
    // A plain no, as for any file that can't be read: a Google Drive file's address is elsewhere, and asking again won't change it.
    for (const url of ['https://docs.google.com/spreadsheets/d/1', 'https://evil.example.com/a', 'https://files.slack.com.evil.example.com/a']) expect(code(await read(url))).toBe('upstream_rejected')
    expect(code(await read('https://files.slack.com/a'))).toBe('upstream_rejected')
    expect(hosts).toEqual(['slack.com', 'slack.com', 'slack.com', 'slack.com', 'files.slack.com'])
  })
})
