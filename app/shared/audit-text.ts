// What an audit line says (p2-design section 8): its `what` and `detail` from the action and its arguments, one function
// for the audit page and the CSV. People are named by their current name, looked up by member id (`name`); a member id
// nobody can name shows as "Former member". A setting shows its value only when the registry, as it is now, marks the
// key audit-safe (a line written under an older registry may hold a value a later one redacts); otherwise none.
import type { AuditArgs, RevokeReason, StoredAuditArgs } from './contract/audit.ts'
import { settingLabel, settingSpec, settingValueLabel } from './contract/settings.ts'
import { PROBLEM_KINDS } from './contract/today-kinds.ts'
import { isCeilingOperation, operationData, OWN_OPERATION, type WriteOperationKey } from './packs/installed.ts'

export interface AuditText {
  what: string
  detail: string
}

const ROLE = { member: 'Member', admin: 'Admin' } as const
const REVIVE = { revived: 'restarted', not_quarantined: 'wasn’t stuck', not_found: 'not found' } as const
const PRIVACY_TOPIC = { 'customers/data_request': 'A customer asked for their data', 'customers/redact': 'A customer asked to be erased', 'shop/redact': 'The store asked to be erased' } as const

/** What a routine edit changed, in a fixed order whatever order the line lists them. */
const CHANGED = { instruction: 'instructions', description: 'description', schedule: 'schedule', missed: 'missed runs' } as const
const CHANGED_ORDER = ['instruction', 'description', 'schedule', 'missed'] as const
const NEED = ['Watch', 'Act', 'Run'] as const
const SET_ASIDE = { snoozed: 'snoozed an item on Today', dismissed: 'dismissed an item on Today', declined: 'declined an item on Today', done: 'marked an item on Today done' } as const
/** A Library file type, in words (the stored type is the sniffer's). */
const FILE_TYPE: Record<string, string> = {
  'application/pdf': 'PDF', 'image/png': 'PNG image', 'image/jpeg': 'JPEG image', 'image/webp': 'WebP image', 'image/gif': 'GIF image',
  'text/csv': 'CSV', 'text/plain': 'Text', 'text/markdown': 'Markdown', 'application/json': 'JSON',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'Spreadsheet',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'Presentation',
}
const files = (n: number) => (n === 1 ? '1 file' : `${n} files`)
/** Bytes as the Library shows a size: B under 1 KB, else KB or MB with one decimal under 10. */
function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const [n, unit] = bytes < 1024 * 1024 ? [bytes / 1024, 'KB'] : [bytes / (1024 * 1024), 'MB']
  return `${n < 10 ? (Math.floor(n * 10) / 10).toString() : Math.floor(n).toString()} ${unit}`
}

/** A connector account as the log names it: its connector's name. */
const CONNECTOR: Record<string, string> = { slack: 'Slack', shopify: 'Shopify' }
/**
 * A connection by address (`mcp:<slug>`) is named by its slug, which an Admin chose (the line holds
 * no name the brand typed).
 */
const connectorName = (accountId: string) => (accountId.startsWith('mcp:') ? `Connected tool ${accountId.slice(4)}` : CONNECTOR[accountId.split(':')[0]!] ?? accountId)
/** Why a connect didn't finish, in a few words; any other code shows as it is. */
const CONNECT_FAILED: Record<string, string> = {
  state_invalid: 'the link was used or expired',
  workspace_mismatch: 'another workspace was chosen',
  scope_mismatch: 'the permissions granted didn’t match',
  connect_stale: 'it was disconnected meanwhile',
  connect_refused: 'the provider refused',
  not_configured: 'it isn’t set up',
  client_fault: 'the login server refused Inhouse’s app',
  needs_key: 'the key was refused',
}

