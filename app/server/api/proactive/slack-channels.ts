// Routes 189 and 190 (Stage 1 M5-K, N64): the public Slack channels background work may read. Admins only (the access
// matrix refuses Members and the Inhouse team first; each handler checks again). Separate from route 73's notices list,
// so listing a channel to read never lets the agent post there. Every added channel is checked at Slack through the hub's
// DeliveryGateway (`HUB_DELIVERY`): shared, archived, private, non-member and unknown channels are refused with their
// reason. A kept channel is also re-checked when Slack answers ok (refusing if it turned private, shared, archived or
// non-member and refreshing its display name), while hub errors on kept channels are swallowed so removing a channel
// still saves while Slack is paused.
import type { DeliveryGateway, SlackChannel } from '../../../hub/index/contract.ts'
import { PutProactiveSlackChannelsSchema } from '../../../shared/contract/proactive.ts'
import type { ProactiveSlackChannel } from '../../../shared/contract/proactive.ts'
import { apiError, apiJson } from '../../http.ts'
import { readBody, storesOf, writer } from '../../db/handler-kit.ts'
import type { ApiCtx } from '../../db/handler-kit.ts'
import type { HandlerEnv } from '../../routes.ts'

/** The DeliveryGateway method route 190 calls. */
export type ProactiveSlackGateway = Pick<DeliveryGateway, 'checkChannel'>
export type ProactiveSlackRouteCtx = ApiCtx & { env: Pick<HandlerEnv, 'HUB_DELIVERY'> }

const gateway = (c: ProactiveSlackRouteCtx): ProactiveSlackGateway => c.env.HUB_DELIVERY as unknown as ProactiveSlackGateway
const scope = (c: ApiCtx) => ({ kind: 'server' as const, job: 'proactive:slack-channels', requestId: c.requestId })
const SLACK = 'slack:workspace' as const

/** Admins only: neither Members nor the Inhouse team (even with a live support grant) may read or edit this list. */
const isAdmin = (c: ApiCtx) => c.principal.kind === 'person' && c.principal.role === 'admin'

/** A hub error on route 190: Slack not usable (paused, needs a reconnect, not connected) or unreachable. */
function hubError(code: string): Response {
  if (['paused', 'scope_mismatch', 'not_configured', 'credentials_rejected', 'key_unavailable'].includes(code)) {
    return apiError('unavailable', { reason: 'slack_not_connected' })
  }
  if (code === 'rate_limited') return apiError('rate_limited')
  return apiError('unavailable')
}

/** Why a Slack channel is refused for background reads, or null when it is public, unshared, unarchived and joined. */
function refusalOf(ch: SlackChannel): 'shared_channel' | 'archived' | 'not_public' | 'not_member' | null {
  return ch.shared ? 'shared_channel' : ch.archived ? 'archived' : ch.private ? 'not_public' : !ch.isMember ? 'not_member' : null
}

/** Route 189, `GET /api/proactive/slack-channels`: the listed public channels and their revision. */
export async function listProactiveSlackChannels(c: ApiCtx): Promise<Response> {
  if (!isAdmin(c)) return apiError('forbidden')
  return apiJson(await storesOf(c).proactiveSlack.list())
}

/**
 * Route 190, `PUT /api/proactive/slack-channels`: `{ channelIds, ifRev }`. Every added channel is checked at Slack and
 * must be public, unshared, unarchived and joined by the Slack login; a refused channel answers 409 `conflict` with its
 * reason and `{ channelId }`. A stale `ifRev` answers 409 `conflict` with the current list (no reason).
 */
export async function putProactiveSlackChannels(c: ProactiveSlackRouteCtx): Promise<Response> {
  if (!isAdmin(c)) return apiError('forbidden')
  const body = await readBody(c.request, PutProactiveSlackChannelsSchema)
  if ('error' in body) return body.error

  const store = storesOf(c).proactiveSlack
  const current = await store.list()
  if (current.rev !== body.ok.ifRev) return apiError('conflict', { current })

  const listed = new Map(current.channels.map(ch => [ch.channelId, ch]))
  const checked: ProactiveSlackChannel[] = []

  for (const channelId of body.ok.channelIds) {
    const kept = listed.get(channelId)
    if (kept) {
      let name = kept.name
      try {
        const r = await gateway(c).checkChannel(scope(c), { accountId: SLACK, channelId })
        if (r.ok) {
          const refused = refusalOf(r.value)
          if (refused) return apiError('conflict', { reason: refused, current: { channelId } })
          if (r.value.name.length >= 1 && r.value.name.length <= 80) name = r.value.name
        }
      } catch {
        // Best effort on hub errors: the stored name stays so removing another channel works while Slack is paused.
      }
      checked.push({ channelId, name })
      continue
    }

    let r: Awaited<ReturnType<ProactiveSlackGateway['checkChannel']>>
    try {
      r = await gateway(c).checkChannel(scope(c), { accountId: SLACK, channelId })
    } catch {
      return apiError('unavailable')
    }
    if (!r.ok) {
      if (r.error.code === 'connect_refused') return apiError('conflict', { reason: 'not_found', current: { channelId } })
      return hubError(r.error.code)
    }
    const ch = r.value
    const refused = refusalOf(ch)
    if (refused) return apiError('conflict', { reason: refused, current: { channelId } })
    if (!ch.name || ch.name.length > 80) return apiError('unavailable')
    checked.push({ channelId, name: ch.name })
  }

  const saved = await store.save({ channels: checked, ifRev: body.ok.ifRev }, writer(c))
  if ('conflict' in saved) return apiError('conflict', { current: saved.conflict })
  return apiJson(saved.ok)
}
