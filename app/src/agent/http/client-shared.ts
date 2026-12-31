// The HTTP client's shared parts: its empty data, the slices it holds, small helpers and the class's static members.
import { daysBefore, deviceTimeZone, instantOf, isTimeZone } from '../../lib/format'
import type { Display } from '../../lib/format'
import { MAX_TEAM_ROUTINES, RESOURCE_KEYS } from '../../../shared/contract/keys'
import { DEFAULT_TIME_ZONE } from '../../../shared/contract/settings-table'
import { BRAND_SKILL_NO_OWNER_TEXT, REASON } from '../../../shared/contract/error-codes'
import { MAKER_PRIVATE_SKILLS_FULL_TEXT, PRIVATE_SKILLS_FULL_TEXT, SHARE_RUN_FULL_TEXT, SHARE_TOO_LARGE_TEXT, TEAM_SKILLS_FULL_TEXT } from '../../../shared/protocol/skill-caps'
import { AgentError } from '../types'
import type { RunFrame } from '../types'
import type { ActivityLine, AgentData, AgentNotification, AgentState, AuditLine, LibraryFile, Me, MemberRecord, MemoryData, ModelMode, PauseState, RefreshList, ResourceKey, ResourceStatus, RoutineDef, SkillDef, ToolsData, UsageData } from '../types'
import type { ChatSummary } from '../../../shared/contract/chats'
import type { ImageRefusal } from '../../../shared/contract/images'
import type { Problem } from '../../../shared/contract/problem'
import type { TodayAside, TodayScene, TodaySummary } from '../../../shared/contract/today'
import { NO_TODAY_CHECK, NO_TODAY_FIXES, NO_TODAY_SCENE } from '../../../shared/today-cards'
import type { ServedModels } from './models'
import type { SocketLike } from './stream/socket'
import type { TransportOptions } from './transport'

export const UNAVAILABLE = 'Not connected yet.'

/** The resources this client reads. Every other key has no read yet, so it reads as ready and empty. */
export type Loaded = 'meta' | 'members' | 'audit' | 'memory' | 'usage' | 'models' | 'chat' | 'activity' | 'notifications' | 'library' | 'routines' | 'skills' | 'problems' | 'tools'
const LOADED: readonly ResourceKey[] = ['meta', 'members', 'audit', 'memory', 'usage', 'models', 'chat', 'activity', 'notifications', 'library', 'routines', 'skills', 'problems', 'tools'] satisfies readonly Loaded[]
/** The lists the agent's work fills: read again when their page opens and when a run ends. */
// `skills`: a chat's run may have saved a brand skill (skill_save).
export const REFRESH_LISTS: readonly RefreshList[] = ['library', 'problems', 'activity', 'notifications', 'skills', 'routines']

/**
 * The lists one run event may have changed (U-15): a saved file the Library; a draft or a card, an action and its update
 * Today, Approvals and Activity; a skill card, or a call to a skill tool, the skills. Everything else changes none.
 */
export function touchedBy(ev: RunFrame['event']): RefreshList[] {
  switch (ev.type) {
    // A saved file is a Library file and an Activity line; a routine the answer made, an Activity line.
    case 'file': return ['library', 'activity']
    case 'action.updated': return ['problems', 'activity']
    case 'part':
      if (ev.part.type === 'approval' || ev.part.type === 'ask') return ['problems', 'activity']
      if (ev.part.type === 'skill') return ['skills']
      if (ev.part.type === 'routine') return ['activity', 'routines']
      return []
    case 'step': {
      const tool = ev.tool ?? ''
      if (tool.startsWith('mcp__actions__') || tool === 'mcp__inhouse__approval_request' || tool === 'mcp__apps__code_run') return ['problems', 'activity']
      if (/^mcp__inhouse__skill_/.test(tool)) return ['skills']
      return []
    }
    default: return []
  }
}

export interface HttpAgentOptions extends TransportOptions {
  /** Epoch ms. The real clock by default; the contract target moves it on (`advance`). */
  now?: () => number
  /** Opens the chat socket (route 34). A browser WebSocket to the page's own origin by default; a test passes a fake. */
  openSocket?: () => SocketLike
  /** The socket's reconnect timer (a test moves it on). */
  after?: (fn: () => void, ms: number) => unknown
}

