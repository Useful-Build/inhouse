// The Slack tests' world (server/slack/*.test.ts): the hub's own bot code over the fake Slack, the real webhook table and D1.
// Never imported by the Worker.
import { env } from 'cloudflare:workers'
import { BOT_TEAM, FakeSlackBot } from '../../test/upstreams/slack/bot.ts'
import { hubDelivery } from '../../test/upstreams/slack/hub-bot.ts'
import type { SubmitTurn } from '../do/brand-agent/ports.ts'
import { accessMatrix } from '../access-matrix.ts'
import { ctx, person, personPrincipal } from '../db/test-support.ts'
import { openStores } from '../db/stores.ts'
import { webhookRoutes } from '../routes.ts'
import { serveWebhook } from '../webhooks/serve.ts'
import type { WebhookContext } from '../webhooks/serve.ts'
import type { SlackRouteCtx } from './routes.ts'
import { othersRead } from './shared.ts'
import { signSlackBody } from './signature.ts'

export const SECRET = 'test-only-slack-signing-secret'
export const ORIGIN = 'https://inhouse.example.com'
const enc = new TextEncoder()
let n = 0
const uniq = () => `${++n}-${crypto.randomUUID().slice(0, 8)}`

export const stores = openStores(env)
export const idPerson = (p: ReturnType<typeof personPrincipal>) => (p as { memberId: string }).memberId

/** The BrandAgent as the Slack code sees it: it takes turns, or refuses the next one, and says which question a chat waits on. */
export class FakeAgent {
  turns: SubmitTurn[] = []
  refuseNext: string | null = null
  /** Fixes sent to it, and whether each task was known then as one others read. */
  fixes: SubmitTurn[] = []
  sharedAtSubmit: boolean[] = []
  waiting: Record<string, string> = {}
  resumed: string[] = []
  /** When each answer handed on was given, and how many hand-overs fail first. */
  answeredAt: number[] = []
  unreachable = 0
  /** The task was stopped since the answer was written: its wait is given up when the answer comes. */
  stopped = false
  /** The tasks an answer asked for, and the cards it said changed. */
  poked: unknown[] = []
  changed: string[] = []
  poke = async (t: unknown) => void this.poked.push(t)
  actionChanged = async (id: string) => void this.changed.push(id)
  submitTurn = async (t: SubmitTurn) => {
    const reason = this.refuseNext
    this.refuseNext = null
    if (reason !== null) return { refused: { code: 'conflict', reason } }
    this.turns.push(t)
    const id = `t_${t.chatId.slice(-22)}`
    return { runId: id.replace('t_', 'r_'), turnId: id, messageId: `${id}.u`, position: 'starting' }
  }
  submitFix = async (t: SubmitTurn) => {
    const sent = await this.submitTurn(t)
    if ('refused' in sent) return sent
    this.turns.pop()
    this.fixes.push(t)
    this.sharedAtSubmit.push(await othersRead(env.DB, t.chatId))
    return sent
  }
  getPause = async () => ({ paused: false })
  busyChats = async (ids: string[]) => ids.filter(id => this.fixes.some(f => f.chatId === id))
  /** The lists the open tabs were told to read again. */
  told: (readonly string[])[] = []
  listsChanged = async (lists: readonly string[]) => void this.told.push(lists)
  questionWaits = async (ids: string[]) => Object.fromEntries(ids.map(id => [id, this.waiting[id] ?? null]))
  questionResume = async (chatId: string, questionId: string, answeredAtMs: number) => {
    this.answeredAt.push(answeredAtMs)
    if (this.unreachable-- > 0) throw new Error('the object could not be reached')
    delete this.waiting[chatId]
    if (this.stopped) return { refused: { code: 'not_found' } }
    this.resumed.push(questionId)
    return { runId: 'r_x', turnId: 't_x', messageId: 't_x.u', position: 'starting' }
  }
}

export function slackWorld() {
  const agent = new FakeAgent()
  const BRAND_AGENT = { idFromName: () => 'brand', get: () => agent, getByName: () => agent } as unknown as Env['BRAND_AGENT']
  const slack = new FakeSlackBot()
  const HUB_DELIVERY = hubDelivery(slack, ORIGIN)
  const hookEnv: WebhookContext['env'] = { ...env, SLACK_SIGNING_SECRET: SECRET, HUB_DELIVERY, BRAND_AGENT }
  const after: Promise<unknown>[] = []

  /** A request as Slack sends it, then everything it left for after the answer. */
  async function deliver(path: 'events' | 'actions', raw: string, o: { secret?: string; ageS?: number; send?: string; headers?: Record<string, string>; env?: Partial<WebhookContext['env']> } = {}): Promise<Response> {
    const timestamp = String(Math.floor(Date.now() / 1000) - (o.ageS ?? 0))
    const headers = { 'X-Slack-Request-Timestamp': timestamp, 'X-Slack-Signature': await signSlackBody(enc.encode(raw), timestamp, o.secret ?? SECRET), ...o.headers }
    const request = new Request(`${ORIGIN}/api/webhooks/slack/${path}`, { method: 'POST', headers, body: o.send ?? raw })
    const res = (await serveWebhook(webhookRoutes, accessMatrix, request, { ...hookEnv, ...o.env }, `req-${uniq()}`, { waitUntil: p => void after.push(p) }))!
    await Promise.all(after.splice(0))
    return res
  }

  /** What Slack sends when someone writes to Inhouse. A tag in a channel by default; `D…` channels are DMs. */
  function message(over: { user?: string; channel?: string; ts?: string; text?: string; type?: string; body?: Record<string, unknown> } & Record<string, unknown> = {}): string {
    const { body, ...event } = over
    const channel = event.channel ?? 'C0TEST0001'
    return JSON.stringify({
      type: 'event_callback', team_id: BOT_TEAM, event_id: `Ev${uniq()}`, ...body,
      event: {
        // The channel the tests pick is C0TEST0001; anywhere else the bot isn't in, so only the mention comes.
        ...(channel.startsWith('D') ? { type: 'message', channel_type: 'im' } : channel === 'C0TEST0001' ? { type: 'message', channel_type: 'channel' } : { type: 'app_mention' }),
        user: 'U0TESTADA1', channel, ts: slack.nextTs(), text: '<@U0TESTBOT1> how many tees are left?', ...event,
      },
    })
  }

  const as = async (role: 'member' | 'admin') => personPrincipal(await person(stores, { email: `${role}-${uniq()}@example.test`, subject: uniq(), role }), role)
  /** A signed-in request to one of routes 182 to 187. */
  const asked = (p: ReturnType<typeof personPrincipal>, init: Parameters<typeof ctx>[2]) => ({ ...ctx(stores, p, { nowMs: Date.now(), ...init }).c, env: { HUB_DELIVERY, SLACK_SIGNING_SECRET: SECRET } }) as SlackRouteCtx

  return { slack, agent, deliver, message, as, asked, env: hookEnv }
}

/** Slack's tables and nothing else, emptied. */
export async function resetSlack(): Promise<void> {
  await env.DB.batch(['slack_posts', 'slack_threads', 'slack_settings', 'slack_channels', 'slack_links', 'slack_link_starts', 'slack_inbox'].map(t => env.DB.prepare(`DELETE FROM ${t}`)))
}
