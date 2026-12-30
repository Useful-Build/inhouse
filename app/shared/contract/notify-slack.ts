// The Slack channels the brand's admin lists for notices: routes F (the list), G (the
// channels the connected person can pick from) and H (save the list). Channel ids and names only; never notice text.
import { z } from 'zod'
import { SlackChannelIdSchema } from './audit.ts'
import { PermissionIdSchema } from './permissions.ts'

/**
 * The brand's grant to post to the alerts channel: an admin marking a channel for alerts gives it, and the save's `post` turns it off and on again. Its
 * scope in plain words ("#ops-alerts") and the daily limit a post meets now. Absent while there is none (the operation
 * is off, Slack isn't connected, or the mark was set before the grant existed).
 */
export const AlertsPermissionSchema = z.object({ id: PermissionIdSchema, scope: z.string().min(1).max(81), perDay: z.number().int().min(1) })

/** A listed channel. `name` is display only (re-read from Slack on every save); the id is the key. */
export const NotifyChannelSchema = z.object({
  channelId: SlackChannelIdSchema, name: z.string().min(1).max(80), alerts: z.boolean(), permission: AlertsPermissionSchema.optional(),
  /** On the morning summary's channel only. `on`: whether it may post there now (its permission ends when Slack is reconnected or someone removes it). */
  summary: z.object({ on: z.boolean() }).optional(),
})
export type NotifyChannel = z.infer<typeof NotifyChannelSchema>

/**
 * Whether the agent's posts are switched on for the brand (`slack.channel.post` enabled in the
 * Inhouse ceiling), and while they are, the daily limit an admin's mark would give now: the smaller of the grant's own
 * (the operation's default) and the ceiling's daily maximum. While off there is no limit to show.
 */
export const NotifyPostingSchema = z.discriminatedUnion('on', [
  z.object({ on: z.literal(true), perDay: z.number().int().min(1) }),
  z.object({ on: z.literal(false) }),
])
export type NotifyPosting = z.infer<typeof NotifyPostingSchema>

/** Route F's answer, and route H's (and H's `conflict` carries it as `current`). `rev` 0: never saved. */
export const NotifyChannelListSchema = z.object({ rev: z.number().int().min(0), channels: z.array(NotifyChannelSchema), posting: NotifyPostingSchema })
export type NotifyChannelList = z.infer<typeof NotifyChannelListSchema>

/** Why a channel can't be listed: shared with another organization (Slack Connect), or the connected person isn't in it. */
export const ChannelUnavailableSchema = z.enum(['shared_channel', 'not_member'])

/** Route G: public, unarchived channels; a shared or non-member one comes disabled with its reason. */
export const AvailableChannelSchema = z.object({ channelId: SlackChannelIdSchema, name: z.string().min(1).max(80), disabled: ChannelUnavailableSchema.optional() })
export type AvailableChannel = z.infer<typeof AvailableChannelSchema>
export const AvailableChannelsSchema = z.object({ channels: z.array(AvailableChannelSchema), nextCursor: z.string().nullable() })
export type AvailableChannels = z.infer<typeof AvailableChannelsSchema>

/** Route G's query: the page cursor the last page gave. */
export const AvailableChannelsQuerySchema = z.strictObject({ cursor: z.string().regex(/^[A-Za-z0-9+/=_-]{1,500}$/).optional() })

/** Route H's body: the whole list, the alerts channel (one of the list, or none) and the rev it was read at. */
export const PutNotifyChannelsSchema = z.strictObject({
  channelIds: z.array(SlackChannelIdSchema).max(50),
  /** Absent or null: no alerts channel. */
  alertsChannelId: SlackChannelIdSchema.nullable().optional(),
  /** Null turns the morning summary off. Absent (a tab from before it): it stays where it is, while that channel is still listed. */
  summaryChannelId: SlackChannelIdSchema.nullable().optional(),
  /** Whether Inhouse may also post in the alerts channel without asking. Absent: moving the alerts mark gives it, and any other save leaves it as it is. */
  post: z.boolean().optional(),
  ifRev: z.number().int().min(0),
}).refine(b => !b.alertsChannelId || b.channelIds.includes(b.alertsChannelId), { path: ['alertsChannelId'], message: 'The alerts channel must be one of the listed channels' })
  .refine(b => !b.summaryChannelId || b.channelIds.includes(b.summaryChannelId), { path: ['summaryChannelId'], message: "The morning summary's channel must be one of the listed channels" })
  .refine(b => !b.post || !!b.alertsChannelId, { path: ['post'], message: 'Choose an alerts channel first' })
export type PutNotifyChannels = z.infer<typeof PutNotifyChannelsSchema>

/**
 * Why route H refused a channel (`conflict`, `reason`, with `current: { channelId }`); `name_taken`: two listed channels
 * would share a lowercase name. A stale `ifRev` is a `conflict` with no reason and the current list as `current`.
 */
export const ChannelRefusalSchema = z.enum(['shared_channel', 'archived', 'not_public', 'not_member', 'not_found', 'name_taken'])
export type ChannelRefusal = z.infer<typeof ChannelRefusalSchema>
