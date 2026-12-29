// The teammate in Slack: every call Inhouse makes as its own bot, over the brand's teammate app (one per brand, apart from
// the Slack connection the agent searches with). The product's server asks through DeliveryGateway's `slackBot`; the bot
// token and the app's client secret never leave the hub, and no answer carries a Slack body.
//
// - The workspace is pinned (`SLACK_TEAM_ID`): `whoami` refuses a bot that is in another one, and only someone whose
//   sign-in names that workspace can be linked.
// - A person is a `member` only when Slack says so plainly: no guest, bot, deactivated or outside account.
// - A send that got no clear answer is `upstream_unavailable`; a caller that must not send twice keeps its own record.
// Docs read 2026-12-23, all under https://docs.slack.dev/: reference/methods/<method>, reference/objects/user-object,
// authentication/sign-in-with-slack, messaging/working-with-files.
import { z } from 'zod'
import type { HubResult, SlackBotAnswers, SlackBotAsks, SlackBotDo, SlackChannel, SlackPerson } from '../../index/contract.js'
import { err, ok } from '../../index/errors.js'
import { allowedUrl, jsonObject, type Upstream } from '../../oauth/http.js'
import { isAppOrigin } from '../../../shared/notify/bound.js'
import { callWeb, channelInfo, LIST_LIMIT, parseChannel, type WebMethod, type WebOutcome } from './web.js'

/** The hub's own values for the teammate's app: two plain vars and two optional card secrets. */
export type SlackBotEnv = Partial<Record<'SLACK_CLIENT_ID' | 'SLACK_TEAM_ID' | 'APP_ORIGIN' | 'SLACK_CLIENT_SECRET' | 'SLACK_BOT_TOKEN', string>>

const ConfigSchema = z.object({
  SLACK_CLIENT_ID: z.string().regex(/^\d{5,20}\.\d{5,20}$/),
  SLACK_TEAM_ID: z.string().regex(/^T[A-Z0-9]{2,20}$/),
  SLACK_CLIENT_SECRET: z.string().min(16).max(256),
  SLACK_BOT_TOKEN: z.string().regex(/^xoxb-[A-Za-z0-9-]{8,250}$/),
  APP_ORIGIN: z.string().refine(isAppOrigin),
})
type Config = z.infer<typeof ConfigSchema>

/** Where Slack sends the browser back (server/routes.ts, route 186), as the app's manifest lists it. */
export const LINK_RETURN_PATH = '/api/slack/link/callback'
export const FILES_HOST = 'files.slack.com'
const FILE_TIMEOUT_MS = 60_000
const THREAD_MAX = 30
const THREAD_PAGE = 50
const THREAD_PAGES_MAX = 10

const channelId = z.string().regex(/^[CD][A-Z0-9]{2,20}$/)
const publicChannelId = z.string().regex(/^C[A-Z0-9]{2,20}$/)
const userId = z.string().regex(/^[UW][A-Z0-9]{2,20}$/)
const ts = z.string().regex(/^\d{1,12}\.\d{1,8}$/)
const text = z.string().min(1).max(4000)
const blocks = z.array(z.record(z.string(), z.unknown())).max(50)
const opaque = z.string().regex(/^[A-Za-z0-9_-]{22,128}$/)

const ASKS = {
  whoami: z.object({}),
  channels: z.object({ cursor: z.string().max(500).optional() }),
  channel: z.object({ channelId: publicChannelId }),
  join: z.object({ channelId: publicChannelId }),
  person: z.object({ userId }),
  post: z.object({ channelId, threadTs: ts.optional(), text, blocks }),
  whisper: z.object({ channelId, userId, threadTs: ts.optional(), text, blocks }),
  edit: z.object({ channelId, ts, text, blocks }),
  remove: z.object({ channelId, ts }),
  form: z.object({ triggerId: z.string().min(1).max(200), view: z.record(z.string(), z.unknown()) }),
  thread: z.object({ channelId, threadTs: ts, beforeTs: ts }),
  sendFile: z.object({ channelId, threadTs: ts, name: z.string().min(1).max(255), bytes: z.instanceof(ArrayBuffer) }),
  readFile: z.object({ fileId: z.string().regex(/^F[A-Z0-9]{2,20}$/), maxBytes: z.number().int().min(1).max(50 * 1024 * 1024) }),
  linkStart: z.object({ state: opaque, nonce: opaque }),
  linkFinish: z.object({ code: z.string().min(1).max(512), nonce: opaque }),
} satisfies { [K in SlackBotDo]: z.ZodType }

/** Slack's own cap on a button's value. */
const BUTTON_VALUE_MAX = 2000

