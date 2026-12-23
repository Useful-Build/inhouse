// Saying something in a thread once. The row is taken before the send, so a retry, a second worker or a restart finds it. A
// send whose answer was lost is made again once its row is free: a rare second message, never a missing answer.
import type { SlackBot } from './bot.ts'
import type { SlackMessage } from './messages.ts'
import { must, PASSING, TryAgain } from './outcome.ts'
import { POST_MS } from './store.ts'
import type { SlackStore, SlackThread } from './store.ts'

/** By then a message left half sent is free to say again. */
export const POST_AGAIN_MS = POST_MS + 30_000

export interface SayDeps { store: SlackStore; bot: SlackBot; now: () => number }
type Where = Pick<SlackThread, 'chatId' | 'channelId' | 'threadTs'>

/** `send` gives Slack's id of what it sent. */
export async function once(d: SayDeps, p: { key: string; chatId: string; turnId: string | null }, send: () => Promise<string>): Promise<void> {
  const took = await d.store.takePost(p, d.now())
  if (took === 'said') return
  if (took === 'busy') throw new TryAgain('busy')
  let ts: string
  try {
    ts = await send()
  } catch (err) {
    await d.store.dropPost(p.key)
    throw err
  }
  await d.store.posted(p.key, ts)
}

export const say = (d: SayDeps, t: Where, p: { key: string; turnId: string | null }, message: SlackMessage): Promise<void> =>
  once(d, { ...p, chatId: t.chatId }, async () => must(await d.bot('post', { channelId: t.channelId, threadTs: t.threadTs, ...message })).ts)

export const WORKING = 'working:'
/** Takes back "Working on it" for each of these the caller is done with. One already gone from Slack is gone here too. */
export async function takeBackWorking(d: SayDeps, t: Where, over: (turnId: string | null) => boolean): Promise<void> {
  for (const p of await d.store.postsLike(t.chatId, WORKING)) {
    if (!over(p.turnId)) continue
    if (p.ts !== null) {
      const r = await d.bot('remove', { channelId: t.channelId, ts: p.ts })
      if (!r.ok && PASSING.has(r.error.code)) throw new TryAgain(r.error.code)
    }
    await d.store.dropPost(p.key)
  }
}