/** The chat socket's version in the URL (`?v=`): the contract's `CHAT_PROTOCOL_VERSION`, which this plain file can't import. */
export const SOCKET_VERSION = 2
/** The first socket version whose server reads `prepare` (the contract's `PREPARE_VERSION`). */
export const PREPARE_SOCKET_VERSION = 2
/** The list's first page. */
export const CHAT_PAGE = 50
/** Each page after it (the most route 22 takes): they are read one after another, until there are none. */
export const CHAT_MORE_PAGE = 100
/** A window that gets focus again reads every list at most this often (`catchUp`). */
export const CATCH_UP_EVERY_MS = 30_000


/** No data has arrived: every list empty, `status` `loading`. */
export const EMPTY_DATA: AgentData = {
  status: 'loading',
  meta: {
    brand: { name: '', logoUrl: null, staff: 0, sells: '', emailDomain: '' },
    currentUser: { id: '', name: '', initials: '', email: '', title: '', role: '' },
  },
  problems: [],
  // Route 57's `summary` once read: until then, and when the server has none, Today shows no figures, never zeros.
  todaySummary: null,
  todayScene: NO_TODAY_SCENE,
  todayCheck: NO_TODAY_CHECK,
  todayFixes: NO_TODAY_FIXES,
  tools: { connected: [], channels: [], beingConnected: [], lastRead: { default: instantOf(0) }, catalog: [], details: {}, connection: {}, setup: {}, readDone: 0 },
  routines: [],
  skills: [],
  skillSuggestions: [],
  usage: { month: '', cap: { minor: 0, currency: 'USD' }, alertAt: 0, total: { minor: 0, currency: 'USD' }, conversations: 0, questionsAsked: 0, jobsRun: 0, daily: [], breakdown: { person: [], job: [], model: [], tool: [] } },
  usageMonths: [],
  people: { members: [], approvalRules: [], runLimits: { jobsAgentMayFinish: [], alwaysWaitsForAPerson: [], dailyActionLimit: 0, largestRestockUnits: 0 } },
  memory: { team: [], personal: [] },
  auditLog: [],
  activity: { today: [], earlier: [] },
  models: [],
  defaultModel: '',
  chat: { chats: [] },
  library: { places: [] },
  more: { audit: false, members: false, chats: false, activity: false },
  resources: Object.fromEntries(RESOURCE_KEYS.map(k => [k, { status: 'loading' }])) as Record<ResourceKey, ResourceStatus>,
  help: [],
}

/** Nothing done yet. */
export const EMPTY_STATE: AgentState = {
  approved: {}, sent: {}, undone: {}, edits: {}, paused: null, toggles: {},
  routinesExtra: [], skillsExtra: [], toolPaused: {},
  forgot: {}, settings: {}, readNotices: {}, libraryDeleted: {},
  setAside: {}, routinesDeleted: {}, routinesPurged: {}, routineRuns: [],
  chatTitles: {}, chatPinned: {}, chatDeleted: {},
}
export const NO_FILES: LibraryFile[] = []
/** The Library's order: newest first, ties by id (the server's order). */
export const byNewest = (a: LibraryFile, b: LibraryFile) => b.at.ms - a.at.ms || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
/** "Recently deleted"'s order: last deleted first, ties by id (the server's order). */
export const byDeleted = (a: LibraryFile, b: LibraryFile) => (b.deletedAt?.ms ?? 0) - (a.deletedAt?.ms ?? 0) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/** The parts of the snapshot that follow from the chats and the pause: custom titles, pins, deletes, and when the agent was paused. */
export function chatState(s: Slices): AgentState {
  const chatTitles: Record<string, string> = {}
  const chatPinned: Record<string, true> = {}
  const chatDeleted: Record<string, true> = {}
  for (const c of s.chats) {
    if (c.customTitle !== null) chatTitles[c.id] = c.customTitle
    if (c.pinned) chatPinned[c.id] = true
    if (c.deleted) chatDeleted[c.id] = true
  }
  return { ...s.state, chatTitles, chatPinned, chatDeleted, paused: s.pause.paused ? s.pause.at : null }
}
/** Two flag or text maps with exactly the same keys and values (`toolPaused`, `chatPinned`, `chatTitles`, ...). */
export function sameFlags<V>(a: Readonly<Record<string, V>>, b: Readonly<Record<string, V>>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && a[k] === b[k])
}
/** Whether `chatState`'s parts in `derived` equal those `state` already holds (the pause instant by its value). */
export function sameChatState(derived: AgentState, state: AgentState): boolean {
  const pa = derived.paused
  const pb = state.paused
  const samePause = pa === pb || (pa !== null && pb !== null && pa.ms === pb.ms && pa.iso === pb.iso)
  return samePause && sameFlags(derived.chatTitles, state.chatTitles) && sameFlags(derived.chatPinned, state.chatPinned) && sameFlags(derived.chatDeleted, state.chatDeleted)
}
export const replaceChat = (list: ChatSummary[], c: ChatSummary): ChatSummary[] => (list.some(x => x.id === c.id) ? list.map(x => (x.id === c.id ? c : x)) : [c, ...list])
/**
 * `c` with the later of its own `openedAt` and `other`'s. The server only moves that time forward, and route 177 moves it
 * without moving the rev, so a read or a write's answer that left the server before an open can land after it.
 */
