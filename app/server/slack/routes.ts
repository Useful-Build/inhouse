// Routes 182 to 187: Inhouse in Slack on the Tools page. Everyone reads it and links their own account; an Admin turns it on
// and picks the channels. Linking is Sign in with Slack from the person's own Inhouse session: the state is bound to them,
// lives ten minutes and works once, and the hub checks what Slack signed. No email or name is ever compared.
import type { SlackLinkOutcome, SlackTeammate, TeammateChannelChoices } from '../../shared/contract/slack.ts'
import { PutSlackTeammateSchema, SLACK_LINK_PARAM } from '../../shared/contract/slack.ts'
import { AvailableChannelsQuerySchema } from '../../shared/contract/notify-slack.ts'
import { respond } from '../../shared/security-headers.ts'
import { apiError, apiJson, SECURITY_HEADERS } from '../http.ts'
import { readBody, readQuery, storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { slackBotOf } from './bot.ts'
import { SLACK_PAGE } from './link-page.ts'
import type { SlackSetup, Workspace } from './store.ts'

export type SlackRouteCtx = ApiCtx & { env: Pick<Env, 'HUB_DELIVERY' | 'SLACK_SIGNING_SECRET'> }

const isAdmin = (c: ApiCtx) => c.principal.kind === 'person' && c.principal.role === 'admin'

/** A hub refusal as the page's error: the app isn't there or was removed, or Slack didn't answer. */
function hubError(code: string): Response {
  if (['not_configured', 'credentials_rejected', 'scope_mismatch', 'workspace_mismatch'].includes(code)) return apiError('unavailable', { reason: 'slack_not_connected' })
  return apiError(code === 'rate_limited' ? 'rate_limited' : 'unavailable')
}

/** Null when the brand has no Slack app yet; an error code when it has one that Slack refuses or that can't be reached. */
async function workspace(c: SlackRouteCtx): Promise<Workspace | { error: string }> {
  if (!c.env.SLACK_SIGNING_SECRET) return { error: 'not_configured' }
  const r = await slackBotOf(c.env, c.requestId)('whoami', {})
  return r.ok ? { teamId: r.value.teamId, botUserId: r.value.userId, origin: r.value.origin } : { error: r.error.code }
}

async function view(c: SlackRouteCtx, setup: SlackSetup): Promise<SlackTeammate> {
  const [found, link] = await Promise.all([workspace(c), storesOf(c).slack.linkOf(writer(c).actorId)])
  const missing = 'error' in found && found.error === 'not_configured'
  return {
    state: missing ? 'not_set_up' : setup.on ? 'on' : 'off', working: !('error' in found), rev: setup.rev, channels: setup.channels,
    me: link === null ? { linked: false } : { linked: true, name: link.name, at: { ms: link.atMs, iso: new Date(link.atMs).toISOString() } },
  }
}

export async function getSlack(c: SlackRouteCtx): Promise<Response> {
  return apiJson(await view(c, await storesOf(c).slack.setup()))
}

/** An added channel must be public, live and the brand's alone; Inhouse then joins it, so its threads reach us. */
export async function putSlack(c: SlackRouteCtx): Promise<Response> {
  if (!isAdmin(c)) return apiError('forbidden')
  const body = await readBody(c.request, PutSlackTeammateSchema)
  if ('error' in body) return body.error
  const store = storesOf(c).slack
  const before = await store.setup()
  if (before.rev !== body.ok.ifRev) return apiError('conflict', { current: await view(c, before) })
  let on: Workspace | null = null
  if (body.ok.on) {
    const found = await workspace(c)
    if ('error' in found) return hubError(found.error)
    on = found
  }
  const bot = slackBotOf(c.env, c.requestId)
  const channels = []
  for (const id of new Set(body.ok.channelIds)) {
    const kept = before.channels.find(ch => ch.id === id)
    if (kept) {
      channels.push(kept)
      continue
    }
    const r = await bot('channel', { channelId: id })
    // The bot may read any public channel, so a scope refusal says this one is private.
    if (!r.ok && r.error.code === 'scope_mismatch') return apiError('conflict', { reason: 'not_public', current: { channelId: id } })
    if (!r.ok) return r.error.code === 'connect_refused' ? apiError('conflict', { reason: 'not_found', current: { channelId: id } }) : hubError(r.error.code)
    const reason = r.value.shared ? 'shared_channel' : r.value.archived ? 'archived' : r.value.private ? 'not_public' : null
    if (reason !== null) return apiError('conflict', { reason, current: { channelId: id } })
    if (!r.value.isMember) {
      const joined = await bot('join', { channelId: id })
      if (!joined.ok) return hubError(joined.error.code)
    }
    channels.push({ id, name: r.value.name })
  }
  const saved = await store.save({ on, channels, ifRev: body.ok.ifRev }, writer(c))
  return 'conflict' in saved ? apiError('conflict', { current: await view(c, saved.conflict) }) : apiJson(await view(c, saved.ok))
}

export async function listSlackChannels(c: SlackRouteCtx): Promise<Response> {
  if (!isAdmin(c)) return apiError('forbidden')
  const q = readQuery(c.request, AvailableChannelsQuerySchema)
  if ('error' in q) return q.error
  const r = await slackBotOf(c.env, c.requestId)('channels', q.ok.cursor === undefined ? {} : { cursor: q.ok.cursor })
  if (!r.ok) return hubError(r.error.code)
  const page: TeammateChannelChoices = {
    channels: r.value.channels.filter(ch => !ch.archived && !ch.private).map(ch => ({ id: ch.id, name: ch.name, shared: ch.shared })), nextCursor: r.value.nextCursor,
  }
  return apiJson(page)
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
/** What Slack signs into its answer, so a code can't be used with another sign-in's state. */
const nonceOf = async (state: string) => base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state))))

