// The fake Slack for Inhouse's own bot (hub/connectors/slack/bot.ts): the Web API methods it calls, the sign-in exchange
// and files.slack.com, over one invented workspace. The connection's fake (./server.ts) is apart: that one takes the
// brand's connection tokens and holds the four fixed parameters. The seam sends a request here when it carries the bot
// token, is the sign-in exchange, or is for files.slack.com. Deterministic: message times come from a counter. Bundled into
// the hub's TEST build only: relative imports and runtime globals, no npm package. Every id and name here is invented.
//
// A parameter Slack doesn't document for a method, or a message Slack would refuse (over 50 blocks), is a loud failure:
// kept in `violations` and answered with HTTP 500.
import { WEB_CHANNELS, type FakeChannel } from './channels.js'

export const BOT_TOKEN = 'xoxb-test-only-teammate-bot'
export const BOT_TEAM = 'T0TEST0001'
export const BOT_USER = 'U0TESTBOT1'
export const BOT_CLIENT_ID = '0000000000.0000000001'
export const BOT_CLIENT_SECRET = 'test-only-slack-client-secret-9f3b'
export const SLACK_FILES_HOST = 'files.slack.com'
const SIGN_IN = '/api/openid.connect.token'

export type FakeUser = { id: string; team_id: string; name: string; deleted: boolean; is_bot: boolean; is_restricted: boolean; is_ultra_restricted: boolean; is_stranger?: boolean; profile: { display_name: string } }
const whole = { team_id: BOT_TEAM, deleted: false, is_bot: false, is_restricted: false, is_ultra_restricted: false }
const user = (id: string, name: string, over: Partial<FakeUser> = {}): FakeUser => ({ id, name: name.toLowerCase(), profile: { display_name: name }, ...whole, ...over })

/** Two whole members, then one of each kind that must be refused. */
export const BOT_USERS: readonly FakeUser[] = [
  user('U0TESTADA1', 'Ada'),
  user('U0TESTBEN1', 'Ben'),
  user('U0TESTGST1', 'Gus', { is_restricted: true }),
  user('U0TESTGST2', 'Gia', { is_restricted: true, is_ultra_restricted: true }),
  user('U0TESTGON1', 'Leo', { deleted: true }),
  user('U0TESTAPP1', 'Otherbot', { is_bot: true }),
  user('U0TESTOUT1', 'Olga', { team_id: 'T0OTHER001', is_stranger: true }),
]

export type FakeMessage = { channel: string; ts: string; thread_ts?: string; user: string; text: string; blocks?: unknown[]; files?: { id: string; name: string }[] }
export type BotRequest = { method: string; params: Record<string, string> }

const PARAMS: Record<string, readonly string[]> = {
  'auth.test': [],
  'conversations.info': ['channel'],
  'conversations.list': ['types', 'exclude_archived', 'limit', 'cursor'],
  'conversations.join': ['channel'],
  'conversations.replies': ['channel', 'ts', 'latest', 'limit', 'cursor'],
  'users.info': ['user'],
  'chat.postMessage': ['channel', 'thread_ts', 'text', 'blocks', 'unfurl_links', 'unfurl_media', 'link_names', 'parse'],
  'chat.postEphemeral': ['channel', 'user', 'thread_ts', 'text', 'blocks', 'link_names', 'parse'],
  'chat.update': ['channel', 'ts', 'text', 'blocks', 'link_names', 'parse'],
  'chat.delete': ['channel', 'ts'],
  'views.open': ['trigger_id', 'view'],
  'files.info': ['file'],
  'files.getUploadURLExternal': ['filename', 'length'],
  'files.completeUploadExternal': ['files', 'channel_id', 'thread_ts'],
}

export class FakeSlackBot {
  channels = new Map<string, FakeChannel>(WEB_CHANNELS.map(c => [c.id, { ...c }]))
  users = new Map<string, FakeUser>(BOT_USERS.map(u => [u.id, { ...u, profile: { ...u.profile } }]))
  /** Everything standing in the workspace: what people wrote (tests add it) and what the bot posted, edited in place. */
  messages: FakeMessage[] = []
  /** Files the bot shared in a thread, as messages there; kept apart from `messages` so posts stay unchanged. */
  fileShares: FakeMessage[] = []
  whispers: { channel: string; user: string; thread_ts?: string; text: string; blocks: unknown[] }[] = []
  forms: { trigger_id: string; view: Record<string, unknown> }[] = []
  files = new Map<string, { name: string; mimetype: string; bytes: Uint8Array; sharedIn?: { channel: string; thread_ts: string } }>()
  /** Sign-in codes a person's browser came back with: used once each. `claims` overrides what the ID token says. */
  codes = new Map<string, { user: string; nonce: string; claims?: Record<string, unknown> }>()
  requests: BotRequest[] = []
  violations: string[] = []
  // ---- switches, each for the next call of that method ----
  failNext = new Map<string, string>()
  /** The call is carried out, then its answer is lost. */
  loseAnswer = new Set<string>()
  rateLimitNext = new Set<string>()
  #n = 0

