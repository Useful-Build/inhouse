// The Slack Web API calls the hub makes, on `https://slack.com/api/<method>` only. The brand's connection (delivery and the
// outbox) makes three: `conversations.info`, `conversations.list` and `chat.postMessage`. The rest are the bot's (bot.ts). The patterns through the
// `send`: `redirect: 'manual'`, a 10 s deadline, a 64 KiB body cap, the host checked before the request leaves. The
// `Authorization` value is the brand's Slack connection's (connectors/slack/connection.ts), opened per request into a local. Nothing from a Slack body reaches a
// result except the parsed channel fields and the message `ts`; Slack's error strings map to our closed codes.
// Docs read 2026-11-21:
// - https://docs.slack.dev/reference/methods/chat.postMessage (form-encoded args, `unfurl_links`, `unfurl_media`,
//   errors `not_in_channel`, `channel_not_found`, `restricted_action`, `ratelimited`)
// - https://docs.slack.dev/reference/methods/conversations.info, https://docs.slack.dev/reference/methods/conversations.list
//   (`types=public_channel`, `exclude_archived`, `limit`, `cursor`, `response_metadata.next_cursor`)
// - https://docs.slack.dev/reference/objects/conversation-object (`is_shared`, `is_ext_shared`, `is_org_shared`,
//   `is_pending_ext_shared`, `is_private`, `is_archived`, `is_member`, `is_channel`)
// - https://docs.slack.dev/apis/web-api/rate-limits (HTTP 429 with `Retry-After`)
import type { HubErrorCode } from '../../index/contract.js'
import { jsonObject, retryAfterMs, send, TOKEN_MAX_BYTES, TOKEN_TIMEOUT_MS, type Upstream } from '../../oauth/http.js'
import type { SlackChannel } from './contract.js'

export const SLACK_API = 'https://slack.com/api/'
export const SLACK_API_HOSTS = ['slack.com'] as const
export const LIST_LIMIT = 200
/**
 * `conversations.list` only (B2, 2026-11-21, a design change): a channel object is about 1 KB (24 fields), so a page of
 * 200 needs room beyond the usual 64 KiB, which `conversations.info` and `chat.postMessage` keep.
 */
export const LIST_MAX_BYTES = 512 * 1024

/** A public channel id: never `U…` (a DM by user id), `D…` (a DM) or `G…` (private or multi-person DM). */
export const POSTABLE_CHANNEL = /^C[A-Z0-9]{8,}$/
/** Any channel id the hub reads back. */
const CHANNEL_ID = /^[CG][A-Z0-9]{2,20}$/

export type WebMethod =
  | 'conversations.info' | 'conversations.list' | 'chat.postMessage'
  | 'auth.test' | 'conversations.join' | 'conversations.replies' | 'users.info' | 'chat.postEphemeral' | 'chat.update' | 'chat.delete' | 'views.open'
  | 'files.info' | 'files.getUploadURLExternal' | 'files.completeUploadExternal' | 'openid.connect.token'
/** The methods whose answers hold a list or a whole message: they need room past the usual 64 KiB. */
const BIG_ANSWERS: ReadonlySet<WebMethod> = new Set(['conversations.list', 'conversations.replies', 'chat.postMessage', 'chat.update', 'views.open'])

export type WebOutcome =
  | { kind: 'ok'; body: Record<string, unknown> }
  | { kind: 'unauthorized' }
  | { kind: 'error'; code: HubErrorCode; detail?: string; retryAfterMs?: number }

/** Slack's token errors: the connection needs a reconnect, never a retry. */
const AUTH_ERRORS = new Set(['not_authed', 'invalid_auth', 'account_inactive', 'token_revoked', 'token_expired', 'missing_scope'])

/** Slack's own trouble, which passes; part of the call may have gone through, so it's no plain refusal. */
const PASSING_ERRORS = new Set(['internal_error', 'fatal_error', 'service_unavailable', 'request_timeout'])

/**
 * One form-encoded POST to `slack.com/api/<method>` with exactly `params`; `authorization` is the whole header value (null
 * for the sign-in exchange, which carries the app's own credentials as parameters).
 */
