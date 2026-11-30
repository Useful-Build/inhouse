// What an audit line says (p2-design section 8): its `what` and `detail` from the action and its arguments, one function
// for the audit page and the CSV. People are named by their current name, looked up by member id (`name`); a member id
// nobody can name shows as "Former member". A setting shows its value only when the registry, as it is now, marks the
// key audit-safe (a line written under an older registry may hold a value a later one redacts); otherwise none.
import type { AuditArgs, RevokeReason } from './contract/audit.ts'
import { settingLabel, settingSpec } from './contract/settings.ts'

export interface AuditText {
  what: string
  detail: string
}

const ROLE = { member: 'Member', admin: 'Admin' } as const
const REVIVE = { revived: 'restarted', not_quarantined: 'wasn’t stuck', not_found: 'not found' } as const
const PRIVACY_TOPIC = { 'customers/data_request': 'A customer asked for their data', 'customers/redact': 'A customer asked to be erased', 'shop/redact': 'The store asked to be erased' } as const

const ROUTE: Record<string, string> = {
  '/api/members': 'The team',
  '/api/members/:id/photo': "A member's photo",
  '/api/audit': 'The audit log',
  '/api/audit/export.csv': 'The audit log export',
  '/api/chats': 'The chat list',
  '/api/chats/:id': 'A chat',
  '/api/runs/active': 'The running answers',
  '/api/traces/:id': "An answer's steps",
  '/api/socket': 'A live answer',
  '/api/chats/:id/files': "A chat's files",
  '/api/files/:fileId': 'A file',
  '/api/memory': 'Memory',
  '/api/memory/brand/:id/forgotten': 'Team memory',
  // P4 (wave-4 PR0).
  '/api/routines': 'Routines',
  '/api/today': 'Today',
  '/api/activity': 'Activity',
  '/api/library': 'The Library',
  '/api/library/:id/download': 'A Library file',
  '/api/routines/:id/runs': "A routine's runs",
  '/api/routines/:id/enabled': 'A routine',
  '/api/routines/:id/run': 'A routine',
  '/api/routines/:id/delete': 'A routine',
  '/api/routines/:id/restore': 'A routine',
  '/api/today/:id/aside': 'An item on Today',
  '/api/library/delete': 'The Library',
  '/api/library/restore': 'The Library',
  // P6a (PR0).
  '/api/memory/waiting': 'Team memory waiting for an OK',
  '/api/memory/brand/:id/approved': 'Team memory',
  // P6a brand skills (route 84).
  '/api/skills/:name': 'A skill',
  // P8a D (route 95).
  '/api/data-access/export': 'Export everything',
  // P8a D (route 96).
  '/api/data-access/export/check': 'The size of Export everything',
  // Stage 1 M5 (routes 183 to 187).
  '/api/watchlist': 'The watchlist',
  '/api/watchlist/:id': 'A watchlist check',
  '/api/watchlist/:id/accept': 'A watchlist check',
  '/api/watchlist/:id/decline': 'A watchlist check',
}

