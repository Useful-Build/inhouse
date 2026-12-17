// The root's kept session processes (the `SESSION_KEEP` switch, src/session/keep.ts): a chat's process after a clean
// turn, idle and holding its session user, until the chat's next start takes it, or it is ended. Between turns it is
// in no run: its uid maps to no token, so the proxy refuses whatever it calls, and a call ends it. It is ended after
// `KEEP_IDLE_MS`, when a start can't take it (or it is dying already: it spoke, was killed or exited), when the table
// is full (the oldest first), when the session pool needs its user, when it says anything or exits, and on the runner's
// stop. Ending kills its process group, waits for the exit, then releases its user (the folder is parked and wiped as
// after any run).
//
// The same table holds spares (the `SESSION_PRESTART` switch): a new chat's process started ahead of its first message,
// its CLI up and no turn run yet. A spare is in no run either, but a call does not end it: its CLI's tool servers connect
// at start-up under its prestart token (`prestart`: the proxy gives it to the spare's `mcp` calls, and the egress lets it
// connect and list, nothing else), or, a spare with none, are refused and connect again under the turn's token. At
// most `SPARE_MAX` per container, each ended `SPARE_LIFE_MS` after it was added unless a start takes it (a resumed spare,
// which stands in for the chat's kept process, after a kept process's idle wait). A chat holds at
// most one process here, kept or spare; a spare is never added in a kept one's place, and a full table or a session pool
// that needs a user ends spares before kept processes.
import type { SessionUser, SessionUsers } from '../session/seam.ts'
import { KEEP_IDLE_MS, KEEP_MAX, launchDiff, spareRefusal, takeRefusal, type KeptState, type SpareState } from '../session/keep.ts'
import type { SpareWhy } from '../../../shared/protocol/index.ts'
import { SPARE_LIFE_MS, SPARE_MAX } from '../../../shared/protocol/spare.ts'
import type { RunConfig } from '../protocol/local.ts'
import { safeError } from '../safe-error.ts'
import type { SessionHandle } from './session-host.ts'
import type { Timers } from './pusher.ts'
import type { KeptLists } from './kept-tools.ts'

export type KeptProcess = {
  chatId: string
  /** The last run on it, for the logs. */
  runId: string
  user: SessionUser
  handle: SessionHandle
  state: KeptState
}

/**
 * A spare's prestart token (the Worker's, with `POST /spares`): its tool servers' connects at start-up use it, `actions`
 * only for a launch with that server, and `store` only for a resumed spare (its session's load at start-up; the egress
 * lets the token read, never write); `lists` is the root's read of their lists under it, the first turn's baseline;
 * `stamp` is the Worker's word on what those lists hold (`PRESTART_STAMP_HEADER`), absent from an older Worker.
 */
export type SparePrestart = { token: string; actions: boolean; store: boolean; lists: Promise<KeptLists>; stamp?: string }

/** A spare process: `runId` is its own id (`s_...`) in the logs until a run takes it. */
export type SpareProcess = Omit<KeptProcess, 'state'> & { spare: SpareState; prestart?: SparePrestart }

export type KeptTable = {
  /** Keeps a process that just went idle; past `max` the oldest kept one is ended first. */
  park(k: KeptProcess): void
  /** Adds a spare; false (and nothing added) when the chat holds a process here already or the spares or table are full. */
  addSpare(s: SpareProcess): boolean
  /**
   * Whether a spare may be added for this chat now: checked before one is set up (`pending`: spares being set up
   * elsewhere, counted as if here), and again by `addSpare`.
   */
  spareRoom(chatId: string, pending?: number): null | 'chat_busy' | 'full'
  /**
   * The chat's unused spare, when it is alive and started on this launch, keep and checkpoint, given a fresh life (the
   * page said its id again): its id for the logs, or null when there's no such spare, and nothing changes.
   */
  refreshSpare(chatId: string, spare: Pick<SpareState, 'launch' | 'keep' | 'expect'>): string | null
  /**
   * The chat's kept process or spare for this start, taken out of the table; null when there's none or it can't serve the
   * start (then it is ended). `keep`: the root's word on keeping this start's process (a spare must have been started so).
   * `accept`: the switches as they are now; a kept process or spare whose switch is off is ended, never taken.
   * `refused`: told why a spare that was there wasn't taken (`why`; null for a kept process) and, when the process was
   * refused for another launch, the names of the fields that differ.
   */
  take(config: RunConfig, protocol: number, keep: boolean, accept: { kept: boolean; spare: boolean }, refused?: (why: SpareWhy | null, differs?: string) => void): KeptProcess | SpareProcess | null
  /** Resolves once the chat's kept process, if one is being ended, has exited and its user is released. */
  settled(chatId: string): Promise<void>
  /** Ends the oldest spare, else the oldest kept process (the session pool needs a user); false when the table is empty. */
  dropOldest(): Promise<boolean>
  /**
   * Ends the oldest resumed spare (a started chat's, which waits 15 min: out of the table at once, its user released once
   * it exits); false when there is none. A new chat's spare (60 s) is never ended for another.
   */
  endOldestResumed(why: string): boolean
  /** True when `uid` is a kept (not spare) process's user. */
  hasUid(uid: number): boolean
  /** True when `uid` is a spare's user: refused by the proxy, never ended for calling. */
  spareUid(uid: number): boolean
  /** The prestart token of the spare on `uid`, if it has one. */
  prestartOf(uid: number): SparePrestart | undefined
  /** Ends the kept (not spare) process on `uid`, if one is kept there. */
  dropUid(uid: number, why: string): void
  /** Ends every kept process and spare, and resolves once each has exited and its user is released. */
  dropAll(): Promise<void>
  size(): number
  spares(): number
}