const laterOpened = (c: ChatSummary, other: ChatSummary | undefined): ChatSummary =>
  other?.openedAt && (c.openedAt === null || other.openedAt.ms > c.openedAt.ms) ? { ...c, openedAt: other.openedAt } : c
/** A chat as the server just sent it, kept as its confirmed record (`confirmed`): its rev and its open time never go back. */
export function confirmChat(confirmed: Map<string, unknown>, c: ChatSummary): ChatSummary {
  const was = confirmed.get(`chat:${c.id}`) as ChatSummary | undefined
  const kept = was && was.rev > c.rev ? laterOpened(was, c) : laterOpened(c, was)
  confirmed.set(`chat:${c.id}`, kept)
  return kept
}
/** A chat the server sent, merged into the held list: it never goes back to an older rev (a write's answer may be newer). */
export function mergeChat(list: ChatSummary[], confirmed: Map<string, unknown>, c: ChatSummary): ChatSummary[] {
  const have = list.find(x => x.id === c.id)
  if (!have || have.rev <= c.rev) return replaceChat(list, confirmChat(confirmed, c))
  // An older copy, but its open time may still be the later one.
  const was = confirmed.get(`chat:${c.id}`) as ChatSummary | undefined
  if (was) confirmed.set(`chat:${c.id}`, laterOpened(was, c))
  return replaceChat(list, laterOpened(have, c))
}
/** A chat's place in the list: newest activity first, ties by id (the server's order). */
export const byRecent = (a: ChatSummary, b: ChatSummary) => b.at.ms - a.at.ms || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
/** A read of the settings, as the state holds them, and what the server said of each one no change is out for (`said`, by its `confirmed` key). */
export interface SettingsRead { settings: Record<string, string>; toggles: Record<string, boolean>; revs: Record<string, number>; said: Map<string, SettingValue>; logoUrl: string | null; imagesReady?: boolean; imageRefusal?: ImageRefusal; imagesToday?: number }
/** What came with a page of chats: `gone` for the first page (what the server had confirmed when the read began, and whether the page is the whole list), and `pinned`. */
export interface ChatPageParts { gone?: { before: Map<string, unknown>; complete: boolean }; pinned?: ChatSummary[] }
/**
 * Chats as the server sent them, merged into what is held: a record never goes back to an older rev (a write's answer
 * may be newer than a page read before it). On the first page (`gone`), a held chat missing from it was deleted
 * (another tab, another device) when the page covers where it would sort, or is the whole list, and the server had
 * confirmed it before the read began with nothing written to it since (its rev: another answer about the chat that lands
 * during the read and says nothing new is no write). Anything else stays: a chat made a moment ago, not yet saved or
 * saved during the read, and one that is only on a later page.
 *
 * `pinned`: every pinned chat older than that page. They join the list but never say how far the page reaches; on a
 * refresh, a chat the server had confirmed as pinned that is in neither was unpinned (or deleted) elsewhere, so its pin goes.
 */