  takes(req: Request): boolean {
    const url = new URL(req.url)
    return url.host === SLACK_FILES_HOST || (url.host === 'slack.com' && (url.pathname === SIGN_IN || req.headers.get('Authorization') === `Bearer ${BOT_TOKEN}`))
  }

  /** Later than any message a test writes: as in Slack, an answer comes after what it answers. */
  nextTs(): string {
    return `1763999999.${String(++this.#n).padStart(6, '0')}`
  }

  fetch = async (req: Request): Promise<Response> => {
    const url = new URL(req.url)
    if (url.host === SLACK_FILES_HOST) return this.#file(url, req)
    const method = url.pathname.replace('/api/', '')
    const params = Object.fromEntries(new URLSearchParams(new TextDecoder().decode(await req.arrayBuffer())))
    this.requests.push({ method, params })
    if (this.rateLimitNext.delete(method)) return json({ ok: false, error: 'ratelimited' }, 429, { 'Retry-After': '7' })
    const failure = this.failNext.get(method)
    if (failure !== undefined) {
      this.failNext.delete(method)
      return json({ ok: false, error: failure })
    }
    const answer = method === 'openid.connect.token' ? this.#signIn(params) : this.#web(method, params)
    if (this.loseAnswer.delete(method)) throw new TypeError('fake: the answer was lost')
    return answer
  }

