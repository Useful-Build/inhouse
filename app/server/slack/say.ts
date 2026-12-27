// Saying something in a thread once. The row is taken before the send, so a retry, a second worker or a restart finds it. A
// send whose answer was lost is made again once its row is free: a rare second message, never a missing answer.
import type { SlackBot } from './bot.ts'
import type { SlackMessage } from './messages.ts'
import { must, PASSING, TryAgain } from './outcome.ts'
import { POST_MS, WORKING } from './store.ts'
import type { Post, SlackStore, SlackThread } from './store.ts'

/** By then a message left half sent is free to say again. */
export const POST_AGAIN_MS = POST_MS + 30_000

export interface SayDeps { store: SlackStore; bot: SlackBot; now: () => number }
type Where = Pick<SlackThread, 'chatId' | 'channelId' | 'threadTs'>

/** `send` gives Slack's id of what it sent. `found` looks in the thread for one a lost answer already sent. */
export async function once(d: SayDeps, p: { key: string; chatId: string; turnId: string | null }, send: () => Promise<string>, found?: () => Promise<string | null>): Promise<void> {
  const at = d.now()
  const took = await d.store.takePost(p, at)
  if (took === 'said') return
  if (took === 'busy') throw new TryAgain('busy')
  let ts: string
  try {
    ts = (await found?.()) ?? await send()
  } catch (err) {
    await d.store.dropPost(p.key, at)
    throw err
  }
  await d.store.posted(p.key, ts)
}

export const say = (d: SayDeps, t: Where, p: { key: string; turnId: string | null }, message: SlackMessage): Promise<void> =>
  once(d, { ...p, chatId: t.chatId }, async () => must(await d.bot('post', { channelId: t.channelId, threadTs: t.threadTs, ...message })).ts)

export { WORKING }
/** Takes back "Working on it" for each of these the caller is done with, and says whether there was one. One already gone from Slack is gone here too. */
export async function takeBackWorking(d: SayDeps, t: Where, over: (p: Post) => boolean): Promise<boolean> {
  let any = false
  for (const p of await d.store.postsLike(t.chatId, WORKING)) {
    if (!over(p)) continue
    if (p.ts !== null) {
      const r = await d.bot('remove', { channelId: t.channelId, ts: p.ts })
      if (!r.ok && PASSING.has(r.error.code)) throw new TryAgain(r.error.code)
    }
    await d.store.tookBack(p.key)
    any = true
  }
  return any
}