/** P4: what a routine edit changed, in a fixed order whatever order the line lists them. */
const CHANGED = { instruction: 'instructions', schedule: 'schedule', missed: 'missed runs' } as const
const CHANGED_ORDER = ['instruction', 'schedule', 'missed'] as const
const NEED = ['Watch', 'Act', 'Run'] as const
const SET_ASIDE = { snoozed: 'snoozed an item on Today', dismissed: 'dismissed an item on Today', declined: 'declined an item on Today' } as const
/** P4: a Library file type, in words (the stored type is the sniffer's, from P3's list). */
const FILE_TYPE: Record<string, string> = {
  'application/pdf': 'PDF', 'image/png': 'PNG image', 'image/jpeg': 'JPEG image', 'image/webp': 'WebP image',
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

/** A connector account as the log names it: its connector's name (P5 W1). */
const CONNECTOR: Record<string, string> = { slack: 'Slack', shopify: 'Shopify' }
/**
 * Stage 1 M4: a connection by address (`mcp:<slug>`) is named by its slug, which the Inhouse team chose (the line holds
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
  // Stage 1 M4 (M4-A)
  client_fault: 'the login server refused Inhouse’s app',
  needs_key: 'the key was refused',
  connections_off: 'connections are off for now',
  // Stage 1 M5 (M5-A)
  unattended_refused: 'a background run can’t use that',
}

/** Why a notice didn't go, or where it went instead (P5 W4); any other code shows as it is. */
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
/** Stage 1 M4: a connection's credential path, its edit's parts in a fixed order, and a tool's change, in words. */
const CONNECTION_PATH = { none: 'no sign-in', signin: 'a sign-in', key: 'a key' } as const
const CONNECTION_CHANGED = { name: 'name', about: 'about line', admin_may_sign_in: 'who may give the login', settings: 'settings' } as const
const CONNECTION_CHANGED_ORDER = ['name', 'about', 'admin_may_sign_in', 'settings'] as const
const TOOL_CHANGE = {
  new: 'a connected tool offered a new tool', changed: 'a connected tool changed a tool', gone: 'a connected tool dropped a tool',
  rejected: 'a connected tool offered a tool Inhouse can’t take',
} as const
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** P6a: a team request's kind, as the Inhouse team window names it. */
const REQUEST_KIND = { tool: 'New tool', job: 'New job', change: 'Change something', bug: 'Bug report', feedback: 'Feedback' } as const
const REQUEST_STATUS = { done: 'marked a request done', declined: 'declined a request', withdrawn: 'withdrew a request' } as const

const hours = (h: number) => (h === 1 ? '1 hour' : `${h} hours`)

/** Stage 1 M2: what each write operation does, as a person reads it (the audit log and the permissions list). */
export const OPERATION_TITLE: Readonly<Record<'shopify.order.tag_add' | 'slack.channel.post' | 'shopify.order.tag_remove' | 'shopify.draft_order.create'
  | 'shopify.inventory.restock' | 'shopify.inventory.reduce' | 'shopify.refund.create' | 'mcp.tool.call', string>> = {
  'shopify.order.tag_add': 'Add tags to orders',
  'slack.channel.post': 'Post messages to a channel',
  'shopify.order.tag_remove': 'Remove tags from orders',
  'shopify.draft_order.create': 'Create draft orders',
  'shopify.inventory.restock': 'Add stock', // M3-S2
  'shopify.inventory.reduce': 'Remove stock', // M3-S2
  'shopify.refund.create': 'Refund orders', // M3-S2
  'mcp.tool.call': 'Use a write tool', // M4-W2
}
const OPERATION_TOOL = {
  'shopify.order.tag_add': 'Shopify', 'slack.channel.post': 'Slack', 'shopify.order.tag_remove': 'Shopify', 'shopify.draft_order.create': 'Shopify',
  'shopify.inventory.restock': 'Shopify', 'shopify.inventory.reduce': 'Shopify', 'shopify.refund.create': 'Shopify',
  'mcp.tool.call': 'a connected tool',
} as const
const operation = (op: keyof typeof OPERATION_TITLE) => `${OPERATION_TITLE[op]} in ${OPERATION_TOOL[op]}`
/** Every reason but `removed` (a person removed it, said as its own `what`). Typed so a new reason fails the typecheck. */
const REVOKED: Readonly<Record<Exclude<RevokeReason, 'removed'>, string>> = {
  member_removed: 'its holder left the team',
  role_lowered: 'its holder’s role changed',
  account_disconnected: 'the tool was disconnected',
  account_reconnected: 'the tool was connected again',
  restore: 'the brand’s data was restored from a backup',
  superseded: 'the rules or the tool’s connection changed, and a new one took its place',
  channel_unlisted: 'the channel was taken off the list',
  check_removed: 'the check it belonged to was removed', // M5-A
}
const GUARDRAIL: Record<string, string> = {
  money: 'it moves money', customer: 'it reaches a customer', destructive: 'it can’t be undone', access: 'it changes who has access',
  bulk: 'it changes more than 5 records', count: 'today’s allowance is used up', unreviewed: 'it isn’t reviewed yet', browser: 'it uses the browser',
}
const LAPSED: Record<string, string> = {
  paused: 'the agent was paused', restore_hold: 'the brand’s data was being restored', expired: 'no one answered in 7 days',
  over_ceiling: 'this kind of action is turned off', policy_changed: 'the rules changed', account_changed: 'the tool’s connection changed',
  asker_removed: 'the person who asked left the team', approver_not_allowed: 'the approver can no longer approve it',
  channel_not_listed: 'the channel isn’t listed any more', permission_removed: 'the permission was removed', count: 'today’s allowance is used up',
  stale_approval: 'it wasn’t sent in time after the OK',
  chat_deleted: 'the chat it was asked in was deleted',
  over_limit: 'it’s over the limit the Inhouse team set',
  // Stage 1 M5 (M5-A)
  proactive_off: 'Proactive was turned off', quiet_hours: 'it reached its send in quiet hours',
}
const NEEDS_CHECK: Record<string, string> = {
  timeout: 'no answer in time', unknown: 'the tool couldn’t say whether it went out', thrown: 'the call broke off',
  bad_result: 'the answer couldn’t be read', stale: 'it was sending for too long',
  restore: 'the brand’s data was restored from a backup, and it may have gone out since',
}
/** Why a send failed, from the hub's closed codes; any other code says the tool couldn't do it. */
const FAILED: Record<string, string> = {
  not_configured: 'writing to the tool isn’t set up', paused: 'the tool is paused', credentials_rejected: 'the tool refused the sign-in',
  scope_mismatch: 'the connection can’t do this', upstream_rejected: 'the tool refused it', upstream_unavailable: 'the tool couldn’t be reached',
  rate_limited: 'the tool asked to slow down', connect_stale: 'the tool’s connection changed', invalid_args: 'the tool refused the details',
  // Stage 1 M4 (M4-A)
  definition_changed: 'the tool changed since it was reviewed', needs_key: 'the tool needs a new key', leak: 'it carried another tool’s data',
  // Stage 1 M5 (M5-A)
  unattended_refused: 'a background run can’t use that',
}
const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')

/**
 * Stage 1 M3 (N24, N26): which ceiling values mean something for each operation, as the ceiling screen's `applies` and
 * `measure` say them. `perDay`: a grant can cover it (no effect flag). `batch`: its calls can become a batch. `money`:
 * its units are the shop's minor currency units. The operation that adds an entry adds its line here (as it does to
 * `OPERATION_TITLE`); server/outbox/operations/operations.test.ts checks every line against the operation table.
 */
export const OPERATION_LIMITS: Readonly<Record<keyof typeof OPERATION_TITLE, { perDay: boolean; batch: boolean; money: boolean }>> = {
  'shopify.order.tag_add': { perDay: true, batch: true, money: false },
  'slack.channel.post': { perDay: true, batch: false, money: false },
  'shopify.order.tag_remove': { perDay: true, batch: true, money: false },
  'shopify.draft_order.create': { perDay: true, batch: true, money: false },
  'shopify.inventory.restock': { perDay: true, batch: true, money: false }, // M3-S2
  'shopify.inventory.reduce': { perDay: false, batch: false, money: false }, // M3-S2
  'shopify.refund.create': { perDay: false, batch: false, money: true }, // M3-S2
  'mcp.tool.call': { perDay: false, batch: false, money: false }, // M4-W2
}

type CeilingValues = { enabled: boolean; perDayMax: number; unitsMax: number; bulkThreshold: number; batchMax: number }
/**
 * Stage 1 M3 (N26): an operation's ceiling in plain words, only the values that apply to it. Counts only, so the line
 * holds nothing a person typed; a money limit says it's in the shop's minor currency units (the line has no currency).
 */
function ceilingWords(op: keyof typeof OPERATION_TITLE, v: CeilingValues): string {
  if (!v.enabled) return 'off'
  const applies = OPERATION_LIMITS[op]
  return [
    'on',
    ...(applies.perDay ? [`up to ${thousands(v.perDayMax)} a day`] : []),
    applies.money ? `${thousands(v.unitsMax)} at most in one call, in the shop’s minor currency units` : `${thousands(v.unitsMax)} at most in one call`,
    ...(applies.batch ? [`an exact approval past ${v.bulkThreshold} at once`, `up to ${thousands(v.batchMax)} in one batch`] : []),
  ].join(', ')
}
const QUESTION_ASKED = { owner: 'Asked the person in the chat', creator: 'Asked the routine’s creator', admins: 'Asked the admins' } as const
const ANSWERED = {
  once: 'allowed an action once', always: 'allowed an action and said always allow', approve: 'approved an action', deny: 'declined an action',
  always_background: 'allowed an action and said always allow in background work', // M5-A
} as const
/** Stage 1 M5 (N71): what a Proactive settings edit and a check's edit changed, in a fixed order. */
const PROACTIVE_CHANGED = { budget: 'budget', quiet_hours: 'quiet hours', brief_at: 'brief time' } as const
const PROACTIVE_CHANGED_ORDER = ['budget', 'quiet_hours', 'brief_at'] as const
const WATCH_CHANGED = { name: 'name', every: 'how often', urgent: 'urgent', may_act: 'may act', enabled: 'on or off' } as const
const WATCH_CHANGED_ORDER = ['name', 'every', 'urgent', 'may_act', 'enabled'] as const
const WATCH_MODE = { threshold: 'a rule alone', triage: 'a rule and a second look' } as const

/** `name(id)`: the member's current name, or null when the id names no member. */
export function auditText(args: AuditArgs, name: (memberId: string) => string | null): AuditText {
  const who = (id: string) => name(id) ?? 'Former member'
  switch (args.action) {
    case 'member.invited': return { what: 'invited a member', detail: `${who(args.memberId)} as ${ROLE[args.role]}` }
    case 'member.reinvited': return { what: 'invited a member again', detail: `${who(args.memberId)} as ${ROLE[args.role]}` }
    case 'member.bound': return { what: 'joined the team', detail: args.replaces ? 'Signed in with a new account' : '' }
    case 'member.restored': return { what: 'rejoined the team', detail: '' }
    case 'member.role_changed': return { what: 'changed a role', detail: `${who(args.memberId)}: ${ROLE[args.from]} → ${ROLE[args.to]}` }
    case 'member.removed': return { what: 'removed a member', detail: who(args.memberId) }
    case 'inhouse.first_sign_in': return { what: 'signed in for the first time', detail: 'Inhouse team' }
    case 'setting.changed': {
      let value: string
      if (args.value === null) value = 'reset'
      else if (args.redacted || args.value === undefined || !settingSpec(args.key)?.auditSafe) value = 'changed (not shown)'
      else if (typeof args.value === 'boolean') value = args.value ? 'on' : 'off'
      else if (/^a:/.test(args.key) && args.value !== 'anyone') value = who(args.value)
      else value = args.value
      return { what: 'changed a setting', detail: `${settingLabel(args.key) ?? args.key}: ${value}` }
    }
    case 'photo.changed': return { what: 'changed their photo', detail: '' }
    case 'photo.removed': return { what: 'removed their photo', detail: '' }
    case 'grant.created': return { what: 'gave the Inhouse team access', detail: hours(args.hours) }
    case 'grant.ended': return { what: 'ended the Inhouse team’s access', detail: '' }
    case 'grant.expired': return { what: 'Inhouse team access ended', detail: 'Its time ran out' }
    case 'support.access': return { what: args.method === 'GET' ? 'looked at brand data' : 'changed brand data', detail: ROUTE[args.route] ?? args.route }
    case 'agent.paused': return { what: 'paused the agent', detail: '' }
    case 'agent.resumed': return { what: 'resumed the agent', detail: '' }
    case 'support.attach': return { what: 'watched a live answer', detail: '' }
    case 'memory.forgotten': return { what: 'forgot a team memory', detail: '' }
    case 'memory.restored': return { what: 'brought back a team memory', detail: 'It waits for an admin’s OK' }
    case 'ops_task_revive': return { what: 'restarted a stuck background task', detail: `${args.kind}: ${REVIVE[args.result]} (release job)` }
    // P4 (wave-4 PR0). Never a routine name, an instruction, a file name or an item title: the line holds none.
    case 'routine.created': return { what: 'set up a routine', detail: args.need === undefined ? '' : `Needs the ${NEED[args.need]} stage` }
    case 'routine.updated': return { what: 'changed a routine', detail: CHANGED_ORDER.filter(c => args.changed.includes(c)).map(c => CHANGED[c]).join(', ').replace(/^./, c => c.toUpperCase()) }
    case 'routine.enabled': return { what: args.on ? 'turned a routine on' : 'turned a routine off', detail: '' }
    case 'routine.deleted': return { what: 'deleted a routine', detail: '' }
    case 'routine.restored': return { what: 'brought back a routine', detail: '' }
    case 'routine.run_now': return { what: 'ran a routine now', detail: '' }
    case 'library.uploaded': return { what: 'added a file to the Library', detail: `${FILE_TYPE[args.contentType] ?? args.contentType}, ${size(args.bytes)}` }
    case 'library.deleted': return { what: 'deleted Library files', detail: files(args.fileIds.length) }
    case 'library.restored': return { what: 'brought back Library files', detail: files(args.fileIds.length) }
    case 'today.set_aside': return args.reason === null ? { what: 'put back an item on Today', detail: '' } : { what: SET_ASIDE[args.reason], detail: '' }
    case 'restore.confirmed': return { what: 'confirmed a restore from a backup', detail: `Approved by ${who(args.approvedBy)}` }
    case 'restore.member_placeholder': return { what: 'kept a former member’s history after a restore', detail: who(args.memberId) }
    // P8a F2. The topic only: the line never says whom a request was about.
    case 'privacy.requested': return { what: 'received a privacy request from Shopify', detail: args.parsed ? PRIVACY_TOPIC[args.topic] : `${PRIVACY_TOPIC[args.topic]} (couldn’t be read)` }
    case 'privacy.closed': return { what: 'closed a privacy request from Shopify', detail: `${PRIVACY_TOPIC[args.topic]} (release job)` }
    // P5 (p5-w1)
    case 'tools.connect_start': return { what: 'started connecting a tool', detail: connectorName(args.accountId) }
    case 'tools.connect':
      return args.outcome === 'ok'
        ? { what: 'connected a tool', detail: connectorName(args.accountId) }
        : { what: 'couldn’t connect a tool', detail: `${connectorName(args.accountId)}: ${CONNECT_FAILED[args.outcome] ?? args.outcome}` }
    // P5 (p5-w3)
    case 'tools.pause': return { what: args.paused ? 'paused a tool' : 'resumed a tool', detail: connectorName(args.accountId) }
    case 'tools.disconnect':
      return { what: 'disconnected a tool', detail: args.revoked ? connectorName(args.accountId) : `${connectorName(args.accountId)}: its access wasn’t removed on the tool’s side, so remove the app there too` }
    // P5 (p5-w4). Never the notice's text or title: the line holds neither.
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
      return { what: 'changed the Slack channels for notices', detail: parts.filter(Boolean).join(', ') }
    }
    // P6a (PR0). Never the fact's or the request's text, and no revision number: the line keeps those for the record.
    case 'memory.approved': return { what: 'approved a team memory', detail: '' }
    case 'memory.rejected': return { what: 'rejected a team memory', detail: '' }
    case 'team_request.created': return { what: 'sent the Inhouse team a request', detail: REQUEST_KIND[args.kind] }
    case 'team_request.status': return { what: REQUEST_STATUS[args.status], detail: '' }
    // P6a brand skills. Never the skill's name, description or instructions.
    case 'brand_skill.created': return { what: 'made a skill in a chat', detail: '' }
    case 'brand_skill.changed': return { what: 'changed a skill in a chat', detail: '' }
    case 'brand_skill.deleted': return { what: 'deleted a skill', detail: '' }
    // Stage 1 M2. Never an action's arguments, a card's words, a question or its answer: the lines hold none.
    case 'permission.granted':
      return {
        what: args.runsIn === 'background' ? 'let the agent act without asking in background work' : 'let the agent act without asking',
        detail: args.holder === 'brand' ? `${operation(args.operation)}, for the whole team` : operation(args.operation),
      }
    case 'permission.revoked':
      return args.reason === 'removed'
        ? { what: 'removed a permission', detail: operation(args.operation) }
        : { what: 'a permission ended', detail: `${operation(args.operation)}: ${REVOKED[args.reason]}` }
    case 'action.requested':
      if (args.verdict === 'run') return { what: 'the agent acted under a permission', detail: operation(args.operation) }
      return { what: 'the agent asked for an approval', detail: args.guardrail ? `${operation(args.operation)}: needs an exact approval, ${GUARDRAIL[args.guardrail]}` : operation(args.operation) }
    case 'action.answered': return { what: ANSWERED[args.choice], detail: '' }
    case 'action.undone': return { what: 'undid an action before it went out', detail: '' }
    case 'action.withdrawn': return { what: args.by === 'agent' ? 'the agent withdrew an action' : 'withdrew an action', detail: '' }
    case 'action.lapsed': return args.reason === 'expired' ? { what: 'an action expired', detail: LAPSED.expired } : { what: 'an approval lapsed', detail: LAPSED[args.reason] }
    case 'action.sent': return { what: 'an action went out', detail: '' }
    case 'action.failed': return { what: 'an action didn’t go out', detail: FAILED[args.code] ?? 'the tool couldn’t do it' }
    case 'action.needs_check': return { what: 'an action needs a check', detail: NEEDS_CHECK[args.why] }
    case 'action.resolved': return { what: args.outcome === 'sent' ? 'confirmed an action went out' : 'confirmed an action didn’t go out', detail: '' }
    case 'question.asked': return { what: 'the agent asked a question', detail: QUESTION_ASKED[args.askedOf] }
    case 'question.answered': return { what: 'answered a question', detail: '' }
    case 'question.expired': return { what: 'a question expired', detail: 'No one answered in 7 days' }
    case 'ceiling.changed': return { what: 'changed what the agent can do', detail: `${operation(args.operation)}: ${ceilingWords(args.operation, args.new)}${args.old === null ? '' : ` (was ${ceilingWords(args.operation, args.old)})`}` }
    case 'data.exported': return { what: 'downloaded all brand data', detail: `${String(args.items).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} ${args.items === 1 ? 'item' : 'items'}` }
    // Stage 1 M4 (M4-A). The slug, closed words and counts only: never an address, a typed name or a server's text.
    case 'connection.prepared': return { what: 'prepared a tool to connect', detail: `${connectorName(args.accountId)}: ${CONNECTION_PATH[args.path]}` }
    case 'connection.changed':
      return { what: 'changed a connected tool', detail: `${connectorName(args.accountId)}: ${CONNECTION_CHANGED_ORDER.filter(c => args.changed.includes(c)).map(c => CONNECTION_CHANGED[c]).join(', ')}` }
    case 'connection.trusted': return { what: args.trusted ? 'trusted a connected tool' : 'stopped trusting a connected tool', detail: connectorName(args.accountId) }
    case 'connection.credential':
      return args.outcome === 'ok'
        ? { what: args.kind === 'key' ? 'gave a connected tool its key' : 'gave a connected tool its app', detail: connectorName(args.accountId) }
        : { what: args.kind === 'key' ? 'couldn’t give a connected tool its key' : 'couldn’t give a connected tool its app', detail: `${connectorName(args.accountId)}: ${CONNECT_FAILED[args.outcome] ?? args.outcome}` }
    case 'connection.tools_confirmed':
      return { what: 'reviewed a connected tool’s tools', detail: `${connectorName(args.accountId)}: ${args.read} to read, ${args.write} to write, ${args.off} off` }
    case 'connection.tool_changed': return { what: TOOL_CHANGE[args.change], detail: `${connectorName(args.accountId)}: ${args.tool}` }
    // Stage 1 M5 (M5-A). Never a check's name, a script or a tool's text: the lines hold none.
    case 'proactive.switched': return { what: args.enabled ? 'turned Proactive on' : 'turned Proactive off', detail: '' }
    case 'proactive.settings_changed':
      return { what: 'changed Proactive settings', detail: PROACTIVE_CHANGED_ORDER.filter(c => args.changed.includes(c)).map(c => PROACTIVE_CHANGED[c]).join(', ').replace(/^./, c => c.toUpperCase()) }
    case 'watch.suggested': return { what: 'the agent suggested a check', detail: WATCH_MODE[args.mode].replace(/^./, c => c.toUpperCase()) }
    case 'watch.accepted': return { what: 'accepted a check', detail: '' }
    case 'watch.declined': return { what: 'declined a check', detail: '' }
    case 'watch.changed':
      return { what: 'changed a check', detail: WATCH_CHANGED_ORDER.filter(c => args.changed.includes(c)).map(c => WATCH_CHANGED[c]).join(', ').replace(/^./, c => c.toUpperCase()) }
    case 'watch.removed': return { what: 'removed a check', detail: args.grantsRevoked > 0 ? `${plural(args.grantsRevoked, 'background permission')} ended` : '' }
    case 'slack_scope.changed': {
      const parts = [args.added.length ? `${plural(args.added.length, 'channel')} added` : '', args.removed.length ? `${plural(args.removed.length, 'channel')} removed` : '']
      return { what: 'changed the Slack channels background work may read', detail: parts.filter(Boolean).join(', ') }
    }
    case 'action.reversed': return { what: 'took back an action that went out', detail: '' }
    case 'connection.removed':
      return { what: 'removed a connected tool', detail: args.revoked ? connectorName(args.accountId) : `${connectorName(args.accountId)}: its login wasn’t removed on the tool’s side, so remove the app there too` }
  }
}