  #web(method: string, p: Record<string, string>): Response {
    const known = PARAMS[method]
    if (known === undefined) return new Response('no fake', { status: 599 })
    const extra = Object.keys(p).filter(k => !known.includes(k))
    if (extra.length > 0) return this.#violation(`${method}: ${extra.join(', ')}`)
    const blocks = p.blocks === undefined ? [] : (JSON.parse(p.blocks) as unknown[])
    if (blocks.length > 50) return this.#violation(`${method}: ${blocks.length} blocks`)
    const id = p.channel ?? p.channel_id
    const c = id === undefined ? undefined : this.channels.get(id) ?? (/^D/.test(id) ? { ...WEB_CHANNELS[0]!, id, name: 'dm' } : undefined)
    if (id !== undefined && c === undefined) return no('channel_not_found')
    if (c && /^(chat\.|files\.complete)/.test(method) && !c.is_member) return no('not_in_channel')
    switch (method) {
      case 'auth.test': return yes({ team_id: BOT_TEAM, user_id: BOT_USER })
      // The app asks for no private-channel scope, so Slack won't show it one.
      case 'conversations.info': return c!.is_private ? no('missing_scope') : yes({ channel: c })
      case 'conversations.list': {
        const all = [...this.channels.values()].filter(x => !x.is_private && !(p.exclude_archived === 'true' && x.is_archived))
        const start = Number((p.cursor ?? 'page_0').replace('page_', ''))
        const end = start + Number(p.limit)
        return yes({ channels: all.slice(start, end), response_metadata: { next_cursor: end < all.length ? `page_${end}` : '' } })
      }
      case 'conversations.join':
        if (c!.is_private) return no('method_not_supported_for_channel_type')
        if (c!.is_archived) return no('is_archived')
        c!.is_member = true
        return yes({ channel: c })
      case 'conversations.replies':
      {
        // As Slack does: the earliest first, a page at a time.
        const all = [...this.messages, ...this.fileShares].filter(m => m.channel === c!.id && (m.thread_ts ?? m.ts) === p.ts && Number(m.ts) < Number(p.latest))
          .sort((x, y) => Number(x.ts) - Number(y.ts))
        const start = Number((p.cursor ?? 'page_0').replace('page_', ''))
        const end = start + Number(p.limit)
        return yes({ messages: all.slice(start, end), response_metadata: { next_cursor: end < all.length ? `page_${end}` : '' } })
      }
      case 'users.info': {
        const u = this.users.get(p.user!)
        return u ? yes({ user: u }) : no('user_not_found')
      }
      case 'chat.postMessage': {
        const ts = this.nextTs()
        this.messages.push({ channel: c!.id, ts, ...(p.thread_ts ? { thread_ts: p.thread_ts } : {}), user: BOT_USER, text: p.text!, blocks })
        return yes({ channel: c!.id, ts })
      }
      case 'chat.postEphemeral':
        this.whispers.push({ channel: c!.id, user: p.user!, ...(p.thread_ts ? { thread_ts: p.thread_ts } : {}), text: p.text!, blocks })
        return yes({ message_ts: this.nextTs() })
      case 'chat.update':
      case 'chat.delete': {
        const at = this.messages.findIndex(m => m.channel === c!.id && m.ts === p.ts)
        if (at < 0) return no('message_not_found')
        if (this.messages[at]!.user !== BOT_USER) return no('cant_update_message')
        if (method === 'chat.delete') this.messages.splice(at, 1)
        else this.messages[at] = { ...this.messages[at]!, text: p.text!, blocks }
        return yes({ ts: p.ts })
      }
      case 'views.open':
        this.forms.push({ trigger_id: p.trigger_id!, view: JSON.parse(p.view!) as Record<string, unknown> })
        return yes({ view: { id: 'V0TEST0001' } })
      case 'files.info': {
        const f = this.files.get(p.file!)
        return f ? yes({ file: { id: p.file, name: f.name, mimetype: f.mimetype, size: f.bytes.byteLength, url_private_download: `https://${SLACK_FILES_HOST}/files-pri/${p.file}` } }) : no('file_not_found')
      }
      case 'files.getUploadURLExternal': {
        const file = `F0TEST${String(++this.#n).padStart(4, '0')}`
        this.files.set(file, { name: p.filename!, mimetype: 'application/octet-stream', bytes: new Uint8Array(Number(p.length)) })
        return yes({ upload_url: `https://${SLACK_FILES_HOST}/upload/v1/${file}`, file_id: file })
      }
      default: {
        const shared = JSON.parse(p.files!) as { id: string }[]
        for (const { id: file } of shared) {
          const f = this.files.get(file)
          if (!f) return no('file_not_found')
          f.sharedIn = { channel: c!.id, thread_ts: p.thread_ts! }
        }
        this.fileShares.push({
          channel: c!.id, ts: this.nextTs(), thread_ts: p.thread_ts!, user: BOT_USER, text: '',
          files: shared.map(({ id }) => ({ id, name: this.files.get(id)!.name })),
        })
        return yes({ files: shared })
      }
    }
  }

  async #file(url: URL, req: Request): Promise<Response> {
    const id = url.pathname.split('/').at(-1)!
    const f = this.files.get(id)
    this.requests.push({ method: `${req.method} ${url.pathname}`, params: {} })
    if (!f) return new Response('gone', { status: 404 })
    if (req.method === 'POST') {
      const bytes = new Uint8Array(await req.arrayBuffer())
      if (bytes.byteLength !== f.bytes.byteLength) return new Response('length', { status: 400 })
      f.bytes = bytes
      return new Response('OK')
    }
    // As Slack does without a valid token: its sign-in page's address, not an error.
    if (req.headers.get('Authorization') !== `Bearer ${BOT_TOKEN}`) return new Response(null, { status: 302, headers: { Location: 'https://slack.com/signin' } })
    return new Response(f.bytes as BodyInit, { headers: { 'Content-Type': f.mimetype } })
  }

  #signIn(p: Record<string, string>): Response {
    if (p.client_id !== BOT_CLIENT_ID || p.client_secret !== BOT_CLIENT_SECRET) return no('invalid_client_id')
    const c = this.codes.get(p.code ?? '')
    if (!c) return no('invalid_code')
    this.codes.delete(p.code!)
    const claims = {
      iss: 'https://slack.com', aud: BOT_CLIENT_ID, nonce: c.nonce, exp: 4_102_444_800,
      sub: c.user, 'https://slack.com/user_id': c.user, 'https://slack.com/team_id': this.users.get(c.user)?.team_id ?? BOT_TEAM, ...c.claims,
    }
    const part = (v: unknown) => btoa(JSON.stringify(v)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
    return yes({ access_token: 'xoxp-test-only', token_type: 'Bearer', id_token: `${part({ alg: 'RS256' })}.${part(claims)}.test` })
  }

  #violation(what: string): Response {
    this.violations.push(what)
    return json({ ok: false, error: 'fake_refused_parameters' }, 500)
  }
}

const yes = (body: Record<string, unknown>) => json({ ok: true, ...body })
const no = (error: string) => json({ ok: false, error })
function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
}