/** Why a notice didn't go, or where it went instead; any other code shows as it is. */
const NOTIFY_DETAIL: Record<string, string> = {
  not_listed: 'the channel isn’t listed',
  shared_channel: 'the channel is shared with another organization',
  archived: 'the channel is archived',
  not_public: 'the channel isn’t public',
  not_member: 'the connected person isn’t in the channel',
  not_found: 'the channel wasn’t found',
  run_cap: 'too many posts in one answer',
  day_cap: 'too many posts today',
  too_long: 'it was too long',
  empty: 'it was empty',
  unknown_member: 'not a member of the team',
  slack_not_connected: 'Slack isn’t connected or is paused',
  slack_unavailable: 'Slack couldn’t be reached',
  rate_limited: 'Slack asked to slow down',
  to_bell: 'sent to the bell until the Act stage',
  channel_to_bell: 'sent to the bell, not Slack',
  slack_off: 'Slack posts are off for now',
  no_alerts_channel: 'no alerts channel is set',
  below_act: 'Slack posts start at the Act stage',
  app_origin_missing: 'the app link isn’t set up at the hub',
}
/** A connection's credential path, its edit's parts in a fixed order, and a tool's change, in words. */
const CONNECTION_PATH = { none: 'no sign-in', signin: 'a sign-in', key: 'a key' } as const
const CONNECTION_CHANGED = { name: 'name', about: 'about line', admin_may_sign_in: 'who may give the login', settings: 'settings' } as const
const CONNECTION_CHANGED_ORDER = ['name', 'about', 'admin_may_sign_in', 'settings'] as const
/** A tool's change in words: one change reads "offered a new tool", a refresh's several "offered 2 new tools and changed 1 tool". */
const TOOL_CHANGE = {
  new: { verb: 'offered', noun: 'new tool', after: '' }, updated: { verb: 'updated', noun: 'tool', after: '' },
  changed: { verb: 'changed', noun: 'tool', after: '' }, gone: { verb: 'dropped', noun: 'tool', after: '' },
  rejected: { verb: 'offered', noun: 'tool', after: ' Inhouse can’t take' },
} as const
const TOOL_CHANGE_ORDER = ['new', 'updated', 'changed', 'gone', 'rejected'] as const
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/**
 * The connected tools' write (`mcp.tool.call`) has no operation data (no ceiling row), so its words are said here, as
 * every audit line has said them; and its old `ceiling.changed` lines say only the one limit it had.
 */
const CONNECTED_TOOL_WORDS = 'Use a write tool in a connected tool'
/** Inhouse's own operation has no data either: a purchase order it keeps, which sends and pays nothing. */
export const OWN_WORDS = 'Make a purchase order'
const CONNECTED_TOOL_LIMITS = { perDay: false, batch: false, money: false } as const
/** What an operation does and in which tool, as the audit line says it (its title from the operation's data). A title that already ends with its tool ("Post messages to Slack") isn't said twice. */
const operation = (op: WriteOperationKey) => {
  if (op === OWN_OPERATION) return OWN_WORDS
  if (!isCeilingOperation(op)) return CONNECTED_TOOL_WORDS
  const d = operationData(op)
  return d.title.endsWith(d.toolLabel) ? d.title : `${d.title} in ${d.toolLabel}`
}
/** Every reason but `removed` (a person removed it, said as its own `what`). Typed so a new reason fails the typecheck. */
const REVOKED: Readonly<Record<Exclude<RevokeReason, 'removed'>, string>> = {
  member_removed: 'its holder left the team',
  role_lowered: 'its holder’s role changed',
  account_disconnected: 'the tool was disconnected',
  account_reconnected: 'the tool was connected again',
  restore: 'the brand’s data was restored from a backup',
  superseded: 'the rules or the tool’s connection changed, and a new one took its place',
  channel_unlisted: 'the channel was taken off the list',
  routine_changed: 'its routine’s instruction changed',
  routine_deleted: 'its routine was deleted',
}
const GUARDRAIL: Record<string, string> = {
  money: 'it moves money', customer: 'it reaches a customer', destructive: 'it can’t be undone', access: 'it changes who has access',
  bulk: 'it changes many records at once', count: 'it’s past an auto-approval limit', unreviewed: 'it isn’t reviewed yet', browser: 'it uses the browser',
}
/** Settings' words for a change that affects a customer who isn't told of it. */
const NOT_TOLD = 'it affects a customer'
const guardrailWords = (guardrail: string, op: WriteOperationKey): string | undefined =>
  op === OWN_OPERATION && guardrail === 'money' ? 'it commits the brand to a purchase' : guardrail === 'customer' && isCeilingOperation(op) && operationData(op).customerNotTold ? NOT_TOLD : GUARDRAIL[guardrail]