export type BotDeps = { env: SlackBotEnv; upstream: Upstream; nowMs: () => number }
type Ctx = { config: Config; upstream: Upstream; nowMs: () => number; call(method: WebMethod, params: Record<string, string | undefined>): Promise<HubResult<Record<string, unknown>>> }

const refusedOutcome = (o: Exclude<WebOutcome, { kind: 'ok' }>): HubResult<never> =>
  o.kind === 'unauthorized' ? err('credentials_rejected') : err(o.code, o.detail, o.retryAfterMs)

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
/** What a message's buttons stand for, so the product can tell which of its own messages this is. */
const buttonValues = (blocks: unknown): string[] => (Array.isArray(blocks) ? blocks.filter(isObject) : [])
  .flatMap(b => (b.type === 'actions' && Array.isArray(b.elements) ? b.elements.filter(isObject) : []))
  .flatMap(e => { const v = str(e.value); return v === null || v.length > BUTTON_VALUE_MAX ? [] : [v] })
  .slice(0, 10)

/** One call as the bot. `not_configured` until the brand's app has all of its values, so half a setup never half works. */
export async function slackBot<K extends SlackBotDo>(deps: BotDeps, call: { do: K } & SlackBotAsks[K]): Promise<HubResult<SlackBotAnswers[K]>> {
  if (!isObject(call) || typeof call.do !== 'string' || !Object.hasOwn(ASKS, call.do)) return err('invalid_args', 'do')
  const { do: what, ...rest } = call
  const args = ASKS[what].strict().safeParse(rest)
  if (!args.success) return err('invalid_args', args.error.issues[0]?.path.join('.') || 'args')
  const parsed = ConfigSchema.safeParse(deps.env)
  if (!parsed.success) return err('not_configured', 'slack')
  const config = parsed.data
  const ctx: Ctx = {
    config, upstream: deps.upstream, nowMs: deps.nowMs,
    async call(method, params) {
      const sent = Object.fromEntries(Object.entries(params).filter((p): p is [string, string] => p[1] !== undefined))
      const out = await callWeb(deps.upstream, `Bearer ${config.SLACK_BOT_TOKEN}`, method, sent)
      return out.kind === 'ok' ? ok(out.body) : refusedOutcome(out)
    },
  }
  const run = DO[what] as (c: Ctx, a: unknown) => Promise<HubResult<SlackBotAnswers[K]>>
  return run(ctx, args.data)
}

/** Whatever Slack leaves out counts against the person: only a plain, whole account of the pinned workspace is a member. */
function personOf(raw: unknown, wanted: string, teamId: string): SlackPerson | null {
  if (!isObject(raw) || raw.id !== wanted) return null
  const profile = isObject(raw.profile) ? raw.profile : {}
  const name = str(profile.display_name) ?? str(profile.real_name) ?? str(raw.real_name) ?? str(raw.name) ?? wanted
  const kind = raw.is_bot !== false || wanted === 'USLACKBOT' ? 'bot'
    : raw.deleted !== false ? 'gone'
      : raw.team_id !== teamId || raw.is_stranger === true || raw.is_external === true ? 'outside'
        : raw.is_restricted !== false || raw.is_ultra_restricted !== false ? 'guest' : 'member'
  return { userId: wanted, name: name.slice(0, 80), kind }
}

async function person(c: Ctx, id: string): Promise<HubResult<SlackPerson>> {
  const r = await c.call('users.info', { user: id })
  if (!r.ok) return r
  const p = personOf(r.value.user, id, c.config.SLACK_TEAM_ID)
  return p === null ? err('upstream_malformed') : ok(p)
}

async function channel(c: Ctx, id: string): Promise<HubResult<SlackChannel>> {
  const r = await channelInfo(c.upstream, `Bearer ${c.config.SLACK_BOT_TOKEN}`, id)
  return r.kind === 'channel' ? ok(r.channel) : refusedOutcome(r)
}

/** Fixed on every message: Slack never unfurls a link in what Inhouse says, nor turns a name into a mention. */
const PLAIN = { unfurl_links: 'false', unfurl_media: 'false', link_names: 'false', parse: 'none' }

