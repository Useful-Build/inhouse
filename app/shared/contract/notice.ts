// Notices (what a write or a hold tells the person) and the bell's notifications.
import { z } from 'zod'
import { AgentErrorCodeSchema, InstantSchema } from './common.ts'

export const AgentNoticeSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('approval.sent'), id: z.string(), text: z.string() }),
  /** A change could not be saved (the browser's storage is full). `text` is what to tell the person. */
  z.object({ type: z.literal('save.failed'), text: z.string() }),
  /** A write failed and was taken back. The method's promise rejects with the same AgentError; `text` is what to tell the person. */
  z.object({ type: z.literal('error'), code: AgentErrorCodeSchema, text: z.string() }),
])
export type AgentNotice = z.infer<typeof AgentNoticeSchema>

/** The places a notification can open. */
export const NoticePageSchema = z.enum(['today', 'approvals', 'activity', 'routines', 'library'])
export type NoticePage = z.infer<typeof NoticePageSchema>

/**
 * A routine run a notice opens (shared/notify/links.ts `RunLinkInput`): its routine and its run's chat. It rides on the
 * Routines page link, so a client that doesn't know it drops it and opens Routines.
 */
export const NoticeRunSchema = z.object({ routineId: z.string().min(1), chatId: z.string().min(1) })
export type NoticeRun = z.infer<typeof NoticeRunSchema>

/** A Settings page a notice opens. It rides on a page link as `run` does: a client that doesn't know it opens that page. */
export const NoticeSettingsSchema = z.enum(['team-memory'])

/** A bell notification, as the agent sends it. Stable until state changes, like `listFiles()`. */
export const AgentNotificationSchema = z.object({
  /** Changes when what it says changes, so a new count arrives unread. */
  id: z.string(),
  icon: z.string(),
  text: z.string(),
  who: z.string(),
  /**
   * The notice's own words (the agent's message, or why a job stopped): plain text only, shown under `text` with no HTML,
   * Markdown or links. Counted in code points, as the writer and the table count them, not UTF-16 units.
   */
  body: z.string().refine(s => { const n = [...s].length; return n >= 1 && n <= 4000 }, 'body is 1 to 4000 code points').optional(),
  /** A person's name when one did it: the bell shows their avatar. */
  person: z.string().optional(),
  at: InstantSchema,
  unread: z.boolean(),
  /** It says something is waiting for the person: "You're all caught up" never shows above it. */
  waiting: z.boolean().optional(),
  link: z.discriminatedUnion('to', [
    z.object({ to: z.literal('tool'), key: z.string() }),
    z.object({ to: z.literal('page'), page: NoticePageSchema, run: NoticeRunSchema.optional(), settings: NoticeSettingsSchema.optional() }),
    z.object({ to: z.literal('chat'), id: z.string() }),
  ]),
})
export type AgentNotification = z.infer<typeof AgentNotificationSchema>
