// The root's kept session processes (the `SESSION_KEEP` switch, src/session/keep.ts): a chat's process after a clean
// turn, idle and holding its session user, until the chat's next start takes it, or it is ended. Between turns it is
// in no run: its uid maps to no token, so the proxy refuses whatever it calls, and a call ends it. It is ended after
// `KEEP_IDLE_MS` or at its age limit (`KEEP_MAX_AGE_MS`), whichever is first, when a start can't take it (or it is dying
// already: it spoke, was killed or exited), when its place is needed (below), when the session pool needs its user, when
// it says anything or exits, and on the runner's stop. Ending kills its process group, waits for the exit, then releases
// its user (the folder is parked and wiped as after any run), whatever the reason: the chat's next start then runs fresh
// from the store. One left with less than `KEEP_MIN_LEFT_MS` of its age at a turn's end is `replaceable`: the next
// message still takes it, and a spare asked for its chat ends it and takes its place.
//
// The same table holds spares (the `SESSION_PRESTART` switch): a new chat's process started ahead of its first message,
// its CLI up and no turn run yet. A spare is in no run either, but a call does not end it: its CLI's tool servers connect
// at start-up under its prestart token (`prestart`: the proxy gives it to the spare's `mcp` calls, and the egress lets it
// connect and list, nothing else), or, a spare with none, are refused and connect again under the turn's token. At
// most `SPARE_MAX` per container and `SPARE_PER_PERSON` per person, each ended `SPARE_LIFE_MS` after it was added unless a
// start takes it (a resumed spare, which stands in for the chat's kept process, after a kept process's idle wait). A chat
// holds at most one process here, kept or spare.
//
// Whose place goes when one is needed (a spare asked for, a turn that finished): the person's who holds the most places,
// counting the one being asked for, and of theirs the one that has waited longest. On a tie the asker's own goes. So a
// person who opens many tasks ends their own once they hold more than anyone else, and somebody with one task waiting
// keeps it while anybody holds two. A new chat's spare is never ended for another spare, and otherwise goes only when
// nothing else waits: its person is on the page now. A process whose chat has a run listed is being taken: never ended
// for a place. One running a turn, or left by a turn with a deferred call or unsaved files, is never in the table at all.
//
// While anything waits, the container's free memory is measured every `KEEP_MEMORY_CHECK_MS`: under `KEEP_FREE_BYTES`
// waiting processes are ended by the same rule until it is free again, and no spare is added.
import type { IncomingMessage } from 'node:http'
import type { SessionUser, SessionUsers } from '../session/seam.ts'
import { KEEP_FREE_BYTES, KEEP_IDLE_MS, KEEP_MAX, KEEP_MAX_AGE_MS, KEEP_MEMORY_CHECK_MS, KEEP_SESSION_BYTES, launchDiff, spareRefusal, takeRefusal, type KeptState, type SpareState } from '../session/keep.ts'
import type { SpareWhy } from '../../../shared/protocol/index.ts'
import { PERSON_HEADER, SPARE_LIFE_MS, SPARE_MAX, SPARE_PER_PERSON } from '../../../shared/protocol/spare.ts'
import type { RunConfig } from '../protocol/local.ts'
import { safeError } from '../safe-error.ts'
import type { SessionHandle } from './session-host.ts'
import type { Timers } from './pusher.ts'
import type { KeptLists } from './kept-tools.ts'

/** Whose session it is (`PERSON_HEADER`): only ever counted by; undefined: a Worker that doesn't say. */
export type Person = string | undefined
export const personOf = (req: Pick<IncomingMessage, 'headers'>): Person => {
  const said = req.headers[PERSON_HEADER]
  return typeof said === 'string' ? said : undefined
}

export type KeptProcess = {
  chatId: string
  person?: Person
  /** The last run on it, for the logs. */
  runId: string
  user: SessionUser
  handle: SessionHandle
  state: KeptState
  /** So near its age at its turn's end that a spare asked for its chat ends it. */
  replaceable?: boolean
}

/**
 * A spare's prestart token (the Worker's, with `POST /spares`): its tool servers' connects at start-up use it, `actions`
 * only for a launch with that server, and `store` only for a resumed spare (its session's load at start-up; the egress
 * lets the token read, never write); `lists` is the root's read of their lists under it, the first turn's baseline;
 * `stamp` is the Worker's word on what those lists hold (`PRESTART_STAMP_HEADER`), absent from an older Worker.
 */
