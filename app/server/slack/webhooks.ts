// Slack's requests to the product Worker, routes 180 (events) and 181 (clicks and forms): outside sign-in, like Shopify's
// privacy webhooks, so Slack's signature is the authentication (signature.ts) and comes before anything is read. Docs, read
// 2026-12-23: https://docs.slack.dev/apis/events-api (a 2xx within three seconds, else up to three retries) and
// https://docs.slack.dev/interactivity/handling-user-interaction. So an event is kept, answered 200, and dealt with after.
import { apiError, apiJson } from '../http.ts'
import type { WebhookHandler } from '../webhooks/serve.ts'
import { slackBotOf } from './bot.ts'
import { askOf } from './event.ts'
import { dealWith } from './inbox.ts'
import { readSigned } from './signature.ts'
import { slackStore } from './store.ts'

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
  const { on } = await store.setup()
  const found = on === null ? null : askOf(body, { teamId: on.teamId, userId: on.botUserId })
  if (found === null || !found.tagged) return apiJson({ ok: true })
  // One key a message: Slack's retry, and the second event of a tag in a channel (`app_mention` and `message`), find it taken.
  const key = `message:${found.ask.channelId}:${found.ask.ts}`
  if (await store.receive(key, found.ask, c.nowMs)) {
    c.ctx.waitUntil(dealWith({ store, bot: slackBotOf(c.env, c.requestId), requestId: c.requestId, now: Date.now }, key))
  }
  return apiJson({ ok: true })
}

/** Every button so far only opens a page, which Slack still wants acknowledged. */
export const slackActions: WebhookHandler = async c => {
  const signed = await readSigned(c)
  if ('refused' in signed) return signed.refused
  const payload = jsonOf(new URLSearchParams(signed.body).get('payload') ?? '')
  return payload === null ? apiError('invalid') : apiJson({})
}