const LAPSED: Record<string, string> = {
  paused: 'the agent was paused', restore_hold: 'the brand’s data was being restored', expired: 'no one answered in 7 days',
  over_ceiling: 'this kind of action is turned off', policy_changed: 'the rules changed', account_changed: 'the tool’s connection changed',
  asker_removed: 'the person who asked left the team', approver_not_allowed: 'the approver can no longer approve it',
  channel_not_listed: 'the channel isn’t listed any more', permission_removed: 'the permission was removed', count: 'today’s allowance is used up',
  stale_approval: 'it wasn’t sent in time after the OK',
  chat_deleted: 'the task it was asked in was deleted',
  set_aside: 'its problem was set aside on Today',
  over_limit: 'it’s over the limit set on Shopify’s page in Plugins > Connectors',
  step_stopped: 'a step before it didn’t finish',
  stopped: 'what was already on its way still finishes',
}
const NEEDS_CHECK: Record<string, string> = {
  timeout: 'no answer in time', unknown: 'the tool couldn’t say whether it went out', thrown: 'the call broke off',
  bad_result: 'the answer couldn’t be read', stale: 'it was sending for too long',
  restore: 'the brand’s data was restored from a backup, and it may have gone out since',
  part: 'only part of it was done',
}
/** Why a send failed, from the hub's closed codes; any other code says the tool couldn't do it. */
const FAILED: Record<string, string> = {
  not_configured: 'writing to the tool isn’t set up', paused: 'the tool is paused', credentials_rejected: 'the tool refused the sign-in',
  scope_mismatch: 'the connection’s permissions don’t match what this needs, which an Admin can fix', upstream_rejected: 'the tool refused it', upstream_unavailable: 'the tool couldn’t be reached', upstream_malformed: 'the tool’s answer wasn’t in a form we accept',
  rate_limited: 'the tool asked to slow down', connect_stale: 'the tool’s connection changed', invalid_args: 'the tool refused the details',
  definition_changed: 'the tool changed since it was reviewed', needs_key: 'the tool needs a new key', leak: 'it carried another tool’s data',
  unknown_tool: 'the tool can’t be used for this any more',
}
/** Why a send failed, in our own words for its closed code: Activity's line and an action's resume turn say the same. */
export const failedWhy = (code: string): string => FAILED[code] ?? 'the tool couldn’t do it'
const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

type CeilingValues = { enabled: boolean; perDayMax: number; unitsMax: number; bulkThreshold: number; batchMax: number }
/**
 * An operation's ceiling in plain words, only the values that apply to it. Counts only, so the line
 * holds nothing a person typed; a money limit says it's in the shop's minor currency units (the line has no currency).
 */
function ceilingWords(op: WriteOperationKey, v: CeilingValues): string {
  if (!v.enabled) return 'off'
  // Which values apply comes from the operation's data (shared/packs).
  const applies = isCeilingOperation(op) ? operationData(op).limits : CONNECTED_TOOL_LIMITS
  return [
    'on',
    ...(applies.perDay ? [`up to ${thousands(v.perDayMax)} a day`] : []),
    applies.money ? `${thousands(v.unitsMax)} at most in one call, in the shop’s minor currency units` : `${thousands(v.unitsMax)} at most in one call`,
    ...(applies.batch ? [`an exact approval past ${v.bulkThreshold} at once`, `up to ${thousands(v.batchMax)} in one batch`] : []),
  ].join(', ')
}
const QUESTION_ASKED = { owner: 'Asked the person in the task', creator: 'Asked the routine’s creator', admins: 'Asked the admins' } as const
const ANSWERED = { once: 'allowed an action once', always: 'allowed an action and said always allow', approve: 'approved an action', deny: 'declined an action' } as const

