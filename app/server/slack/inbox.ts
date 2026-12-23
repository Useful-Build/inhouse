// What Inhouse does with a delivery from Slack, after it's kept (webhooks.ts). Who is asking is settled here first, every
// time: a full member of the brand's own workspace, whose Slack account a signed-in person linked. Anyone else gets a short
// private answer or none, and nothing they wrote goes further.
import { safeError } from '../safe-error.ts'
import type { SlackBot } from './bot.ts'
import { AskSchema } from './event.ts'
import type { Ask } from './event.ts'
import { guestText, linkText, notHereText, sharedText } from './messages.ts'
import type { SlackMessage } from './messages.ts'
import type { SlackStore } from './store.ts'

export interface InboxDeps { store: SlackStore; bot: SlackBot; requestId: string; now: () => number }

/** Slack gave no clear answer: the delivery stays, to be taken again. */
class TryAgain extends Error {}

/** Deals with one kept delivery. It never throws: a failure is logged and the delivery stays for another go. */
export async function dealWith(d: InboxDeps, key: string): Promise<void> {
  try {
    const payload = await d.store.claim(key, d.now())
    if (payload === null) return
    await takeAsk(d, AskSchema.parse(payload))
    await d.store.done(key, d.now())
  } catch (err) {
    console.error({ event: 'slack_delivery_failed', requestId: d.requestId, key, error: safeError(err) })
  }
}

async function takeAsk(d: InboxDeps, ask: Ask): Promise<void> {
  const { on, channels } = await d.store.setup()
  if (on === null) return
  const who = await d.bot('person', { userId: ask.userId })
  if (!who.ok) throw new TryAgain(who.error.code)
  if (who.value.kind === 'guest') return privately(d, ask, guestText())
  if (who.value.kind !== 'member') return
  const person = await d.store.personFor(on.teamId, ask.userId)
  if (person === null) return privately(d, ask, linkText(on.origin))
  if (ask.shared) return privately(d, ask, sharedText())
  if (!ask.dm && !channels.some(c => c.id === ask.channelId)) return privately(d, ask, notHereText(on.origin))
}

/** Seen by the person who wrote and no one else. In a DM an ordinary message already is. */
async function privately(d: InboxDeps, ask: Ask, message: SlackMessage): Promise<void> {
  const threadTs = ask.threadTs === ask.ts ? undefined : ask.threadTs
  const r = ask.dm ? await d.bot('post', { channelId: ask.channelId, threadTs, ...message })
    : await d.bot('whisper', { channelId: ask.channelId, userId: ask.userId, threadTs, ...message })
  if (!r.ok) throw new TryAgain(r.error.code)
}
