// Closed lists the client code needs as plain values. This file has NO imports, so a client that only wants a list (the
// mock, the HTTP client) doesn't pull zod's runtime into its bundle; the schemas in common.ts and me.ts are
// built from these lists, so each list is defined once.

/** One per list in `AgentData` (C3). `members` and `audit` also page. */
export const RESOURCE_KEYS = [
  'meta', 'problems', 'tools', 'routines', 'skills', 'usage', 'members', 'rules', 'memory', 'audit', 'activity', 'notifications',
  'models', 'chat', 'library',
] as const

/**
 * The lists a live `changed` notice on the chat socket names (names only, never rows): each one a tab reads again
 * through its own route, so the route decides what that person sees. `approvals` is Approvals' cards and questions;
 * `permissions` the standing permissions and the limits on what the agent may do (they are shown together);
 * `channels` the Slack channels listed for notices; `usage` the month's spending; `personal` a person's own settings.
 */
export const LIVE_LISTS = [
  'meta', 'members', 'memory', 'tools', 'routines', 'skills', 'library', 'problems', 'activity', 'notifications', 'chat', 'approvals',
  'permissions', 'channels', 'usage', 'personal',
] as const
export type LiveList = (typeof LIVE_LISTS)[number]
export const isLiveList = (name: string): name is LiveList => (LIVE_LISTS as readonly string[]).includes(name)
/** The lists only their owner's sockets hear of: a person's chats and settings are their own (one door). Every other list goes to every socket. */
export const PERSON_LISTS: readonly LiveList[] = ['chat', 'personal']

/**
 * The chat socket's heartbeat: the browser sends `SOCKET_PING` and the object's runtime answers `SOCKET_PONG` by itself
 * (an auto-response, so the object stays asleep). A socket that has died without a close, as after a laptop's sleep or a
 * network change, is found by the missing answer: without it the tab would wait for notices that can no longer arrive.
 */
export const SOCKET_PING = 'ping'
export const SOCKET_PONG = 'pong'

/** The actions the UI asks `me().can` about, each tied to one access-matrix row. */
export const CAN_KEYS = [
  'invite', 'changeRole', 'remove', 'editBrandSettings', 'editTechnical', 'approveMemory', 'exportData',
] as const

/** The most live (not deleted) team routines a brand may have System routines don't count. */
export const MAX_TEAM_ROUTINES = 50

/** The most runs route 86 answers for one routine. */
export const ROUTINE_RUNS_MAX = 20

/** How a routine's run went, in the panel's closed list (route 86). */
export const ROUTINE_RUN_OUTCOMES = ['running', 'done', 'failed', 'skipped'] as const