export function mergeChatPage(held: ChatSummary[], confirmed: Map<string, unknown>, items: ChatSummary[], { gone, pinned }: ChatPageParts): ChatSummary[] {
  let list = held
  for (const c of [...items, ...(pinned ?? [])]) list = mergeChat(list, confirmed, c)
  if (gone) {
    const listed = new Set([...items, ...(pinned ?? [])].map(c => c.id))
    const oldest = items.at(-1)
    const now = (id: string) => confirmed.get(`chat:${id}`) as ChatSummary
    list = list.filter(h => {
      // One deleted here stays, marked: route 22 lists none, and the trash and Undo read it from this list.
      if (listed.has(h.id) || h.deleted) return true
      const was = gone.before.get(h.id) as ChatSummary | undefined
      if (was === undefined || now(h.id).rev !== was.rev) return true
      return !(gone.complete || (oldest !== undefined && byRecent(h, oldest) < 0))
    })
    if (pinned) list = list.map(h => {
      const was = gone.before.get(h.id) as ChatSummary | undefined
      if (listed.has(h.id) || h.deleted || !was?.pinned || now(h.id).rev !== was.rev) return h
      confirmed.set(`chat:${h.id}`, { ...now(h.id), pinned: false })
      return { ...h, pinned: false }
    })
  }
  return [...list].sort(byRecent)
}

/** The resources with no read yet. */
export const NOTHING_TO_READ = Object.fromEntries(RESOURCE_KEYS.filter(k => !LOADED.includes(k)).map(k => [k, { status: 'ready' }])) as Record<ResourceKey, ResourceStatus>

/** Everything the client holds. Replaced, never changed in place, so a snapshot's identity moves only with a change. */
export interface Slices {
  me: Me | null
  members: MemberRecord[]
  audit: AuditLine[]
  /** Cursor of the next page, or null on the last. */
  auditNext: string | null
  /** The Memory and Team memory pages' lines (route 43); a forgotten line stays, marked in `state.forgot`. */
  memory: MemoryData
  /** The chats read so far (route 22), newest first, deleted ones included (marked): the list, the titles, pins and deletes come from them. */
  chats: ChatSummary[]
  chatsNext: string | null
  /** Route 38 as the server last said it, and the models the picker and the Models page list (`listedModels`). */
  served: ServedModels | null
  modelList: ModelMode[]
  /** Route 42: this month's usage, and the months read so far (this one first, then each earlier one the Usage page picked). */
  usage: UsageData | null
  usageMonths: UsageData[]
  /** Route C (`GET /api/tools`): null until read. The pause in `state.toolPaused` follows it. */
  tools: ToolsData | null
  /** Route 35. */
  pause: PauseState
  /** Route 59, the first page: Activity's lines, newest first (split into today and earlier when `read()` builds the data). */
  activity: ActivityLine[]
  activityNext: string | null
  /** Route 60: the bell's notifications, newest first. Replaced, never changed in place, so `listNotifications()` is stable between changes. */
  notifications: AgentNotification[]
  /** Route 62: the Library's live files, newest first. Replaced, never changed in place, so `listFiles()` is stable between changes. */
  files: LibraryFile[]
  /** Files this client deleted, as last known (their `rev` is what an Undo sends): out of `files` until restored. */
  gone: Record<string, LibraryFile>
  /** Route 52: the routines (each one's switch is the `r:<id>` toggle in `state`), and the deleted ones (Undo restores them by their rev). */
  routines: RoutineDef[]
  routinesGone: RoutineDef[]
  /** Route 79: the skills the agent has. */
  skills: SkillDef[]
  /** Route 57: Today's cards (set aside ones left out), the records of every card of the shown run (their `rev` is what the next set-aside sends), and the cards this client set aside (out of `problems` until put back). */
  problems: Problem[]
  aside: Record<string, TodayAside>
  /** Route 57's `summary`: the store's figures the server read after the newest check, up to 7 days old; null when there are none. */
  todaySummary: TodaySummary | null
  /** Route 57's scene fields (handled, previous, progress, receipt, the skipped tool and the picks). */
  todayScene: TodayScene
  /** Route 57's `check`, `newAt` and `escalatedIds`: the header's times and the cards' NEW and MOVED UP marks. */
  todayCheck: AgentData['todayCheck']
  /** Route 57's `fixes`, `fixed` and `can`. */
  todayFixes: AgentData['todayFixes']
  asideStash: Record<string, { problem: Problem; index: number }>
  /** The record revision last read for each setting key (a key never set is absent: rev 0). */
  revs: Record<string, number>
  /** The brand's logo (route 9's `logoUrl`), or null. */
  logoUrl: string | null
  /** Route 9's `imagesReady`; missing until read, or from an older server. */
  imagesReady?: boolean
  /** Route 9's `imageRefusal`; missing while nothing is known to be wrong. */
  imageRefusal?: ImageRefusal
  /** Route 9's `imagesToday`; missing until read, or from an older server. */
  imagesToday?: number
  state: AgentState
  res: Record<ResourceKey, ResourceStatus>
}