export async function callWeb(upstream: Upstream, authorization: string | null, method: WebMethod, params: Record<string, string>): Promise<WebOutcome> {
  const sent = await send(
    upstream,
    `${SLACK_API}${method}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8', ...(authorization === null ? {} : { Authorization: authorization }) },
      body: new URLSearchParams(params).toString(),
    },
    { allowedHosts: SLACK_API_HOSTS, timeoutMs: TOKEN_TIMEOUT_MS, maxBytes: BIG_ANSWERS.has(method) ? LIST_MAX_BYTES : TOKEN_MAX_BYTES },
  )
  if (sent.kind === 'blocked') return { kind: 'error', code: 'internal' }
  if (sent.kind !== 'response') return { kind: 'error', code: 'upstream_unavailable' }
  if (sent.status === 429) return { kind: 'error', code: 'rate_limited', retryAfterMs: retryAfterMs(sent.headers) }
  if (sent.status === 401) return { kind: 'unauthorized' }
  if (sent.status >= 500 || sent.status < 200 || (sent.status >= 300 && sent.status < 400)) return { kind: 'error', code: 'upstream_unavailable' }
  if (sent.status >= 400) return { kind: 'error', code: 'upstream_rejected' }
  if (sent.tooLarge) return { kind: 'error', code: 'result_too_large' }
  const body = jsonObject(sent.text)
  if (!body) return { kind: 'error', code: 'upstream_unavailable' }
  if (body.ok === true) return { kind: 'ok', body }
  // Neither yes nor no: what was asked may have been done.
  if (body.ok !== false) return { kind: 'error', code: 'upstream_unavailable' }
  const error = typeof body.error === 'string' ? body.error : ''
  if (error === 'ratelimited') return { kind: 'error', code: 'rate_limited', retryAfterMs: retryAfterMs(sent.headers) }
  if (AUTH_ERRORS.has(error)) return error === 'missing_scope' ? { kind: 'error', code: 'scope_mismatch' } : { kind: 'unauthorized' }
  if (error === 'not_in_channel') return { kind: 'error', code: 'connect_refused', detail: 'not_member' }
  if (error === 'is_archived') return { kind: 'error', code: 'connect_refused', detail: 'archived' }
  if (error === 'channel_not_found') return { kind: 'error', code: 'connect_refused', detail: 'not_found' }
  if (PASSING_ERRORS.has(error)) return { kind: 'error', code: 'upstream_unavailable' }
  return { kind: 'error', code: 'upstream_rejected' }
}

/** A Slack conversation object as our SlackChannel; null when it isn't one (a malformed answer). */
export function parseChannel(raw: unknown): SlackChannel | null {
  if (typeof raw !== 'object' || raw === null) return null
  const c = raw as Record<string, unknown>
  if (typeof c.id !== 'string' || !CHANNEL_ID.test(c.id)) return null
  if (typeof c.name !== 'string' || c.name.length === 0 || c.name.length > 80) return null
  const flag = (k: string) => c[k] === true
  return {
    id: c.id,
    name: c.name,
    isMember: flag('is_member'),
    shared: flag('is_shared') || flag('is_ext_shared') || flag('is_org_shared') || flag('is_pending_ext_shared'),
    archived: flag('is_archived'),
    // A conversation that isn't a public channel counts as private: `is_private`, a `G` id, or `is_channel` false.
    private: flag('is_private') || c.id.startsWith('G') || c.is_channel === false,
  }
}

/** `conversations.info` for one channel id, as our SlackChannel, or the outcome that refused it. */
export async function channelInfo(upstream: Upstream, authorization: string, channelId: string): Promise<{ kind: 'channel'; channel: SlackChannel } | Exclude<WebOutcome, { kind: 'ok' }>> {
  const out = await callWeb(upstream, authorization, 'conversations.info', { channel: channelId })
  if (out.kind !== 'ok') return out
  const c = parseChannel(out.body.channel)
  if (!c || c.id !== channelId) return { kind: 'error', code: 'upstream_unavailable' }
  return { kind: 'channel', channel: c }
}

/** Why a channel can't take a post, or null when it can (section 6, step 2). */
export function refusalFor(c: SlackChannel): 'shared_channel' | 'archived' | 'not_public' | 'not_member' | null {
  if (c.shared) return 'shared_channel'
  if (c.archived) return 'archived'
  if (c.private || !POSTABLE_CHANNEL.test(c.id)) return 'not_public'
  if (!c.isMember) return 'not_member'
  return null
}