export async function startSlackLink(c: SlackRouteCtx): Promise<Response> {
  const { actorId } = writer(c)
  c.access.requireObject({ ownerId: actorId })
  const store = storesOf(c).slack
  if ((await store.setup()).on === null) return apiError('conflict', { reason: 'slack_off' })
  const state = base64url(crypto.getRandomValues(new Uint8Array(32)))
  const nonce = await nonceOf(state)
  const r = await slackBotOf(c.env, c.requestId)('linkStart', { state, nonce })
  if (!r.ok) return hubError(r.error.code)
  await store.startLink(actorId, nonce, c.nowMs)
  return apiJson({ url: r.value.url })
}

/** Slack sends the browser back here. Always a redirect to the page, which says how it ended. */
export async function finishSlackLink(c: SlackRouteCtx): Promise<Response> {
  c.access.requireObject({ ownerId: writer(c).actorId })
  const outcome = await linkOutcome(c)
  console.log({ event: 'slack_link_ended', requestId: c.requestId, outcome })
  return respond(SECURITY_HEADERS, 303, { headers: { Location: `${SLACK_PAGE}?${SLACK_LINK_PARAM}=${outcome}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
}

async function linkOutcome(c: SlackRouteCtx): Promise<SlackLinkOutcome> {
  const at = writer(c)
  const store = storesOf(c).slack
  const q = new URL(c.request.url).searchParams
  const [state, code] = [q.get('state'), q.get('code')]
  if (!state) return 'expired'
  const nonce = await nonceOf(state)
  if (!(await store.takeLinkStart(at.actorId, nonce, c.nowMs))) return 'expired'
  if (!code) return q.get('error') === 'access_denied' ? 'cancelled' : 'failed'
  const r = await slackBotOf(c.env, c.requestId)('linkFinish', { code, nonce })
  if (!r.ok) return r.error.code === 'workspace_mismatch' ? 'other_workspace' : r.error.code === 'state_invalid' ? 'expired' : 'failed'
  const { teamId, person } = r.value
  if (person.kind === 'guest') return 'guest'
  if (person.kind !== 'member') return 'other_workspace'
  return (await store.link({ teamId, userId: person.userId, name: person.name }, at)) ? 'linked' : 'taken'
}

export async function removeSlackLink(c: SlackRouteCtx): Promise<Response> {
  const at = writer(c)
  c.access.requireObject({ ownerId: at.actorId })
  await storesOf(c).slack.unlink(at)
  return getSlack(c)
}