export type SettingValue = string | boolean | null
/** The logo's own `confirmed` record and lane: named as a setting, so a read of the settings doesn't cross its write. */
export const BRAND_LOGO = 'setting:logo'

/** A refusal. A caller that doesn't await must not raise an unhandled rejection; one that awaits still gets it. */
export const guard = <T,>(p: Promise<T>): Promise<T> => { p.catch(() => undefined); return p }
export const rejected = <T,>(): Promise<T> => guard(Promise.reject<T>(new AgentError('unavailable', UNAVAILABLE)))

/** Base64 to bytes, or null for text that isn't base64 (the caller refuses it: `atob` throws on it). */
export const decode = (b64: string): Uint8Array | null => {
  try { return Uint8Array.from(atob(b64), c => c.charCodeAt(0)) } catch { return null }
}
export const initialsOf = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('')
export const ROLE_LABEL = { member: 'Member', admin: 'Admin' } as const
/** Which tools a person paused, from the Tools read: the server's `details[k].paused` (route C), the one source of a pause. */
export const pausedOf = (t: ToolsData | null): Record<string, true> => Object.fromEntries(Object.entries(t?.details ?? {}).filter(([, d]) => d.paused === true).map(([k]) => [k, true as const]))
/** `t` with tool `key`'s pause set (a tool the read doesn't list is left as it is). */
export const withPaused = (t: ToolsData | null, key: string, paused: boolean): ToolsData | null =>
  t && t.details[key] ? { ...t, details: { ...t.details, [key]: { ...t.details[key], paused } } } : t
export const replaceById = (list: MemberRecord[], m: MemberRecord) => (list.some(x => x.id === m.id) ? list.map(x => (x.id === m.id ? m : x)) : [...list, m])

/** Whether two data slices carry the same value (the server's plain objects, arrays and primitives). */
function sameData(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameData(v, b[i]))
  }
  const ao = a as Record<string, unknown>
  const bo = b as Record<string, unknown>
  const keys = Object.keys(ao)
  return keys.length === Object.keys(bo).length && keys.every(k => Object.hasOwn(bo, k) && sameData(ao[k], bo[k]))
}
/**
 * `next` with any slice that changed identity but holds the same data as `held` keeping `held`'s object. A refresh that
 * brings back equal data then leaves `read()` and the derived values with the identities they had. `state` is never
 * swapped: a rollback hands back its own snapshot, and a setting that `read()` doesn't carry still moves it.
 */
export function keepEqualSlices(held: Slices, next: Slices): Slices {
  const equal = (Object.keys(next) as (keyof Slices)[]).filter(k => k !== 'state' && next[k] !== held[k] && sameData(next[k], held[k]))
  if (equal.length === 0) return next
  const copy = { ...next }
  for (const k of equal) (copy as unknown as Record<string, unknown>)[k] = held[k]
  return copy
}

