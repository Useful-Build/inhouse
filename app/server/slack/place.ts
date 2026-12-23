// Where a task from Slack is asked, read alone or in a batch with the chat's page.
import { stmt } from '../db/sql.ts'

export interface PlaceRow { team: string | null; channel: string }

export const placeStmt = (chatId: string) => stmt(
  `SELECT t.channel_id AS channel, (SELECT team_id FROM slack_settings WHERE is_on = 1 AND (t.shared = 0 OR EXISTS (SELECT 1 FROM slack_channels c WHERE c.channel_id = t.channel_id))) AS team
   FROM slack_threads t WHERE t.chat_id = ?`, chatId)

/**
 * The address of the task's conversation, or null while Inhouse doesn't work there (it's off, or the channel was taken off).
 * Undefined for any other task. A task from Slack is one for good, its thread up or not yet: what was asked elsewhere could
 * still be answered in the thread.
 */
export const placeFrom = (at: PlaceRow | null | undefined): string | null | undefined =>
  (at == null ? undefined : at.team === null ? null : `https://slack.com/app_redirect?${new URLSearchParams({ team: at.team, channel: at.channel })}`)
