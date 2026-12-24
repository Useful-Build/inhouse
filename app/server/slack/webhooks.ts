// Slack's requests to the product Worker, routes 180 (events) and 181 (clicks and forms): outside sign-in, like Shopify's
// privacy webhooks, so Slack's signature is the authentication (signature.ts) and comes before anything is read. Docs, read
// 2026-12-23: https://docs.slack.dev/apis/events-api (a 2xx within three seconds, else up to three retries) and
// https://docs.slack.dev/interactivity/handling-user-interaction. So an event is kept, answered 200, and dealt with after.
import { apiError, apiJson } from '../http.ts'
import { safeError } from '../safe-error.ts'
import type { WebhookContext, WebhookHandler } from '../webhooks/serve.ts'
import { askOf } from './event.ts'
import type { Ask } from './event.ts'
import { CHANGE_FIELD } from './cards.ts'
import { pressOf, takePress } from './clicks.ts'
import { dealWith } from './deliveries.ts'
import { fixPressOf, takeFixPress } from './fix.ts'
import { inboxDeps } from './inbox.ts'
import { mentioned } from './read.ts'
import { roomOf } from './room.ts'
import { readSigned } from './signature.ts'
import { slackStore } from './store.ts'
import type { SlackStore } from './store.ts'

const jsonOf = (text: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(text)
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export const slackEvents: WebhookHandler = async c => {
  const signed = await readSigned(c)
  if ('refused' in signed) return signed.refused
  const body = jsonOf(signed.body)
  if (body === null) return apiError('invalid')
  // Slack asks this once, when the address is saved in the app's settings.
  if (body.type === 'url_verification') return typeof body.challenge === 'string' ? apiJson({ challenge: body.challenge }) : apiError('invalid')
  const store = slackStore({ db: c.env.DB })
  const { on, channels } = await store.setup()
  const found = on === null ? null : askOf(body, { teamId: on.teamId, userId: on.botUserId })
  if (on === null || found === null || !(found.tagged || await followsUp(store, on.teamId, found.ask))) return apiJson({ ok: true })
  // A tag in a channel comes twice: as `app_mention`, which may leave out the files, and as `message`, which reaches only a
  // channel the bot is in. So where it was turned on the second one counts, and elsewhere the first, to say it isn't on.
  if (found.mention && channels.some(ch => ch.id === found.ask.channelId)) {
    c.ctx.waitUntil(takeLoneMention(c, store, channels, found.ask))
    return apiJson({ ok: true })
  }
  const key = keyOf(found.ask)
  if (await store.receive(key, found.ask, c.nowMs)) {
    c.ctx.waitUntil(dealWith(inboxDeps(c.env, c.requestId), key))
  }
  return apiJson({ ok: true })
}

/** One key a message, so Slack's retry finds it taken. */
const keyOf = (ask: Ask) => `message:${ask.channelId}:${ask.ts}`

/** A tag in a picked channel that is no longer open, as one made private since: its `message` may never come, so the mention is taken. */
async function takeLoneMention(c: WebhookContext, store: SlackStore, channels: readonly { id: string }[], ask: Ask): Promise<void> {
  const d = inboxDeps(c.env, c.requestId)
  const key = keyOf(ask)
  try {
    if (await roomOf(d, channels, ask) === 'open') return
    if (await store.receive(key, ask, c.nowMs)) await dealWith(d, key)
  } catch (err) {
    console.error({ event: 'slack_mention_unchecked', requestId: c.requestId, key, error: safeError(err) })
  }
}

/** A message without a tag is for Inhouse only in a thread it works in, from the person whose task it is, and not when it names someone else. */
async function followsUp(store: SlackStore, teamId: string, ask: Ask): Promise<boolean> {
  if (ask.threadTs === ask.ts || mentioned(ask.text).length > 0) return false
  const thread = await store.threadAt(ask.channelId, ask.threadTs)
  return thread !== null && (await store.personFor(teamId, ask.userId))?.memberId === thread.ownerId
}

/** A press on a card, or its form sent. Slack waits three seconds, so it's answered first; a button that only opens a page needs no more. */
export const slackActions: WebhookHandler = async c => {
  const signed = await readSigned(c)
  if ('refused' in signed) return signed.refused
  const payload = jsonOf(new URLSearchParams(signed.body).get('payload') ?? '')
  if (payload === null) return apiError('invalid')
  const press = pressOf(payload)
  if (press !== null && 'badNote' in press) return apiJson({ response_action: 'errors', errors: { [CHANGE_FIELD]: press.badNote } })
  if (press !== null) c.ctx.waitUntil(takePress(c, press))
  const fix = fixPressOf(payload)
  if (fix !== null) c.ctx.waitUntil(takeFixPress(c, fix).then(key => (key === null ? undefined : dealWith(inboxDeps(c.env, c.requestId), key))))
  return new Response(null)
}
