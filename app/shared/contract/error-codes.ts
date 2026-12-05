// The error codes the client code names in a place where the schema (zod) can't be imported: this file has no imports, so
// it adds nothing to a bundle but the string. Keep each in step with `AgentErrorCodeSchema` in ./common.ts.
// (Also keeps `scripts/check-icons.mjs` from reading a snake_case code in src/ as an icon name.)
import type { AgentErrorCode, ErrorReason } from './common.ts'
import type { FileRefusalReason } from './attachments.ts'

export const NOT_FOUND = 'not_found' satisfies AgentErrorCode
export const CONFLICT = 'conflict' satisfies AgentErrorCode
export const INVALID = 'invalid' satisfies AgentErrorCode
export const FORBIDDEN = 'forbidden' satisfies AgentErrorCode
export const UNAUTHORIZED = 'unauthorized' satisfies AgentErrorCode
/** The reasons the client code names (same reason as above: no snake_case string in src/). */
export const REASON = {
  badType: 'bad_type', wrongScope: 'wrong_scope', alreadyMember: 'already_member', lastAdmin: 'last_admin', grantLive: 'grant_live', notInvited: 'not_invited', removed: 'removed',
  // P3: the refusals the chat client tells apart (p3-design sections 4.3 and 4.9).
  paused: 'paused', draining: 'draining', modelOff: 'model_off', turnEnded: 'turn_ended', providerChanged: 'provider_changed',
  queueFull: 'queue_full', keyReused: 'key_reused', sessionDamaged: 'session_damaged', waitingAnswer: 'waiting_answer',
  tooMany: 'too_many', badName: 'bad_name',
  // Route 39 (an attachment's upload).
  tooLarge: 'too_large', typeNotAllowed: 'type_not_allowed',
  // P4 W2: route 54's refusals.
  runOpen: 'run_open', stage: 'stage',
  // #312 review: routine_create past the cap; an empty Library upload (row 63).
  routineLimit: 'routine_limit', empty: 'empty',
  // Dictation (row 173): a clip past 60 seconds.
  tooLong: 'too_long', dailyLimit: 'daily_limit',
  // P8a P-auth: an Inhouse team sign-in on the brand app.
  wrongKind: 'wrong_kind',
  // P5 (p5-w3): the Tools routes' refusals.
  notConfigured: 'not_configured', notDisconnectable: 'not_disconnectable', notConnected: 'not_connected',
  // P6a W3: a request to the Inhouse team past 50 open ones.
  requestLimit: 'request_limit',
  // P8a D: Export everything's check refused the Inhouse team once its grant ended.
  grantRequired: 'grant_required',
  // A3: a monthly cap above the Inhouse team's ceiling.
  overCeiling: 'over_ceiling',
  // Stage 2 A1 (route 87): a team skill whose maker has left can't go back to private.
  noOwner: 'no_owner',
  // S-34 (route 87): a skill cap.
  teamSkillLimit: 'team_skill_limit', privateSkillLimit: 'private_skill_limit', skillsRunLimit: 'skills_run_limit', skillsTooLarge: 'skills_too_large',
} as const satisfies Record<string, ErrorReason>
/** Stage 1 M3 (N22): a batch answer whose totals no longer match the stored items (its own export, as NOTIFY_REASON's). */
export const TOTALS_CHANGED = 'totals_changed' satisfies ErrorReason
/**
 * P5 (p5-w4): the notice channel list's refusals. Kept apart from REASON because a bundler keeps a used object literal
 * whole: keys added to REASON would ride in Today's first load (some 0.1 KB gzipped), while this export is read only by
 * the Settings page and the demo's lazily loaded channel list. Most of #275's bundle saving is the dynamic imports.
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
/** The query parameter W1's sign-in callback puts a failure's code in (`/tools/slack?connect_error=<code>`), kept here so no snake_case string is in src/ (check-icons). */
export const CONNECT_ERROR_PARAM = 'connect_error'
/**
 * Stage 1 M4-U1: the refusals the connect screens tell apart (route 160 to 169): connecting by address is switched off in this build,
 * and a route landed before the package that fills it. Apart from REASON for the reason NOTIFY_REASON gives above (the entry never reads them).
 */
export const CONNECT_REFUSAL = { off: 'connections_off', notBuilt: 'not_built' } as const satisfies Record<string, ErrorReason>

/**
 * Route 87's `no_owner` refusal in plain words: a team skill whose maker's data is deleted can't be switched back to private (it
 * would load in nobody's chats).
 */
export const BRAND_SKILL_NO_OWNER_TEXT = 'The person who made this skill has left, so with sharing off it would be used in nobody\'s chats. If the team shouldn\'t use it any more, delete it instead.'

/**
 * A monthly cap above the Inhouse team's ceiling, in plain words (A3): the refusal under the cap field and the one route 10
 * gives (`over_ceiling`) say the same (mockup 3A). The page puts "Ask to raise it" after it. `ceiling` is money text ("$500"), named only when it is.
 */
export const overCeilingText = (ceiling: string | undefined, valid: boolean): string =>
  `That's over your plan's ${ceiling !== undefined && valid ? ceiling : 'limit'}, so it isn't saved.`
