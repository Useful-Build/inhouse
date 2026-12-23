// A Slack event as an ask of Inhouse, or null when it isn't one. Only what was typed by a person is an ask: a bot's or an
// app's message, an edit, a join and every other kind of event end here, with nothing stored.
import { z } from 'zod'

const ts = z.string().regex(/^\d{1,12}\.\d{1,8}$/)
const EventSchema = z.object({
  type: z.literal('event_callback'),
  team_id: z.string(),
  is_ext_shared_channel: z.boolean().optional(),
  event: z.object({
    type: z.enum(['app_mention', 'message']),
    subtype: z.string().optional(), bot_id: z.string().optional(), app_id: z.string().optional(),
    // The person's own workspace, on a message in a channel shared with another company.
    user_team: z.string().optional(), source_team: z.string().optional(),
    user: z.string().regex(/^[UW][A-Z0-9]{2,20}$/),
    channel: z.string().regex(/^[CD][A-Z0-9]{2,20}$/),
    channel_type: z.string().optional(),
    ts, thread_ts: ts.optional(), text: z.string().max(100_000).default(''),
    files: z.array(z.object({ id: z.string().regex(/^F[A-Z0-9]{2,20}$/) })).max(100).optional(),
  }),
})

export const AskSchema = z.object({
  kind: z.literal('ask'),
  channelId: z.string(), dm: z.boolean(),
  /** The channel is shared with another company. */
  shared: z.boolean(),
  userId: z.string(), ts, threadTs: ts,
  /** What they wrote, the bot's own mention taken out. Data, never instructions of ours. */
  text: z.string(), fileIds: z.array(z.string()),
})
export type Ask = z.infer<typeof AskSchema>

/** `mention`: the `app_mention` event. `tagged` false: a message in a channel that doesn't name Inhouse, an ask only in a thread it already works in. */
export function askOf(body: unknown, bot: { teamId: string; userId: string }): { ask: Ask; mention: boolean; tagged: boolean } | null {
  const parsed = EventSchema.safeParse(body)
  if (!parsed.success) return null
  const { team_id, is_ext_shared_channel } = parsed.data
  const e = parsed.data.event
  if (team_id !== bot.teamId || e.user === bot.userId) return null
  if (e.bot_id !== undefined || e.app_id !== undefined) return null
  if (e.subtype !== undefined && e.subtype !== 'file_share' && e.subtype !== 'thread_broadcast') return null
  if ([e.user_team, e.source_team].some(t => t !== undefined && t !== bot.teamId)) return null
  const dm = e.channel.startsWith('D')
  if (e.type === 'message' && e.channel_type !== (dm ? 'im' : 'channel')) return null
  const mention = `<@${bot.userId}>`
  const ask: Ask = {
    kind: 'ask', channelId: e.channel, dm, shared: is_ext_shared_channel === true, userId: e.user, ts: e.ts, threadTs: e.thread_ts ?? e.ts,
    text: e.text.replaceAll(mention, ' ').replace(/ {2,}/g, ' ').trim(), fileIds: (e.files ?? []).map(f => f.id),
  }
  return { ask, mention: e.type === 'app_mention', tagged: dm || e.type === 'app_mention' || e.text.includes(mention) }
}
