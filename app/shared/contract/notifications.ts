// The bell over HTTP (routes 60 and 61): the signed-in member's notifications and the read call.
// `AgentNotificationSchema` (notice.ts) is the item the server sends and the screen reads.
import { z } from 'zod'
import { AgentNotificationSchema } from './notice.ts'

export const NotificationItemSchema = AgentNotificationSchema
export type NotificationItem = z.infer<typeof NotificationItemSchema>

/** Route 60: the 50 newest notices this person may see, newest first. */
export const NotificationsListSchema = z.object({ items: z.array(NotificationItemSchema).max(50) })

/** Route 61's request: the notices opened, or every one listed (at most 100). Ids this person can't see are skipped without an error. */
export const NotificationsReadInputSchema = z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(100) }).strict()
