// What Inhouse does with a delivery from Slack, after it's kept (webhooks.ts). Who is asking is settled here first, every
// time: a full member of the brand's own workspace, whose Slack account a signed-in person linked. Anyone else gets a short
// private answer or none, and nothing they wrote goes further.
import { safeError } from '../safe-error.ts'
import type { SlackBot } from './bot.ts'
import { AskSchema } from './event.ts'
import type { Ask } from './event.ts'
import { guestText, linkText, notHereText, sharedText } from './messages.ts'
import type { SlackMessage } from './messages.ts'
import { must, Refused } from './outcome.ts'
import type { SlackStore } from './store.ts'

export interface InboxDeps { store: SlackStore; bot: SlackBot; requestId: string; now: () => number }

/** Deals with one kept delivery. It never throws: what may pass leaves the delivery to be taken again, and Slack's plain no ends it. */
export async function dealWith(d: InboxDeps, key: string): Promise<void> {
  try {
    const payload = await d.store.claim(key, d.now())
    if (payload === null) return
    try {
      await takeAsk(d, AskSchema.parse(payload))
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      console.error({ event: 'slack_refused', requestId: d.requestId, key, error: safeError(err) })
    }
    await d.store.done(key, d.now())
  } catch (err) {
    console.error({ event: 'slack_delivery_failed', requestId: d.requestId, key, error: safeError(err) })
  }
}

async function takeAsk(d: InboxDeps, ask: Ask): Promise<void> {
  const { on, channels } = await d.store.setup()
  if (on === null) return
  // The channel is read each time: one that was picked may have been made private, or shared, since.
  const [found, room] = await Promise.all([d.bot('person', { userId: ask.userId }), ask.dm ? null : d.bot('channel', { channelId: ask.channelId })])
  const who = must(found)
  if (who.kind === 'guest') return privately(d, ask, guestText())
  if (who.kind !== 'member') return
  const person = await d.store.personFor(on.teamId, ask.userId)
  if (person === null) return privately(d, ask, linkText(on.origin))
  if (room === null) return
  const channel = must(room)
  if (ask.shared || channel.shared) return privately(d, ask, sharedText())
  if (channel.private || channel.archived || !channels.some(c => c.id === ask.channelId)) return privately(d, ask, notHereText(on.origin))
}

/** Seen by the person who wrote and no one else. In a DM an ordinary message already is. */
async function privately(d: InboxDeps, ask: Ask, message: SlackMessage): Promise<void> {
  const threadTs = ask.threadTs === ask.ts ? undefined : ask.threadTs
  must(ask.dm ? await d.bot('post', { channelId: ask.channelId, threadTs, ...message })
    : await d.bot('whisper', { channelId: ask.channelId, userId: ask.userId, threadTs, ...message }))
}
