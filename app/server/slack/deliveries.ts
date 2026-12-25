// One kept delivery from Slack, dealt with once: a message that asks (inbox.ts), or a fix someone started from the morning
// summary (fix.ts).
import { safeError } from '../safe-error.ts'
import { AskSchema } from './event.ts'
import { FixSchema, giveUpFix, takeFix } from './fix.ts'
import { privately, takeAsk } from './inbox.ts'
import type { InboxDeps } from './inbox.ts'
import * as words from './messages.ts'
import { Refused } from './outcome.ts'
import { takeBackWorking, WORKING } from './say.ts'

/** Deals with one kept delivery. It never throws: what may pass leaves the delivery to be taken again, and Slack's plain no ends it. */
export async function dealWith(d: InboxDeps, key: string): Promise<void> {
  try {
    const payload = await d.store.claim(key, d.now())
    if (payload === null) return
    try {
      const fix = FixSchema.safeParse(payload)
      await (fix.success ? takeFix(d, fix.data) : takeAsk(d, key, AskSchema.parse(payload)))
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      console.error({ event: 'slack_refused', requestId: d.requestId, key, error: safeError(err) })
      // A fix's claim is on Today, and an ask may have shown it's being worked on.
      await letGo(d, key, payload, false)
    }
    await d.store.done(key, d.now())
  } catch (err) {
    console.error({ event: 'slack_delivery_failed', requestId: d.requestId, key, error: safeError(err) })
  }
}

/** A delivery that failed for too long: whoever asked is told, if Slack can be reached at all, and it's over. */
export async function giveUp(d: InboxDeps, key: string): Promise<void> {
  const payload = await d.store.claim(key, d.now())
  if (payload === null) return
  console.error({ event: 'slack_delivery_dropped', requestId: d.requestId, key })
  await d.store.done(key, d.now())
  await letGo(d, key, payload, true)
}

/** Nothing is left working on it, and whoever asked is told: `always`, or only where the thread showed it was being worked on. */
async function letGo(d: InboxDeps, key: string, payload: unknown, always: boolean): Promise<void> {
  const tell = async () => {
    const fix = FixSchema.safeParse(payload)
    if (fix.success) return giveUpFix(d, fix.data)
    const ask = AskSchema.parse(payload)
    const thread = await d.store.threadAt(ask.channelId, ask.threadTs)
    const shown = thread !== null && await takeBackWorking(d, thread, p => p.key === WORKING + ask.ts && p.turnId === null)
    if (always || shown) await privately(d, ask, words.missedText())
  }
  await tell().catch((err: unknown) => console.error({ event: 'slack_refused', requestId: d.requestId, key, error: safeError(err) }))
}
