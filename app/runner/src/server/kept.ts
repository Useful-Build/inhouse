// The root's kept session processes (the `SESSION_KEEP` switch, src/session/keep.ts): a chat's process after a clean
// turn, idle and holding its session user, until the chat's next start takes it, or it is ended. Between turns it is
// in no run: its uid maps to no token, so the proxy refuses whatever it calls, and a call ends it. It is ended after
// `KEEP_IDLE_MS`, when a start can't take it (or it is dying already: it spoke, was killed or exited), when the table is full (the oldest first), when the session pool needs its
// user, when it says anything or exits, and on the runner's stop. Ending kills its process group, waits for the exit,
// then releases its user (the folder is parked and wiped as after any run).
import type { SessionUser } from '../session/seam.ts'
import { KEEP_IDLE_MS, KEEP_MAX, takeRefusal, type KeptState } from '../session/keep.ts'
import type { RunConfig } from '../protocol/local.ts'
import type { SessionHandle } from './session-host.ts'
import type { Timers } from './pusher.ts'

export type KeptProcess = {
  chatId: string
  /** The last run on it, for the logs. */
  runId: string
  user: SessionUser
  handle: SessionHandle
  state: KeptState
}

export type KeptTable = {
  /** Keeps a process that just went idle; past `max` the oldest kept one is ended first. */
  park(k: KeptProcess): void
  /** The chat's kept process for this start, taken out of the table; null when there's none or it can't serve the start (then it is ended). */
  take(config: RunConfig, protocol: number): KeptProcess | null
  /** Resolves once the chat's kept process, if one is being ended, has exited and its user is released. */
  settled(chatId: string): Promise<void>
  /** Ends the oldest kept process (the session pool needs a user); false when none is kept. */
  dropOldest(): Promise<boolean>
  /** True when `uid` is a kept process's user. */
  hasUid(uid: number): boolean
  /** Ends the process on `uid`, if one is kept there. */
  dropUid(uid: number, why: string): void
  /** Ends every kept process and resolves once each has exited and its user is released. */
  dropAll(): Promise<void>
  size(): number
}

export function createKeptTable(deps: {
  timers: Timers
  release: (chatId: string, user: SessionUser, runId: string) => Promise<void>
  log: (entry: Record<string, unknown>) => void
  max?: number
  idleMs?: number
}): KeptTable {
  const max = deps.max ?? KEEP_MAX
  const idleMs = deps.idleMs ?? KEEP_IDLE_MS
  /** Oldest first (a Map keeps insertion order; a taken process goes back in at the end). */
  const table = new Map<string, KeptProcess & { timer: unknown }>()
  const ending = new Map<string, Promise<void>>()

  const drop = (chatId: string, why: string): Promise<void> => {
    const k = table.get(chatId)
    if (k === undefined) return ending.get(chatId) ?? Promise.resolve()
    table.delete(chatId)
    deps.timers.clearTimeout(k.timer)
    deps.log({ type: 'kept_session_ended', runId: k.runId, why })
    k.handle.kill()
    const done = k.handle.exited
      .then(() => deps.release(chatId, k.user, k.runId))
      .finally(() => {
        if (ending.get(chatId) === done) ending.delete(chatId)
      })
    ending.set(chatId, done)
    return done
  }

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
      while (table.size > 0 && table.size >= max) void drop(table.keys().next().value!, 'full')
      const timer = deps.timers.setTimeout(() => void drop(k.chatId, 'idle'), idleMs)
      table.set(k.chatId, { ...k, timer })
      if (max <= 0) void drop(k.chatId, 'full')
      // A kept process that exits on its own (or was killed for speaking) is gone: its user is released.
      void k.handle.exited.then(() => {
        if (table.get(k.chatId)?.handle === k.handle) void drop(k.chatId, 'exited')
      })
    },
    take(config, protocol) {
      const k = table.get(config.chatId)
      if (k === undefined) return null
      const refusal = k.handle.alive ? takeRefusal(k.state, config, protocol, deps.timers.now()) : 'dead'
      if (refusal !== null) {
        void drop(config.chatId, refusal)
        return null
      }
      table.delete(config.chatId)
      deps.timers.clearTimeout(k.timer)
      const { timer: _, ...kept } = k
      return kept
    },
    settled: (chatId) => ending.get(chatId) ?? Promise.resolve(),
    async dropOldest() {
      const oldest = table.keys().next()
      if (oldest.done === true) return false
      await drop(oldest.value, 'pool')
      return true
    },
    hasUid: (uid) => [...table.values()].some((k) => k.user.uid === uid),
    dropUid(uid, why) {
      const k = [...table.values()].find((v) => v.user.uid === uid)
      if (k !== undefined) void drop(k.chatId, why)
    },
    async dropAll() {
      for (const chatId of [...table.keys()]) void drop(chatId, 'stop')
      await Promise.all([...ending.values()])
    },
    size: () => table.size,
  }
}
