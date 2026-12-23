// The error codes the client code names in a place where the schema (zod) can't be imported: this file has no imports, so
// it adds nothing to a bundle but the string. Keep each in step with `AgentErrorCodeSchema` in ./common.ts.
// (Also keeps `scripts/check-icons.mjs` from reading a snake_case code in src/ as an icon name.)
import type { AgentErrorCode, ErrorReason } from './common.ts'
import type { FileRefusalReason } from './attachments.ts'
import type { SLACK_LINK_PARAM as LINK_PARAM, SlackTeammate } from './slack.ts'

export const NOT_FOUND = 'not_found' satisfies AgentErrorCode
export const CONFLICT = 'conflict' satisfies AgentErrorCode
export const INVALID = 'invalid' satisfies AgentErrorCode
export const FORBIDDEN = 'forbidden' satisfies AgentErrorCode
/** The reasons the client code names (same reason as above: no snake_case string in src/). */
export const REASON = {
  badType: 'bad_type', wrongScope: 'wrong_scope', alreadyMember: 'already_member', lastAdmin: 'last_admin', notInvited: 'not_invited', removed: 'removed',
  // The refusals the chat client tells apart.
  paused: 'paused', draining: 'draining', modelOff: 'model_off', turnEnded: 'turn_ended', providerChanged: 'provider_changed',
  queueFull: 'queue_full', keyReused: 'key_reused', sessionDamaged: 'session_damaged', waitingAnswer: 'waiting_answer',
  tooMany: 'too_many', badName: 'bad_name', inSlack: 'in_slack',
  // Route 39 (an attachment's upload).
  tooLarge: 'too_large', typeNotAllowed: 'type_not_allowed',
  // Route 54's refusals.
  runOpen: 'run_open', stage: 'stage',
  // routine_create past the cap; an empty Library upload (row 63).
  routineLimit: 'routine_limit', empty: 'empty',
  // Dictation (row 173): a clip past 60 seconds.
  tooLong: 'too_long', dailyLimit: 'daily_limit',
  // The Tools routes' refusals.
  notConfigured: 'not_configured', notDisconnectable: 'not_disconnectable', notConnected: 'not_connected',
  // Route 87: a team skill whose maker has left can't go back to private.
  noOwner: 'no_owner',
  // Route 87: a skill cap.
  teamSkillLimit: 'team_skill_limit', privateSkillLimit: 'private_skill_limit', skillsRunLimit: 'skills_run_limit', skillsTooLarge: 'skills_too_large',
} as const satisfies Record<string, ErrorReason>
/** A batch answer whose totals no longer match the stored items (its own export, as NOTIFY_REASON's). */
export const TOTALS_CHANGED = 'totals_changed' satisfies ErrorReason
/** An approval past the permission's ceiling for one action (its own export, as TOTALS_CHANGED's). */
export const OVER_LIMIT = 'over_limit' satisfies ErrorReason
/** The store check follows as many rules as it can (its own export, as TOTALS_CHANGED's). */
export const RULES_FULL = 'check_rules_full' satisfies ErrorReason
/**
 * The notice channel list's refusals. Kept apart from REASON because a bundler keeps a used object literal
 * whole: keys added to REASON would ride in Today's first load (some 0.1 KB gzipped), while this export is read only by
 * the Settings page and the demo's lazily loaded channel list. Most of the bundle saving comes from the dynamic imports.
 */
export const NOTIFY_REASON = {
  sharedChannel: 'shared_channel', archived: 'archived', notPublic: 'not_public', notMember: 'not_member', channelNotFound: 'not_found',
  nameTaken: 'name_taken', slackNotConnected: 'slack_not_connected',
} as const satisfies Record<string, ErrorReason>
/** Why the runner didn't save a file the agent made (the `file.refused` event), as the chat names them. */
export const FILE_REFUSAL = {
  tooLarge: 'too_large', tooMany: 'too_many', typeNotAllowed: 'type_not_allowed', saveFailed: 'save_failed', badName: 'bad_name',
} as const satisfies Record<string, FileRefusalReason>
export const RATE_LIMITED = 'rate_limited' satisfies AgentErrorCode
/** The query parameter the sign-in callback puts a failure's code in (`/tools/slack?connect_error=<code>`), kept here so no snake_case string is in src/ (check-icons). */
export const CONNECT_ERROR_PARAM = 'connect_error'
/** Beside it, a `connect_refused` sign-in's reason from the fixed list (shared/connect-reasons.ts), when the hub named one. */
export const CONNECT_REASON_PARAM = 'connect_reason'
/** Beside a refused return, the login server's own `error` code and cut description (shared/vendor-error.ts), for Copy details only. */
export const CONNECT_VENDOR_ERROR_PARAM = 'connect_vendor_error'
export const CONNECT_VENDOR_DETAIL_PARAM = 'connect_vendor_detail'
/** The query parameter Slack's sign-in puts how linking ended in, and the state of a brand with no Slack app yet: kept here as CONNECT_ERROR_PARAM is. */
export const SLACK_LINK_PARAM = 'slack_link' satisfies typeof LINK_PARAM
export const SLACK_NOT_SET_UP = 'not_set_up' satisfies SlackTeammate['state']
/**
 * The refusal the connect screens tell apart (route 160 to 169): a route landed before the package that fills it. Apart
 * from REASON for the reason NOTIFY_REASON gives above (the entry never reads them).
 */
export const CONNECT_REFUSAL = { notBuilt: 'not_built' } as const satisfies Record<string, ErrorReason>

/**
 * Route 87's `no_owner` refusal in plain words: a team skill whose maker's data is deleted can't be switched back to private (it
 * would load in nobody's tasks).
 */
export const BRAND_SKILL_NO_OWNER_TEXT = 'The person who made this skill has left, so with sharing off it would be used in nobody\'s tasks. If the team shouldn\'t use it any more, delete it instead.'
