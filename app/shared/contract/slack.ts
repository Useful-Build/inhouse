// Inhouse in Slack: whether it's on, the channels it works in, and the person's own link (routes 182 to 187). Ids and
// names only. Slack's own names are for display: who someone is comes only from their link.
import { z } from 'zod'
import { SlackChannelIdSchema } from './audit.ts'
import { InstantSchema } from './common.ts'

export const SLACK_CHANNELS_MAX = 30

export const TeammateChannelSchema = z.object({ id: SlackChannelIdSchema, name: z.string().min(1).max(80) })
export type TeammateChannel = z.infer<typeof TeammateChannelSchema>

/** `linked` is the caller's own Slack account, linked by signing in to Slack from Inhouse. */
export const SlackLinkSchema = z.discriminatedUnion('linked', [
  z.object({ linked: z.literal(true), name: z.string().min(1).max(80), at: InstantSchema }),
  z.object({ linked: z.literal(false) }),
])

/**
 * `state`: `not_set_up` until the brand's Slack app is in place (support does that), then `off` or `on`. `working` is false
 * while it's on but Slack refuses the app (removed from the workspace, say) or can't be reached.
 */
export const SlackTeammateSchema = z.object({
  state: z.enum(['not_set_up', 'off', 'on']), working: z.boolean(), rev: z.number().int().min(0),
  channels: z.array(TeammateChannelSchema), me: SlackLinkSchema,
})
export type SlackTeammate = z.infer<typeof SlackTeammateSchema>

/** The whole of an Admin's choice, at the `rev` they saw. A channel is picked by id; its name comes from Slack. */
export const PutSlackTeammateSchema = z.strictObject({ on: z.boolean(), channelIds: z.array(SlackChannelIdSchema).max(SLACK_CHANNELS_MAX), ifRev: z.number().int().min(0) })
export type PutSlackTeammate = z.infer<typeof PutSlackTeammateSchema>

/** Slack's public channels a page at a time. `shared`: shared with another company, so it can't be picked. */
export const TeammateChannelChoicesSchema = z.object({ channels: z.array(TeammateChannelSchema.extend({ shared: z.boolean() })), nextCursor: z.string().nullable() })
export type TeammateChannelChoices = z.infer<typeof TeammateChannelChoicesSchema>

/** Slack's sign-in page, to send the browser to. */
export const SlackLinkStartSchema = z.object({ url: z.url({ protocol: /^https$/ }) })

/** How linking ended, on the address the browser comes back to. */
export const SLACK_LINK_PARAM = 'slack_link'
export const SlackLinkOutcomeSchema = z.enum(['linked', 'cancelled', 'expired', 'guest', 'other_workspace', 'taken', 'failed'])
export type SlackLinkOutcome = z.infer<typeof SlackLinkOutcomeSchema>