/**
 * `name(id)`: the member's current name, or null when the id names no member. `routine(id)`: the routine's current name,
 * or null when it is gone; a line that only says what someone did to a routine names it, so two of them read apart.
 * `unreviewed(id)`: whether the action's card is still stored and doesn't say Inhouse reviewed its tool. The line stores
 * only the guardrail, which is `unreviewed` for every connected tool, so without the card it can't say the tool isn't.
 */
export function auditText(
  args: AuditArgs | StoredAuditArgs, name: (memberId: string) => string | null, routine: (routineId: string) => string | null = () => null, unreviewed: (actionId: string) => boolean = () => false,
): AuditText {
  const who = (id: string) => name(id) ?? 'Former member'
  const named = (routineId: string) => routine(routineId) ?? ''
  switch (args.action) {
    // A stored line this version can't read (server/db/audit-read.ts): shown with its kind, never dropped.
    case 'unreadable': return { what: args.known ? 'made a change this version can’t show' : 'made a change this version no longer describes', detail: args.storedAction }
    case 'member.invited': return { what: 'invited a member', detail: `${who(args.memberId)} as ${ROLE[args.role]}` }
    case 'member.reinvited': return { what: 'invited a member again', detail: `${who(args.memberId)} as ${ROLE[args.role]}` }
    case 'member.bound': return { what: 'joined the team', detail: args.replaces ? 'Signed in with a new account' : '' }
    case 'member.restored': return { what: 'rejoined the team', detail: '' }
    case 'member.role_changed': return { what: 'changed a role', detail: `${who(args.memberId)}: ${ROLE[args.from]} → ${ROLE[args.to]}` }
    case 'member.removed': return { what: 'removed a member', detail: who(args.memberId) }
    case 'setting.changed': {
      let value: string
      if (args.value === null) value = 'reset'
      else if (args.redacted || args.value === undefined || !settingSpec(args.key)?.auditSafe) value = 'changed (not shown)'
      else if (typeof args.value === 'boolean') value = args.value ? 'on' : 'off'
      else if (/^a:/.test(args.key) && args.value !== 'anyone') value = who(args.value)
      else value = settingValueLabel(args.key, args.value)
      return { what: 'changed a setting', detail: `${settingLabel(args.key) ?? args.key}: ${value}` }
    }
    case 'photo.changed': return { what: 'changed their photo', detail: '' }
    case 'photo.removed': return { what: 'removed their photo', detail: '' }
    case 'logo.changed': return { what: 'changed the brand logo', detail: '' }
    case 'logo.removed': return { what: 'removed the brand logo', detail: '' }
    case 'agent.paused': return { what: 'paused the agent', detail: '' }
    case 'agent.resumed': return { what: 'resumed the agent', detail: '' }
    case 'memory.forgotten': return { what: 'forgot a team memory', detail: '' }
    case 'memory.restored': return { what: 'brought back a team memory', detail: 'It waits for an admin’s OK' }
    case 'ops_task_revive': return { what: 'restarted a stuck background task', detail: `${args.kind}: ${REVIVE[args.result]} (release job)` }
    // The stored line holds no routine name, instruction, file name or item title: a routine is named as it is called now.
    case 'routine.created': return { what: 'set up a routine', detail: args.need === undefined ? '' : `Needs the ${NEED[args.need]} stage` }
    case 'routine.updated': return { what: 'changed a routine', detail: CHANGED_ORDER.filter(c => args.changed.includes(c)).map(c => CHANGED[c]).join(', ').replace(/^./, c => c.toUpperCase()) }
    case 'routine.enabled': return { what: args.on ? 'turned a routine on' : 'turned a routine off', detail: named(args.routineId) }
    case 'routine.deleted': return { what: 'deleted a routine', detail: named(args.routineId) }
    case 'routine.restored': return { what: 'brought back a routine', detail: named(args.routineId) }
    case 'routine.purged': return { what: 'removed a deleted routine for good', detail: named(args.routineId) }
    case 'routine.run_now': return { what: 'ran a routine now', detail: named(args.routineId) }
    case 'library.uploaded': return { what: 'added a file to the Library', detail: `${FILE_TYPE[args.contentType] ?? args.contentType}, ${size(args.bytes)}` }
    case 'library.deleted': return { what: 'deleted Library files', detail: files(args.fileIds.length) }
    case 'library.restored': return { what: 'brought back Library files', detail: files(args.fileIds.length) }
    case 'today.set_aside': return args.reason === null ? { what: 'put back an item on Today', detail: '' } : { what: SET_ASIDE[args.reason], detail: '' }
    case 'today.rule_added': return { what: 'added a rule to the store check', detail: PROBLEM_KINDS[args.kind].name }
    case 'today.rule_removed': return { what: 'removed a rule from the store check', detail: PROBLEM_KINDS[args.kind].name }
    case 'restore.confirmed': return { what: 'confirmed a restore from a backup', detail: `Approved by ${who(args.approvedBy)}${args.membersReviewed ? ', member list reviewed' : ''}` }
    case 'restore.member_placeholder': return { what: 'kept a former member’s history after a restore', detail: who(args.memberId) }
    // The topic only: the line never says whom a request was about.
    case 'privacy.requested': return { what: 'received a privacy request from Shopify', detail: args.parsed ? PRIVACY_TOPIC[args.topic] : `${PRIVACY_TOPIC[args.topic]} (couldn’t be read)` }
    case 'privacy.closed': return { what: 'closed a privacy request from Shopify', detail: `${PRIVACY_TOPIC[args.topic]} (release job)` }
    case 'tools.connect_start': return { what: 'started connecting a tool', detail: connectorName(args.accountId) }
    case 'tools.connect':
      return args.outcome === 'ok'
        ? { what: 'connected a tool', detail: connectorName(args.accountId) }
        : { what: 'couldn’t connect a tool', detail: `${connectorName(args.accountId)}: ${CONNECT_FAILED[args.outcome] ?? args.outcome}` }
    case 'tools.pause': return { what: args.paused ? 'paused a tool' : 'resumed a tool', detail: connectorName(args.accountId) }
    case 'tools.disconnect':
      return { what: 'disconnected a tool', detail: args.revoked ? connectorName(args.accountId) : `${connectorName(args.accountId)}: its access wasn’t removed on the tool’s side, so remove the app there too` }
    // Never the notice's text or title: the line holds neither.
    case 'notify.send': {
      if (args.target === 'unlisted') return { what: 'a notice didn’t go out', detail: 'Slack: a channel that isn’t listed' }
      const where = args.kind === 'slack' ? 'Slack' : args.target === 'admins' ? 'the admins’ bell' : `${who(args.target)}’s bell`
      const why = args.detail ? NOTIFY_DETAIL[args.detail] ?? args.detail : ''
      if (args.outcome === 'posted') return { what: args.kind === 'slack' ? 'posted a notice to Slack' : 'sent a notice to the bell', detail: args.detail === 'to_bell' || args.detail === 'channel_to_bell' ? `${where}: ${why}` : where }
      if (args.outcome === 'unknown') return { what: 'may have posted a notice', detail: `${where}: no answer, not retried` }
      return { what: 'a notice didn’t go out', detail: why ? `${where}: ${why}` : where }
    }
    case 'notify.channels': {
      const parts = [args.added.length ? `${plural(args.added.length, 'channel')} added` : '', args.removed.length ? `${plural(args.removed.length, 'channel')} removed` : '']
      if (args.alerts !== undefined) parts.push(args.alerts === null ? 'no alerts channel' : 'alerts channel set')
      if (args.summary !== undefined) parts.push(args.summary === null ? 'morning summary off' : 'morning summary channel set')
      return { what: 'changed the Slack channels for notices', detail: parts.filter(Boolean).join(', ') }
    }
    case 'slack.settings': {
      const parts = [args.on ? 'on' : 'off', args.added.length ? `${plural(args.added.length, 'channel')} added` : '', args.removed.length ? `${plural(args.removed.length, 'channel')} removed` : '']
      return { what: 'changed Inhouse in Slack', detail: parts.filter(Boolean).join(', ') }
    }
    case 'slack.linked': return { what: 'linked their Slack account', detail: '' }
    case 'slack.unlinked': return { what: 'unlinked their Slack account', detail: '' }
    // Never the fact's or the request's text, and no revision number: the line keeps those for the record.
    case 'memory.approved': return { what: 'approved a team memory', detail: '' }
    case 'memory.rejected': return { what: 'rejected a team memory', detail: '' }
    case 'memory.proposal_ended': return { what: 'replaced or took back a proposed change to a team memory', detail: '' }
    // Never the skill's name, description or instructions.
    case 'brand_skill.created': return { what: 'made a skill in a task', detail: '' }
    case 'brand_skill.changed': return { what: 'changed a skill in a task', detail: '' }
    case 'brand_skill.deleted': return { what: 'deleted a skill', detail: '' }
    case 'brand_skill.shared': return { what: 'shared a skill with the whole team', detail: '' }
    case 'brand_skill.unshared': return { what: 'stopped sharing a skill with the team', detail: '' }
    // Never an action's arguments, a card's words, a question or its answer: the lines hold none.
    case 'permission.granted':
      return {
        what: 'let the agent act without asking',
        detail: args.holder === 'brand' ? `${operation(args.operation)}, ${args.routineId ? 'for the morning summary' : 'for the whole team'}` : args.routineId ? `${operation(args.operation)}, for one routine` : operation(args.operation),
      }
    case 'permission.revoked':
      return args.reason === 'removed'
        ? { what: 'removed a permission', detail: operation(args.operation) }
        : { what: 'a permission ended', detail: `${operation(args.operation)}: ${REVOKED[args.reason]}` }
    case 'action.requested':
      if (args.verdict === 'run') return { what: 'the agent acted under a permission', detail: operation(args.operation) }
      if (args.guardrail === 'unreviewed' && !unreviewed(args.actionId)) return { what: 'the agent asked for an approval', detail: `${operation(args.operation)}: needs an exact approval` }
      return { what: 'the agent asked for an approval', detail: args.guardrail ? `${operation(args.operation)}: needs an exact approval, ${guardrailWords(args.guardrail, args.operation)}` : operation(args.operation) }
    case 'action.answered': return { what: ANSWERED[args.choice], detail: '' }
    case 'action.undone': return { what: 'undid an action before it went out', detail: '' }
    case 'action.withdrawn': return { what: args.by === 'agent' ? 'the agent withdrew an action' : 'withdrew an action', detail: '' }
    case 'action.lapsed':
      if (args.reason === 'stopped') return { what: 'stopped the rest of a bulk change', detail: LAPSED.stopped }
      return args.reason === 'expired' ? { what: 'an action expired', detail: LAPSED.expired } : { what: 'an approval lapsed', detail: LAPSED[args.reason] }
    case 'action.sent': return { what: 'an action was completed', detail: '' }
    case 'action.failed': return { what: 'an action didn’t go out', detail: failedWhy(args.code) }
    case 'action.needs_check': return { what: 'an action needs a check', detail: NEEDS_CHECK[args.why] }
    case 'action.handed_over': return { what: 'an approval went to the admins', detail: 'The person who asked can no longer approve this tool’s changes' }
    case 'action.resolved': return { what: args.part ? 'saw that an action was only partly done' : args.outcome === 'sent' ? 'confirmed an action was completed' : 'confirmed an action didn’t go out', detail: '' }
    case 'question.asked': return { what: 'the agent asked a question', detail: QUESTION_ASKED[args.askedOf] }
    case 'question.answered': return { what: 'answered a question', detail: '' }
    case 'question.expired': return { what: 'a question expired', detail: 'No one answered in 7 days' }
    case 'ceiling.changed': return { what: 'changed what the agent can do', detail: `${operation(args.operation)}: ${ceilingWords(args.operation, args.new)}${args.old === null ? '' : ` (was ${ceilingWords(args.operation, args.old)})`}` }
    case 'data.exported': return { what: 'downloaded all brand data', detail: `${String(args.items).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} ${args.items === 1 ? 'item' : 'items'}` }
    // The slug, closed words and counts only: never an address, a typed name or a server's text.
    case 'connection.prepared': return { what: 'prepared a tool to connect', detail: `${connectorName(args.accountId)}: ${CONNECTION_PATH[args.path]}` }
    case 'connection.changed':
      return { what: 'changed a connected tool', detail: `${connectorName(args.accountId)}: ${CONNECTION_CHANGED_ORDER.filter(c => args.changed.includes(c)).map(c => CONNECTION_CHANGED[c]).join(', ')}` }
    case 'connection.trusted': return { what: args.trusted ? 'turned on sharing other tools’ data with a connected tool' : 'turned off sharing other tools’ data with a connected tool', detail: connectorName(args.accountId) }
    case 'connection.credential':
      return args.outcome === 'ok'
        ? { what: args.kind === 'key' ? 'gave a connected tool its key' : 'gave a connected tool its app', detail: connectorName(args.accountId) }
        : { what: args.kind === 'key' ? 'couldn’t give a connected tool its key' : 'couldn’t give a connected tool its app', detail: `${connectorName(args.accountId)}: ${CONNECT_FAILED[args.outcome] ?? args.outcome}` }
    case 'connection.tools_confirmed':
      return { what: 'reviewed a connected tool’s tools', detail: `${connectorName(args.accountId)}: ${args.read} to read, ${args.write} to write, ${args.off} off` }
    case 'connection.tool_changed': {
      const w = TOOL_CHANGE[args.change]
      return { what: `a connected tool ${w.verb} a ${w.noun}${w.after}`, detail: `${connectorName(args.accountId)}: ${args.tool}` }
    }
    case 'connection.tools_updated': return { what: `a connected tool updated ${plural(args.count, 'tool')}`, detail: connectorName(args.accountId) }
    case 'connection.removed':
      return {
        what: args.retry ? 'finished removing a connected tool whose owner left or is no longer an admin' : 'removed a connected tool',
        detail: args.revoked ? connectorName(args.accountId) : `${connectorName(args.accountId)}: its login wasn’t removed on the tool’s side, so remove the app there too`,
      }
  }
}

/**
 * One refresh's tool changes on one connection as the page shows them: one line, "a connected tool added 4 tools and
 * changed 1", naming the tools in the detail. Only the page joins them; the CSV keeps a line per change.
 */
export function toolChangesText(accountId: string, changes: readonly { change: keyof typeof TOOL_CHANGE; tool: string }[]): AuditText {
  const parts = TOOL_CHANGE_ORDER.map(c => [TOOL_CHANGE[c], changes.filter(x => x.change === c).length] as const).filter(([, n]) => n > 0)
    .map(([w, n]) => `${w.verb} ${plural(n, w.noun)}${w.after}`)
  const said = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]
  return { what: `a connected tool ${said}`, detail: `${connectorName(accountId)}: ${changes.map(x => x.tool).join(', ')}` }
}