/** The zone Activity splits by, and the key of what the split depends on that no slice carries: that zone and its day now. It's the zone times are shown in, so an unset `g:tz` is the server's default, not the device's; only a zone this browser refuses falls back to the device's, which `display()` reports. */
export function brandDayMemo(): (tz: string | undefined, now: number) => { zone: Display; split: string } {
  // `read()` runs on every render and these are Intl calls: done once per clock minute (a zone's day turns on one) and `g:tz` value.
  let last: { minute: number; tz: string | undefined; zone: Display; split: string } | null = null
  return (tz, now) => {
    const minute = Math.floor(now / 60_000)
    if (last?.minute === minute && last.tz === tz) return last
    const brand = tz ?? DEFAULT_TIME_ZONE
    const zone = { timeZone: isTimeZone(brand) ? brand : deviceTimeZone(), locale: 'en-US' }
    last = { minute, tz, zone, split: `${zone.timeZone} ${daysBefore(0, now, zone)}` }
    return last
  }
}
const noWrites = () => ({ queued: new Set<Promise<void>>(), inFlight: new Set<Promise<void>>(), done: 0, dirty: false, landed: 0 })

export class HttpAgentBase {
  /** A 401, or a 403 that says the person isn't on the team (never invited, or removed): the signed-out state, whichever request met it. */
  protected static gone(err: AgentError): boolean {
    return err.code === 'unauthorized' || (err.code === 'forbidden' && (err.reason === REASON.notInvited || err.reason === REASON.removed))
  }
  /**
   * Route 87's refusals in the page's words: a team skill whose maker has left is deleted, not switched back; and the skill
   * caps, each saying which cap, the number and what to do.
   */
  protected static sharingRefusal(e: unknown, madeByMe: boolean): unknown {
    if (!(e instanceof AgentError)) return e
    if (e.code === 'forbidden' && e.reason === REASON.noOwner) return new AgentError('forbidden', BRAND_SKILL_NO_OWNER_TEXT, { reason: e.reason })
    if (e.code === 'invalid') {
      const words = e.reason === REASON.teamSkillLimit ? TEAM_SKILLS_FULL_TEXT : e.reason === REASON.privateSkillLimit ? (madeByMe ? PRIVATE_SKILLS_FULL_TEXT : MAKER_PRIVATE_SKILLS_FULL_TEXT)
        : e.reason === REASON.skillsRunLimit ? SHARE_RUN_FULL_TEXT : e.reason === REASON.skillsTooLarge ? SHARE_TOO_LARGE_TEXT : null
      if (words !== null) return new AgentError('invalid', words, { reason: e.reason })
    }
    return e
  }
  /**
   * Whether the instructions held for a skill are still the list's version of it. A brand skill is its `id` at its `rev`: a
   * body is held only for exactly that version (an edit that leaves the date equal or earlier still moves the rev, and a
   * deleted skill's name made again is another id). One of ours has no rev: its body stays unless its `updatedAt` moved
   * forward (a list entry with no `updatedAt` says nothing changed).
   */
  protected static keepsBody(old: SkillDef | undefined, now: SkillDef): boolean {
    if (old?.body === undefined) return false
    if (old.id !== undefined || now.id !== undefined) return old.id === now.id && old.rev === now.rev
    // Ours carry a content version (a same-day or reference-only edit moves it, the date doesn't).
    if (old.version !== undefined || now.version !== undefined) return old.version === now.version
    return !(old.updatedAt !== undefined && now.updatedAt !== undefined && now.updatedAt.ms > old.updatedAt.ms)
  }

