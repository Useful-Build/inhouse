// Whether Inhouse may still write in a conversation. An Admin picked the channel and it was public then; it may have been
// taken off since, made private, archived or shared with another company. So Slack is asked again before each answer, card
// and fix that goes out, not only when someone writes. A DM is one person's own.
import type { SlackBot } from './bot.ts'
import { must } from './outcome.ts'
import type { SlackStore } from './store.ts'

/** `outside`: another company reads it. `off`: it isn't one Inhouse works in. */
export async function roomOf(d: { bot: SlackBot }, channels: readonly { id: string }[], at: { channelId: string; dm: boolean }): Promise<'open' | 'outside' | 'off'> {
  if (at.dm) return 'open'
  const r = await d.bot('channel', { channelId: at.channelId })
  // Slack won't show the bot a private channel, which the app has no scope for (`scope_mismatch`, or `connect_refused` as
  // one it can't find): an answer about the channel, not a failure.
  if (!r.ok && (r.error.code === 'scope_mismatch' || r.error.code === 'connect_refused')) {
    console.warn({ event: 'slack_channel_unreadable', channelId: at.channelId, code: r.error.code })
    return 'off'
  }
  const c = must(r)
  if (c.shared) return 'outside'
  return c.private || c.archived || !channels.some(x => x.id === at.channelId) ? 'off' : 'open'
}

/** A picked channel Slack no longer lets Inhouse write in: taken off the list so the task page and Tools > Slack say so. */
export const mayWrite = async (d: { bot: SlackBot; store: Pick<SlackStore, 'dropChannel'> }, channels: readonly { id: string }[], t: { channelId: string; shared: boolean }): Promise<boolean> => {
  const room = await roomOf(d, channels, { channelId: t.channelId, dm: !t.shared })
  if (room === 'open') return true
  if (t.shared && channels.some(c => c.id === t.channelId)) await d.store.dropChannel(t.channelId)
  return false
}