export type SparePrestart = { token: string; actions: boolean; store: boolean; lists: Promise<KeptLists>; stamp?: string }

/** A spare process: `runId` is its own id (`s_...`) in the logs until a run takes it. */
export type SpareProcess = Omit<KeptProcess, 'state' | 'replaceable'> & { spare: SpareState; prestart?: SparePrestart }

export type KeptTable = {
  /** Keeps a process that just went idle; in a full table a waiting one is ended first (the rule above). */
  park(k: KeptProcess): void
  /** Adds a spare, making its room as `roomForSpare`; false (and nothing added) when there is none. */
  addSpare(s: SpareProcess): boolean
  /**
   * Makes room for a spare of this person's for this chat, ending the waiting processes whose places it needs, and
   * answers null; or why there is none. Asked before one is set up, so a process that goes is gone before the new one
   * starts (`pending`: whose spares are being set up elsewhere, counted as if here), and again by `addSpare`. The chat's
   * own `replaceable` kept process is ended for it, unless a start is taking it: the new one waits for `settled`.
   */
  roomForSpare(chatId: string, person: Person, pending?: readonly Person[]): null | 'chat_busy' | 'full'
  /**
   * The chat's unused spare, when it is alive and started on this launch, keep and checkpoint, given a fresh life (the
   * page said its id again): its id for the logs, or null when there's no such spare, and nothing changes.
   */
  refreshSpare(chatId: string, spare: Pick<SpareState, 'launch' | 'keep' | 'expect'>): string | null
  /**
   * The chat's kept process or spare for this start, taken out of the table; null when there's none or it can't serve the
   * start (then it is ended). `keep`: the root's word on keeping this start's process (a spare must have been started so).
   * `accept`: the switches as they are now; a kept process or spare whose switch is off is ended, never taken.
   * `refused`: told why a spare that was there wasn't taken (`why`; null for a kept process, undefined where no code names it) and, when the process was
   * refused for another launch, the names of the fields that differ.
   */
  take(config: RunConfig, protocol: number, keep: boolean, accept: { kept: boolean; spare: boolean }, refused?: (why: SpareWhy | null | undefined, differs?: string) => void): KeptProcess | SpareProcess | null
  /** Why the chat's last process here ended (the log line's `why`), said once; undefined when none did since its last run. */
  takeEnded(chatId: string): string | undefined
  /** A run of the chat ended with its process not kept: what `takeEnded` says unless one started for it since ended. */
  notKept(chatId: string): void
  /** Resolves once the chat's kept process, if one is being ended, has exited and its user is released. */
  settled(chatId: string): Promise<void>
  /** Ends one waiting process by the rule above (the session pool needs a user); false when none may go. */
  dropOldest(): Promise<boolean>
  /** True when `uid` is a kept (not spare) process's user. */
  hasUid(uid: number): boolean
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

/** The chats whose last end is remembered: several times what a container holds in an hour. */
const ENDED_MAX = 256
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
  /** The chat has a run listed: its process here is being taken right now. */
  chatBusy?: (chatId: string) => boolean
  /** The container's free memory (`/proc/meminfo`), null where it can't be read: then nothing is ended for it. */
  freeBytes?: () => number | null
  /**
   * Whether the work disk is under its floor. A start on a kept process or spare skips the check a new session user gets
   * (`SessionUsers.allocate`), so one is then ended, and the start's new user makes room or is refused.
   */
  diskLow?: () => boolean
}): KeptTable {
  const max = deps.max ?? KEEP_MAX
  const idleMs = deps.idleMs ?? KEEP_IDLE_MS
  type Entry = ({ kind: 'kept' } & KeptProcess | { kind: 'spare' } & SpareProcess) & { timer: unknown }
  /** Oldest first (a Map keeps insertion order; a taken process goes back in at the end). */
  const table = new Map<string, Entry>()
  const ending = new Map<string, Promise<void>>()
  /** Each chat's last ended process's `why`, until its next run asks (the oldest go past `ENDED_MAX`). */
  const ended = new Map<string, string>()
  const noteEnded = (chatId: string, why: string) => {
    ended.delete(chatId)
    ended.set(chatId, why)
    if (ended.size > ENDED_MAX) ended.delete(ended.keys().next().value!)
  }
  const spares = () => [...table.values()].filter((e) => e.kind === 'spare')
  const newChats = (e: Entry) => e.kind === 'spare' && e.spare.expect === undefined
  const waiting = (e: Entry) => !newChats(e)

  /**
   * The chat whose process gives its place, among those `may` allows: the rule in this file's header. `asking`: whose
   * the place is, then whose spares are being set up, each counted as a place held (empty: the place is nobody's, as for
   * memory). `without`: chats already chosen to go, counted as gone. Undefined when none may go.
   */
  const giving = (asking: readonly Person[], may: (e: Entry) => boolean, ...without: (string | undefined)[]): string | undefined => {
    const here = [...table.values()].filter((e) => !without.includes(e.chatId))
    const holds = new Map<Person, number>()
    for (const p of [...asking, ...here.map((e) => e.person)]) holds.set(p, (holds.get(p) ?? 0) + 1)
    const rank = (e: Entry) => holds.get(e.person)! + (asking.length > 0 && e.person === asking[0] ? 0.5 : 0)
    let gives: Entry | undefined
    for (const e of here) {
      if (may(e) && deps.chatBusy?.(e.chatId) !== true && (gives === undefined || rank(e) > rank(gives))) gives = e
    }
    return gives?.chatId
  }
  const givingAny = (asking: readonly Person[]) => giving(asking, waiting) ?? giving(asking, newChats)

  const drop = (chatId: string, why: string): Promise<void> => {
    const k = table.get(chatId)
    if (k === undefined) return ending.get(chatId) ?? Promise.resolve()
    table.delete(chatId)
    deps.timers.clearTimeout(k.timer)
    deps.log({ type: k.kind === 'spare' ? 'spare_session_ended' : 'kept_session_ended', runId: k.runId, why })
    noteEnded(chatId, why)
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

  let memoryTimer: unknown
  let unreadSaid = false
  /**
   * How far the free memory is under `KEEP_FREE_BYTES`; 0 when there's enough, or it can't be read (said once). A read
   * that throws is one that can't be: thrown on, it would end the root and every running turn from the timer below.
   */
  const memoryShort = (): number => {
    let free: number | null | undefined = null
    let error: string | undefined
    try {
      free = deps.freeBytes?.()
    } catch (e) {
      error = safeError(e)
    }
    if (free === null && !unreadSaid) {
      unreadSaid = true
      deps.log({ type: 'kept_memory_unread', ...(error === undefined ? {} : { error }) })
    }
    return free == null ? 0 : Math.max(0, KEEP_FREE_BYTES - free)
  }
  /** Measures the memory once per `KEEP_MEMORY_CHECK_MS` for as long as anything waits. */
  const watchMemory = () => {
    if (memoryTimer !== undefined || table.size === 0) return
    memoryTimer = deps.timers.setTimeout(() => {
      memoryTimer = undefined
      for (let n = Math.ceil(memoryShort() / KEEP_SESSION_BYTES); n > 0; n--) {
        const chatId = givingAny([])
        if (chatId === undefined) break
        void drop(chatId, 'memory')
      }
      watchMemory()
    }, KEEP_MEMORY_CHECK_MS)
  }

  /** The Worker hears one word for every cause; this line says which it was. */
  const full = (why: 'memory' | 'person' | 'spares' | 'places') => {
    deps.log({ type: 'spare_refused_full', why })
    return 'full' as const
  }
  const roomForSpare = (chatId: string, person: Person, pending: readonly Person[] = []): null | 'chat_busy' | 'full' => {
    const here = table.get(chatId)
    const old = here?.kind === 'kept' && here.replaceable === true && deps.chatBusy?.(chatId) !== true ? chatId : undefined
    if ((here !== undefined && old === undefined) || ending.has(chatId)) return 'chat_busy'
    if (memoryShort() > 0) return full('memory')
    const asking = [person, ...pending]
    // Everyone's spares, those being set up too.
    const held = [...spares().map((e) => e.person), ...pending]
    const ownFull = person !== undefined && held.filter((p) => p === person).length >= SPARE_PER_PERSON
    // Both places are found before either process ends: a refusal costs nobody theirs.
    let spare: string | undefined
    if (ownFull || held.length >= SPARE_MAX) {
      spare = giving(asking, (e) => e.kind === 'spare' && waiting(e) && (!ownFull || e.person === person), old)
      if (spare === undefined) return full(ownFull ? 'person' : 'spares')
    }
    const going = [old, spare].filter((c) => c !== undefined).length
    if (table.size - going + pending.length >= max) {
      const gives = giving(asking, waiting, old, spare)
      if (gives === undefined) return full('places')
      void drop(gives, 'displaced')
    }
    if (spare !== undefined) void drop(spare, 'displaced')
    if (old !== undefined) void drop(old, 'replaced')
    return null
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
      while (table.size >= max) {
        const gives = givingAny([k.person])
        if (gives === undefined) break
        void drop(gives, 'full')
      }
      // At its age no start may take it, and while it is here the chat gets no session ahead (`chat_busy`) unless it is
      // `replaceable`.
      const ageLeft = k.state.bornAt + KEEP_MAX_AGE_MS - deps.timers.now()
      const timer = deps.timers.setTimeout(() => void drop(k.chatId, ageLeft < idleMs ? 'old' : 'idle'), Math.min(ageLeft, idleMs))
      table.set(k.chatId, { kind: 'kept', ...k, timer })
      // None could go (every one is being taken): this one isn't kept.
      if (table.size > max) void drop(k.chatId, 'full')
      watchExit(k.chatId, k.handle)
      watchMemory()
    },
    addSpare(s) {
      if (roomForSpare(s.chatId, s.person) !== null) return false
      const timer = deps.timers.setTimeout(() => void drop(s.chatId, 'unused'), spareLife(s.spare))
      table.set(s.chatId, { kind: 'spare', ...s, timer })
      watchExit(s.chatId, s.handle)
      watchMemory()
      return true
    },
    roomForSpare,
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
        : deps.diskLow?.() ? 'disk_low'
        : k.kind === 'spare' ? spareRefusal(k.spare, config, protocol, keep)
        : takeRefusal(k.state, config, protocol, deps.timers.now())
      if (refusal !== null) {
        const launch = k.kind === 'spare' ? k.spare.launch : k.state.launch
        const differs = refusal === 'another launch' ? launchDiff(launch, config, protocol) : undefined
        if (k.kind === 'spare') refused?.(SPARE_REFUSALS[refusal], differs)
        else if (differs !== undefined) refused?.(null, differs)
        if (differs !== undefined) deps.log({ type: k.kind === 'spare' ? 'spare_launch_differs' : 'kept_launch_differs', runId: k.runId, fields: differs })
        void drop(config.chatId, refusal)
        return null
      }
      table.delete(config.chatId)
      deps.timers.clearTimeout(k.timer)
      const { timer: _t, kind: _k, ...taken } = k
      return taken
    },
    takeEnded(chatId) {
      const why = ended.get(chatId)
      ended.delete(chatId)
      return why
    },
    notKept: (chatId) => noteEnded(chatId, 'not_kept'),
    settled: (chatId) => ending.get(chatId) ?? Promise.resolve(),
    async dropOldest() {
      const chatId = givingAny([])
      if (chatId === undefined) return false
      await drop(chatId, 'pool')
      return true
    },
    hasUid: (uid) => [...table.values()].some((k) => k.kind === 'kept' && k.user.uid === uid),
    prestartOf: (uid) => [...table.values()].find((k): k is Entry & { kind: 'spare' } => k.kind === 'spare' && k.user.uid === uid)?.prestart,
    dropUid(uid, why) {
      const k = [...table.values()].find((v) => v.kind === 'kept' && v.user.uid === uid)
      if (k !== undefined) void drop(k.chatId, why)
    },
    async dropAll() {
      deps.timers.clearTimeout(memoryTimer)
      memoryTimer = undefined
      for (const chatId of [...table.keys()]) void drop(chatId, 'stop')
      await Promise.all([...ending.values()])
    },
    size: () => table.size,
    spares: () => spares().length,
  }
}