type Do = { [K in SlackBotDo]: (c: Ctx, a: z.infer<(typeof ASKS)[K]>) => Promise<HubResult<SlackBotAnswers[K]>> }
const DO: Do = {
  async whoami(c) {
    const r = await c.call('auth.test', {})
    if (!r.ok) return r
    const [team, user] = [str(r.value.team_id), str(r.value.user_id)]
    if (team === null || user === null) return err('upstream_malformed')
    return team === c.config.SLACK_TEAM_ID ? ok({ teamId: team, userId: user, origin: c.config.APP_ORIGIN }) : err('workspace_mismatch')
  },
  async channels(c, a) {
    const r = await c.call('conversations.list', { types: 'public_channel', exclude_archived: 'true', limit: String(LIST_LIMIT), cursor: a.cursor })
    if (!r.ok) return r
    if (!Array.isArray(r.value.channels)) return err('upstream_malformed')
    const meta = isObject(r.value.response_metadata) ? r.value.response_metadata : {}
    return ok({ channels: r.value.channels.map(parseChannel).filter(x => x !== null), nextCursor: str(meta.next_cursor) })
  },
  channel: (c, a) => channel(c, a.channelId),
  async join(c, a) {
    const r = await c.call('conversations.join', { channel: a.channelId })
    return r.ok ? channel(c, a.channelId) : r
  },
  person: (c, a) => person(c, a.userId),
  async post(c, a) {
    const r = await c.call('chat.postMessage', { channel: a.channelId, thread_ts: a.threadTs, text: a.text, blocks: JSON.stringify(a.blocks), ...PLAIN })
    if (!r.ok) return r
    const at = str(r.value.ts)
    return at === null ? err('upstream_malformed') : ok({ ts: at })
  },
  async whisper(c, a) {
    const { unfurl_links: _l, unfurl_media: _m, ...plain } = PLAIN
    const r = await c.call('chat.postEphemeral', { channel: a.channelId, user: a.userId, thread_ts: a.threadTs, text: a.text, blocks: JSON.stringify(a.blocks), ...plain })
    return r.ok ? ok({}) : r
  },
  async edit(c, a) {
    const { unfurl_links: _l, unfurl_media: _m, ...plain } = PLAIN
    const r = await c.call('chat.update', { channel: a.channelId, ts: a.ts, text: a.text, blocks: JSON.stringify(a.blocks), ...plain })
    return r.ok ? ok({}) : r
  },
  async remove(c, a) {
    const r = await c.call('chat.delete', { channel: a.channelId, ts: a.ts })
    return r.ok ? ok({}) : r
  },
  async form(c, a) {
    const r = await c.call('views.open', { trigger_id: a.triggerId, view: JSON.stringify(a.view) })
    return r.ok ? ok({}) : r
  },
  async thread(c, a) {
    // Slack gives a thread's earliest messages first, so its last ones are at the end of its last page. A thread with
    // more pages than we read is answered `cut`: what we hold stops short of `beforeTs`.
    const messages = new Map<string, SlackBotAnswers['thread']['messages'][number]>()
    let cursor: string | undefined
    for (let page = 0; page < THREAD_PAGES_MAX; page++) {
      const r = await c.call('conversations.replies', { channel: a.channelId, ts: a.threadTs, latest: a.beforeTs, limit: String(THREAD_PAGE), cursor })
      if (!r.ok) return r
      if (!Array.isArray(r.value.messages)) return err('upstream_malformed')
      for (const m of r.value.messages.filter(isObject)) {
        const at = str(m.ts)
        const files = Array.isArray(m.files) ? m.files.filter(isObject).flatMap(f => { const name = str(f.name) ?? str(f.title); return name === null ? [] : [name.slice(0, 255)] }).slice(0, 20) : []
        const values = buttonValues(m.blocks)
        if (at !== null && Number(at) < Number(a.beforeTs)) messages.set(at, { userId: str(m.user), text: typeof m.text === 'string' ? m.text : '', ts: at, ...(files.length > 0 ? { files } : {}), ...(values.length > 0 ? { values } : {}) })
      }
      cursor = (isObject(r.value.response_metadata) ? str(r.value.response_metadata.next_cursor) : null) ?? undefined
      if (cursor === undefined) break
    }
    return ok({ messages: [...messages.values()].sort((x, y) => Number(x.ts) - Number(y.ts)).slice(-THREAD_MAX), cut: cursor !== undefined })
  },
  async sendFile(c, a) {
    const slot = await c.call('files.getUploadURLExternal', { filename: a.name, length: String(a.bytes.byteLength) })
    if (!slot.ok) return slot
    const [url, fileId] = [str(slot.value.upload_url), str(slot.value.file_id)]
    if (url === null || fileId === null) return err('upstream_malformed')
    const put = await fileRequest(c, url, { method: 'POST', body: a.bytes }, async res => ok(await res.body?.cancel()))
    if (!put.ok) return put
    const done = await c.call('files.completeUploadExternal', { files: JSON.stringify([{ id: fileId, title: a.name }]), channel_id: a.channelId, thread_ts: a.threadTs })
    return done.ok ? ok({ fileId }) : done
  },
  async readFile(c, a) {
    // The address comes from Slack's own answer about the id, never from the message that named the file.
    const info = await c.call('files.info', { file: a.fileId })
    if (!info.ok) return info
    const f = info.value.file
    if (!isObject(f)) return err('upstream_malformed')
    const [url, name] = [str(f.url_private_download) ?? str(f.url_private), str(f.name)]
    // One kept elsewhere, as a Google Drive file is, has an address of its own, where the bot never goes.
    if (url === null || name === null || allowedUrl(url, [FILES_HOST]) === null) return err('upstream_rejected', 'file')
    if (typeof f.size === 'number' && f.size > a.maxBytes) return err('result_too_large')
    const bytes = await fileRequest(c, url, { method: 'GET', headers: { Authorization: `Bearer ${c.config.SLACK_BOT_TOKEN}` } }, res => readUpTo(res, a.maxBytes))
    if (!bytes.ok) return bytes
    return ok({ name: name.slice(0, 255), type: (str(f.mimetype) ?? 'application/octet-stream').slice(0, 120), bytes: bytes.value })
  },
  async linkStart(c, a) {
    const q = new URLSearchParams({
      response_type: 'code', scope: 'openid', client_id: c.config.SLACK_CLIENT_ID, state: a.state, nonce: a.nonce,
      team: c.config.SLACK_TEAM_ID, redirect_uri: `${c.config.APP_ORIGIN}${LINK_RETURN_PATH}`,
    })
    return ok({ url: `https://slack.com/openid/connect/authorize?${q}` })
  },
  async linkFinish(c, a) {
    const out = await callWeb(c.upstream, null, 'openid.connect.token', {
      code: a.code, client_id: c.config.SLACK_CLIENT_ID, client_secret: c.config.SLACK_CLIENT_SECRET, redirect_uri: `${c.config.APP_ORIGIN}${LINK_RETURN_PATH}`,
    })
    if (out.kind !== 'ok') return refusedOutcome(out)
    const claims = idClaims(out.body.id_token)
    if (claims === null) return err('upstream_malformed')
    if (claims.iss !== 'https://slack.com' || claims.aud !== c.config.SLACK_CLIENT_ID || claims.nonce !== a.nonce
      || typeof claims.exp !== 'number' || claims.exp * 1000 <= c.nowMs()) return err('state_invalid')
    if (claims['https://slack.com/team_id'] !== c.config.SLACK_TEAM_ID) return err('workspace_mismatch')
    const id = userId.safeParse(claims['https://slack.com/user_id'])
    if (!id.success) return err('upstream_malformed')
    const who = await person(c, id.data)
    return who.ok ? ok({ teamId: c.config.SLACK_TEAM_ID, person: who.value }) : who
  },
}