/**
 * A clean turn's end, before its process is kept: what its uid left where other chats' sessions reach goes now (its files
 * in the shared temp folders, its SysV objects), not only when the process ends. True once done; false, logged, when
 * anything of it is left: then the process isn't kept, and its release wipes the uid whole (or quarantines it).
 */
export async function wipeForKeep(users: Pick<SessionUsers, 'wipeShared'>, chatId: string, user: SessionUser, runId: string, log: (entry: Record<string, unknown>) => void): Promise<boolean> {
  try {
    await users.wipeShared(chatId, user)
    return true
  } catch (e) {
    log({ type: 'kept_wipe_failed', runId, error: safeError(e) })
    return false
  }
}

/** A spare's refusals as the timing record names them. */
const SPARE_REFUSALS: Record<string, SpareWhy> = { dead: 'dead', off: 'off', 'not a first run': 'not_first_run', 'another launch': 'another_launch', 'another keep': 'another_keep' }
/** A resumed spare's checkpoint as its life and refresh compare it. */
const expectKey = (s: Pick<SpareState, 'expect'>) => (s.expect === undefined ? '' : JSON.stringify([s.expect.mainEntries, s.expect.lastUuid, s.expect.lastUuidIndex]))

export function createKeptTable(deps: {
  timers: Timers
  release: (chatId: string, user: SessionUser, runId: string) => Promise<void>
  log: (entry: Record<string, unknown>) => void
  max?: number
  idleMs?: number
}): KeptTable {
  const max = deps.max ?? KEEP_MAX
  const idleMs = deps.idleMs ?? KEEP_IDLE_MS
  type Entry = ({ kind: 'kept' } & KeptProcess | { kind: 'spare' } & SpareProcess) & { timer: unknown }
  /** Oldest first (a Map keeps insertion order; a taken process goes back in at the end). */
  const table = new Map<string, Entry>()
  const ending = new Map<string, Promise<void>>()
  const spareCount = () => [...table.values()].filter((e) => e.kind === 'spare').length
  /** The oldest spare's chat, else the oldest entry's. */
  const oldest = (): string | undefined => [...table.values()].find((e) => e.kind === 'spare')?.chatId ?? table.keys().next().value

  const drop = (chatId: string, why: string): Promise<void> => {
    const k = table.get(chatId)
    if (k === undefined) return ending.get(chatId) ?? Promise.resolve()
    table.delete(chatId)
    deps.timers.clearTimeout(k.timer)
    deps.log({ type: k.kind === 'spare' ? 'spare_session_ended' : 'kept_session_ended', runId: k.runId, why })
    k.handle.kill()
    const done = k.handle.exited
      .then(() => deps.release(chatId, k.user, k.runId))
      .finally(() => {
        if (ending.get(chatId) === done) ending.delete(chatId)
      })
    ending.set(chatId, done)
    return done
  }
  const watchExit = (chatId: string, handle: SessionHandle) => {
    // A process here that exits on its own (or was killed for speaking) is gone: its user is released.
    void handle.exited.then(() => {
      if (table.get(chatId)?.handle === handle) void drop(chatId, 'exited')
    })
  }
  /** A new chat's spare waits `SPARE_LIFE_MS`; a resumed one, standing in for the chat's kept process, as long as that would. */
  const spareLife = (s: Pick<SpareState, 'expect'>) => (s.expect === undefined ? SPARE_LIFE_MS : idleMs)
  const spareRoom = (chatId: string, pending = 0): null | 'chat_busy' | 'full' =>
    table.has(chatId) || ending.has(chatId) ? 'chat_busy' : spareCount() + pending >= SPARE_MAX || table.size + pending >= max ? 'full' : null

  return {
    park(k) {
      // One per chat: an older one (never expected) is ended, not left running beside it. On the same user it is only
      // killed: its user is the new one's, and stays held.
      const old = table.get(k.chatId)
      if (old !== undefined && old.user.uid === k.user.uid) {
        table.delete(k.chatId)
        deps.timers.clearTimeout(old.timer)
        deps.log({ type: 'kept_session_ended', runId: old.runId, why: 'replaced' })
        old.handle.kill()
      } else if (old !== undefined) void drop(k.chatId, 'replaced')
      while (table.size > 0 && table.size >= max) void drop(oldest()!, 'full')
      const timer = deps.timers.setTimeout(() => void drop(k.chatId, 'idle'), idleMs)
      table.set(k.chatId, { kind: 'kept', ...k, timer })
      if (max <= 0) void drop(k.chatId, 'full')
      watchExit(k.chatId, k.handle)
    },
    addSpare(s) {
      if (spareRoom(s.chatId) !== null) return false
      const timer = deps.timers.setTimeout(() => void drop(s.chatId, 'unused'), spareLife(s.spare))
      table.set(s.chatId, { kind: 'spare', ...s, timer })
      watchExit(s.chatId, s.handle)
      return true
    },
    spareRoom,
    refreshSpare(chatId, spare) {
      const k = table.get(chatId)
      if (k?.kind !== 'spare' || !k.handle.alive || k.spare.launch !== spare.launch || k.spare.keep !== spare.keep || expectKey(k.spare) !== expectKey(spare)) return null
      deps.timers.clearTimeout(k.timer)
      k.timer = deps.timers.setTimeout(() => void drop(chatId, 'unused'), spareLife(k.spare))
      return k.runId
    },
    take(config, protocol, keep, accept, refused) {
      const k = table.get(config.chatId)
      if (k === undefined) return null
      const refusal = !k.handle.alive ? 'dead'
        : !accept[k.kind] ? 'off'
        : k.kind === 'spare' ? spareRefusal(k.spare, config, protocol, keep)
        : takeRefusal(k.state, config, protocol, deps.timers.now())
      if (refusal !== null) {
        const launch = k.kind === 'spare' ? k.spare.launch : k.state.launch
        const differs = refusal === 'another launch' ? launchDiff(launch, config, protocol) : undefined
        if (k.kind === 'spare') refused?.(SPARE_REFUSALS[refusal] ?? 'none', differs)
        else if (differs !== undefined) refused?.(null, differs)
        if (differs !== undefined) deps.log({ type: k.kind === 'spare' ? 'spare_launch_differs' : 'kept_launch_differs', runId: k.runId, fields: differs })
        void drop(config.chatId, refusal)
        return null
      }
      table.delete(config.chatId)
      deps.timers.clearTimeout(k.timer)
      if (k.kind === 'spare') {
        const { timer: _t, kind: _k, ...spare } = k
        return spare
      }
      const { timer: _t, kind: _k, ...kept } = k
      return kept
    },
    settled: (chatId) => ending.get(chatId) ?? Promise.resolve(),
    endOldestResumed(why) {
      const chatId = [...table.values()].find((e) => e.kind === 'spare' && e.spare.expect !== undefined)?.chatId
      if (chatId === undefined) return false
      void drop(chatId, why)
      return true
    },
    async dropOldest() {
      const chatId = oldest()
      if (chatId === undefined) return false
      await drop(chatId, 'pool')
      return true
    },
    hasUid: (uid) => [...table.values()].some((k) => k.kind === 'kept' && k.user.uid === uid),
    spareUid: (uid) => [...table.values()].some((k) => k.kind === 'spare' && k.user.uid === uid),
    prestartOf: (uid) => [...table.values()].find((k): k is Entry & { kind: 'spare' } => k.kind === 'spare' && k.user.uid === uid)?.prestart,
    dropUid(uid, why) {
      const k = [...table.values()].find((v) => v.kind === 'kept' && v.user.uid === uid)
      if (k !== undefined) void drop(k.chatId, why)
    },
    async dropAll() {
      for (const chatId of [...table.keys()]) void drop(chatId, 'stop')
      await Promise.all([...ending.values()])
    },
    size: () => table.size,
    spares: spareCount,
  }
}