  /**
   * Optimistic write. `apply` shows the change at once; `send` saves it; `done` folds the answer in. On failure the change
   * is taken back, `onConflict` puts the server's current record in, and the call rejects after one notice.
   *
   * `lane`: writes that share one record's `rev` (a member's row, a setting) go one at a time. A write sends after the earlier
   * write in its lane has answered, and builds its request in `send`, so it carries the rev that answer (or refusal) left.
   * Lanes don't wait for each other.
   *
   * `field`: what on screen the write changes (a setting, a member's role, a member's photo). `others` tells
   * `done`, `undo` and `onConflict` that a later write to the same field is queued, whose change is on screen: they then take
   * in only what the server said (the rev), not a value that would undo it. With none queued, a refusal goes back to the
   * field's last server-confirmed value, never to the state this write found (which may hold an earlier, unsaved write).
   * The very objects come back only for a write that found nothing queued before it and saw nothing change since.
   */
  /**
   * Writes to the lists a read must not cross, and how many have finished: what `unraced` checks. `landed` counts
   * a list's reads that have answered. `queued` holds each write from its call, `inFlight`
   * only once the write ahead of it in its lane is done (it is sending). A write counts as finished once its answer (or refusal) is in, before its `after`, which may read.
   */
  protected listWrites = { chat: noWrites(), problems: noWrites(), notifications: noWrites(), tools: noWrites(), routines: noWrites(), skills: noWrites(), memory: noWrites(), meta: noWrites() }
  protected static guardedList(lane: string | undefined): 'chat' | 'problems' | 'notifications' | 'tools' | 'routines' | 'skills' | 'memory' | 'meta' | null {
    switch (lane?.split(':')[0]) {
      case 'chat': case 'chats': return 'chat'
      case 'today': return 'problems'
      case 'notices': return 'notifications'
      case 'tool': return 'tools'
      case 'routine': return 'routines'
      case 'skills': return 'skills'
      case 'memory': return 'memory'
      case 'setting': return 'meta'
      default: return null
    }
  }
  /**
   * One read of a list at a time. Two out at once can reach the server in either order, so neither the order they left in
   * nor the order they land in says which is newer, and a row missing from the older one has no revision to tell by.
   */
  protected inTurn<T>(list: string, read: () => Promise<T>): Promise<T> {
    const ahead = this.reading.get(list)
    const mine = ahead ? ahead.then(read) : read()
    const over = mine.then(() => undefined, () => undefined).then(() => { if (this.reading.get(list) === over) this.reading.delete(list) })
    this.reading.set(list, over)
    return mine
  }
  private readonly reading = new Map<string, Promise<void>>()
  /**
   * A read no write to its list overlapped: read again once the writes sending are done, a few times at most (null: none
   * was). It waits only for writes sending, never for queued ones: a queued write may wait on a write whose `after` is this
   * very read. A read given up on marks the list `dirty`: the last of those writes to finish reads it again (`write`).
   */
  protected async unraced<T>(list: keyof HttpAgentBase['listWrites'], read: () => Promise<T>, waits: boolean): Promise<T | null> {
    const w = this.listWrites[list]
    for (let tries = 0; tries < 3; tries++) {
      if (waits && w.inFlight.size > 0) await Promise.all(w.inFlight)
      // A write still waiting in its lane will overlap any read made now.
      if (waits && w.queued.size > w.inFlight.size) break
      let done = w.done
      const answer = await this.inTurn(list, () => { done = w.done; return read() })
      if (w.done === done && (!waits || w.queued.size === 0)) { w.landed++; w.dirty ||= w.queued.size > 0; return answer }
    }
    w.dirty = true
    return null
  }
  /** A read taken as it comes (a first read or a Retry every guarded try missed): a write it overlapped marks the list `dirty`. */
  protected async plainRead<T>(list: keyof HttpAgentBase['listWrites'], read: () => Promise<T>): Promise<T> {
    const w = this.listWrites[list]
    let done = w.done
    const answer = await this.inTurn(list, () => { done = w.done; return read() })
    if (w.done !== done || w.queued.size > 0) w.dirty = true
    return answer
  }
  protected static readonly SKILL_READS_MAX = 5
  protected static readKey = (s: SkillDef) => JSON.stringify([s.n, s.id ?? null, s.rev ?? null])

  /** Route 54's refusals in the page's words. */
  protected static runRefusal(e: AgentError): AgentError {
    if (e.code === 'conflict' && e.reason === REASON.runOpen) return new AgentError('conflict', 'A run is still going. Try again when it finishes.', { reason: e.reason })
    return e
  }

  /** A role change or removal refused for the last active Admin, in the page's words: nobody else changed anything. */
  protected static lastAdminRefusal(e: unknown): unknown {
    if (e instanceof AgentError && e.code === 'conflict' && e.reason === REASON.lastAdmin) return new AgentError('conflict', 'There has to be at least one active Admin. Another Admin has to sign in first.', { reason: e.reason })
    return e
  }

  /** Route 56's cap refusal in the page's words; anything else as it came. */
  protected static revRefusal(e: unknown): unknown {
    if (e instanceof AgentError && e.code === 'forbidden' && e.reason === REASON.routineLimit) return new AgentError('forbidden', `This brand already has ${MAX_TEAM_ROUTINES} routines. Delete one to restore this.`, { reason: e.reason })
    return e
  }
}