/**
 * The ID token's claims. Its signature isn't checked: it came straight from Slack's token endpoint over TLS, in answer to
 * the app's own secret, which OpenID Connect Core 3.1.3.7 (step 6) allows in its place.
 */
function idClaims(token: unknown): Record<string, unknown> | null {
  const body = typeof token === 'string' ? token.split('.')[1] : undefined
  if (body === undefined) return null
  try {
    return jsonObject(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(atob(body.replaceAll('-', '+').replaceAll('_', '/')), ch => ch.charCodeAt(0))))
  } catch {
    return null
  }
}

/** One request to Slack's file host, never redirected anywhere else. The time limit covers `read`, the answer's body, too. */
async function fileRequest<T>(c: Ctx, url: string, init: { method: 'GET' | 'POST'; headers?: Record<string, string>; body?: ArrayBuffer }, read: (res: Response) => Promise<HubResult<T>>): Promise<HubResult<T>> {
  const at = allowedUrl(url, [FILES_HOST])
  if (at === null) return err('upstream_malformed')
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), FILE_TIMEOUT_MS)
  try {
    const res = await c.upstream(new Request(at.toString(), { method: init.method, headers: init.headers, body: init.body, redirect: 'manual', signal: stop.signal }))
    if (res.status === 200) return await read(res)
    await res.body?.cancel()
    return err(res.status === 429 ? 'rate_limited' : res.status >= 500 ? 'upstream_unavailable' : 'upstream_rejected')
  } catch {
    return err('upstream_unavailable')
  } finally {
    clearTimeout(timer)
  }
}

async function readUpTo(res: Response, max: number): Promise<HubResult<ArrayBuffer>> {
  const parts: ArrayBuffer[] = []
  let size = 0
  try {
    for await (const chunk of (res.body ?? new Blob([]).stream()) as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength
      // Leaving the loop cancels the stream.
      if (size > max) return err('result_too_large')
      parts.push(chunk.slice().buffer)
    }
  } catch {
    return err('upstream_unavailable')
  }
  return ok(await new Blob(parts).arrayBuffer())
}
