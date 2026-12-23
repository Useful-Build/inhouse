// Whether Inhouse may still write in a conversation. An Admin picked the channel and it was public then; it may have been
// taken off since, made private, archived or shared with another company. So Slack is asked again before each answer, card
// and fix that goes out, not only when someone writes. A DM is one person's own.
import type { SlackBot } from './bot.ts'
import { must } from './outcome.ts'

/** `outside`: another company reads it. `off`: it isn't one Inhouse works in. */
export async function roomOf(d: { bot: SlackBot }, channels: readonly { id: string }[], at: { channelId: string; dm: boolean }): Promise<'open' | 'outside' | 'off'> {
  if (at.dm) return 'open'
  const c = must(await d.bot('channel', { channelId: at.channelId }))
  if (c.shared) return 'outside'
  return c.private || c.archived || !channels.some(x => x.id === at.channelId) ? 'off' : 'open'
}

/** The same for a thread Inhouse works in. */
export const mayWrite = async (d: { bot: SlackBot }, channels: readonly { id: string }[], t: { channelId: string; shared: boolean }): Promise<boolean> =>
  await roomOf(d, channels, { channelId: t.channelId, dm: !t.shared }) === 'open'
