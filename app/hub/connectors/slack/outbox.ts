// Outbox Slack channel post: reuses `postToSlack` (connectors/slack/post.ts) so every Slack post
// keeps the same channel id check, bounds, single escape, and fixed parameters (`unfurl_links=false`, `unfurl_media=false`).
// The account is the Slack connection the action was approved on (`mcp:<slug>`, ConnectGateway.listAccounts' `slack`
// row); any other connection is refused. Checks paused, state, connectedAtMs and channel eligibility before sending,
// re-checks them after the awaited channel check, and hands `expect` to the SignIn, which re-reads the record
// synchronously right before `chat.postMessage` (after its own token gate and channel re-check). Every SignIn answer is read as plain data
// and released (`settledAnswer`, shared/rpc-answer.ts), so no answer that carries a disposer is ever passed on.
import { z } from 'zod'
import type { AccountStatus, HubErrorCode, HubResult, WriteResult } from '../../index/contract'
import { hubError } from '../../index/errors'
import { boundNotice, TEXT_MAX, TITLE_MAX } from '../../../shared/notify/bound'
import type { SlackChannel } from './contract'
import { postToSlack, type SlackPostStub } from './post'
import { POSTABLE_CHANNEL, refusalFor } from './web'
import { settledAnswer } from '../../../shared/rpc-answer'
import { CONNECTION_ACCOUNT_ID } from '../../index/schemas'
import { log } from '../../index/log'

export const DEFAULT_OUTBOX_SLACK_TITLE = 'Inhouse'

export const SlackChannelPostArgsSchema = z.strictObject({
  channelId: z.string().regex(POSTABLE_CHANNEL),
  text: z.string().min(1).max(TEXT_MAX),
  title: z.string().min(1).max(TITLE_MAX).optional(),
  /** The morning summary's link to Today: set by the product's dispatcher, never by an action's own arguments. */
  link: z.strictObject({ kind: z.literal('today') }).optional(),
  /** The morning summary as Inhouse's own bot says it, with its buttons. The dispatcher's too; the bot checks it (bot.ts). */
  bot: z.strictObject({ text: z.string(), blocks: z.array(z.record(z.string(), z.unknown())) }).optional(),
})

export type SlackOutboxStub = SlackPostStub & {
  /** The connection's status when it is bound to Slack's endpoint, else null. */
  slackStatus(accountId: string): Promise<HubResult<AccountStatus | null>>
  slackChannelInfo(accountId: string, channelId: string): Promise<HubResult<SlackChannel>>
}

/** Says it as the brand's own bot. */
export type AsBot = (post: { channelId: string; text: string; blocks: Record<string, unknown>[] }) => Promise<HubResult<{ ts: string }>>

const writeErr = (code: HubErrorCode, sent: 'no' | 'unknown', detail?: string, retryAfterMs?: number): WriteResult => ({
  ok: false,
  error: hubError(code, detail, retryAfterMs),
  sent,
})

/** Errors from `postToSlack` where Slack definitively refused or the hub refused before `chat.postMessage`. */
const DEFINITE_SLACK_NO_SEND = new Set<HubErrorCode>([
  'invalid_args',
  'not_configured',
  'paused',
  'scope_mismatch',
  'key_unavailable',
  'credentials_rejected',
  'connect_refused',
  'connect_stale',
  'rate_limited',
  'upstream_rejected',
])

function checkSlackAccount(status: HubResult<AccountStatus | null>, expectedConnectedAtMs: number): WriteResult | null {
  if (!status.ok) return { ok: false, error: status.error, sent: 'no' }
  const s = status.value
  if (s === null) return writeErr('not_configured', 'no', 'slack')
  if (s.paused) return writeErr('paused', 'no')
  if (s.state === 'failed') return writeErr('credentials_rejected', 'no')
  if (s.state !== 'active') return writeErr('not_configured', 'no')
  if (s.connectedAt === null || s.connectedAt.ms !== expectedConnectedAtMs) {
    return writeErr('connect_stale', 'no', 'connectedAtMs')
  }
  return null
}

/**
 * Executes `slack.channel.post` through `postToSlack`.
 * Returns a safe ref (`#<channelName> (<ts>)`), the message's id and who posted it, never an upstream body.
 */
export async function postSlackOutboxAction(
  signIn: SlackOutboxStub,
  req: { accountId: string; expect: { connectedAtMs: number }; args: unknown },
  asBot: AsBot,
): Promise<WriteResult> {
  if (typeof req.accountId !== 'string' || !CONNECTION_ACCOUNT_ID.test(req.accountId)) return writeErr('invalid_args', 'no', 'accountId')
  const accountId = req.accountId
  const parsed = SlackChannelPostArgsSchema.safeParse(req.args)
  if (!parsed.success) return writeErr('invalid_args', 'no', parsed.error.issues[0]?.path.join('.') || 'args')

  const title = parsed.data.title ?? DEFAULT_OUTBOX_SLACK_TITLE
  const text = parsed.data.text
  const channelId = parsed.data.channelId

  // Pure bounds check first so a doomed post costs no SignIn or Slack call.
  const bounded = boundNotice({ title, text, format: 'report' }, { escape: false })
  if (!bounded.ok) return writeErr('invalid_args', 'no', bounded.reason)

  // Check account state before querying Slack.
  const before = checkSlackAccount(await settledAnswer(signIn.slackStatus(accountId)), req.expect.connectedAtMs)
  if (before) return before

  // Verify the channel is still public, unarchived, unshared, and the connected person is a member.
  const info = await settledAnswer(signIn.slackChannelInfo(accountId, channelId))
  if (!info.ok) return { ok: false, error: info.error, sent: 'no' }
  const refused = refusalFor(info.value)
  if (refused) return writeErr('connect_refused', 'no', refused)

  // Re-check account state right before posting (after the awaited channel info call).
  const rightBeforePost = checkSlackAccount(await settledAnswer(signIn.slackStatus(accountId)), req.expect.connectedAtMs)
  if (rightBeforePost) return rightBeforePost

  const { bot } = parsed.data
  const asConnection = () => settledAnswer(postToSlack(signIn, accountId, { channelId, title, text, ...(parsed.data.link ? { link: parsed.data.link } : {}) }, { connectedAtMs: req.expect.connectedAtMs }))
  let byBot = bot !== undefined
  let posted = bot ? await asBot({ channelId, ...bot }) : await asConnection()
  // A plain no, as when the bot was taken out of the channel: the team still gets its summary, without the buttons.
  if (bot && !posted.ok && DEFINITE_SLACK_NO_SEND.has(posted.error.code)) {
    log('hub_delivery', { accountId, code: posted.error.code })
    byBot = false
    posted = await asConnection()
  }
  if (!posted.ok) {
    const sent = DEFINITE_SLACK_NO_SEND.has(posted.error.code) ? 'no' : 'unknown'
    return { ok: false, error: posted.error, sent }
  }
  return { ok: true, value: { ref: `#${info.value.name} (${posted.value.ts})`.slice(0, 500), post: { ts: posted.value.ts, bot: byBot } } }
}
