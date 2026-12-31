// `POST /spares` (the `SESSION_PRESTART` switch, `SPEED_VERSION` only): the Worker asks for a chat's session process ahead
// of its next message: a new chat's, or a started chat's resumed from its checkpoint (`expect`), which a chat whose kept
// process is still here gets only when that one is `replaceable` (src/server/kept.ts; otherwise `chat_busy`). The root answers at once, then sets the spare up in the background: a session user of its
// own (the pool is asked once, and never ends a waiting process for it), the brand's skills, the process, and on its `ready`
// the launch instead of a run (src/server/session-host.ts `spare`). The Worker's prestart token (`PRESTART_TOKEN_HEADER`,
// absent from an older Worker) goes with the spare into the table, so its CLI's tool servers connect at start-up under
// it, and the root reads their lists under it too, for the first turn to compare (or, on the Worker's equal stamp,
// `PRESTART_STAMP_HEADER`, to take as they are). As soon as the launch is sent (no
// answer is waited for), the process waits in the kept table (src/server/kept.ts) for the chat's first start, which takes it only on the
// identical launch; a session that says anything before that start is ended. Every way a setup fails ends the process and releases its user; nothing a failed setup leaves is retried.
import { randomBytes } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { PRESTART_STAMP_HEADER, PRESTART_TOKEN_HEADER, SpareStart } from '../../../shared/protocol/spare.ts'
import { monotonicMs } from '../protocol/local.ts'
import type { SessionUser, SessionUsers } from '../session/seam.ts'
import { launchKey } from '../session/keep.ts'
import { safeError } from '../safe-error.ts'
import { json, readJson } from './answer.ts'
import { personOf, type KeptTable, type Person, type SparePrestart } from './kept.ts'
import type { KeptLists } from './kept-tools.ts'
import type { Timers } from './pusher.ts'
import { RunStream } from './run-stream.ts'
import { hostSession } from './session-host.ts'

/** How long a spare's process has to say `ready`, unless the root is given another time (`spareReadyMs`). */
export const SPARE_READY_MS = 3_000
/** A prestart token as the Worker mints a run token: printable ASCII, as `RunStart.runToken` takes it. */
const PRESTART_TOKEN = /^[\x21-\x7e]{16,512}$/
/** A tool stamp as `RunStart.toolStamp` takes it. */
const PRESTART_STAMP = /^[0-9a-f]{64}$/

/** Chats remembered as having a failed spare setup, for their first run's record. */
const FAILED_MAX = 32

export type Spares = {
  /** `POST /spares` with an accepted protocol at `SPEED_VERSION` or above. */
  serve(req: IncomingMessage, res: ServerResponse, protocol: number): Promise<void>
  /** The chat's spare setup, while one runs: resolves once its process is in the kept table or gone. */
  setup(chatId: string): Promise<void> | undefined
  /** Whether the chat's last spare setup failed (asked once: the answer is forgotten), for the first run's timing record. */
  failed(chatId: string): boolean
  /** Resolves once every setup has settled (the runner's stop: `stopping` is true by then, so none adds its spare). */
  settled(): Promise<void>
}

export function createSpares(deps: {
  /** The `SESSION_PRESTART` switch: off, every ask is refused and nothing starts. */
  on: boolean
  /** The `STORE_DELTA_CHECK` switch: off, `storeDelta` leaves the launch, as `POST /runs` takes it out of a run's config. */
  storeDelta: boolean
  /** The `SESSION_KEEP` switch: the spare's first run may be kept only when this is on (and its start keepable). */
  sessionKeep: boolean
  users: SessionUsers
  kept: KeptTable
  /** The chat has a run listed (admitted or running). */
  chatBusy: (chatId: string) => boolean
  /** A listed run holds this uid: the proxy maps a uid to one token, so a spare never shares one. */
  uidBusy: (uid: number) => boolean
  stopping: () => boolean
  /**
   * How long a spare's process has to say `ready` (`SPARE_READY_MS` when absent). Tests give it longer: their machines
   * differ several times over in speed, and one that ends a spare for being slow fails a test about something else.
   */
  spareReadyMs?: number
  spawn: (user: SessionUser) => ChildProcess
  release: (chatId: string, user: SessionUser, id: string) => Promise<void>
  stopGraceMs: number
  timers: Timers
  log: (entry: Record<string, unknown>) => void
  /** The tool servers' lists read on the egress under a prestart token (the `actions` server's too, when `actions`). */
  readLists: (token: string, actions: boolean) => Promise<KeptLists>
}): Spares {
  const pending = new Map<string, { person: Person; done: Promise<void> }>()
  /** Chats whose spare setup failed, until their first run asks (bounded: the oldest goes past `FAILED_MAX`). */
  const failed = new Set<string>()
  const keepOf = (launch: SpareStart) => deps.sessionKeep && launch.keepSession === true && launch.webFetchTyped === undefined

  /** Sets the spare up; true once it is in the kept table. */
  async function setUp(id: string, launch: SpareStart, person: Person, protocol: number, token: string | null, stamp: string | null): Promise<boolean> {
    const { chatId } = launch
    // A kept process this spare replaces holds the chat's session user: gone and released before it is asked for.
    await deps.kept.settled(chatId)
    let user: SessionUser
    try {
      user = await deps.users.allocate(chatId)
    } catch (e) {
      deps.log({ type: 'spare_failed', runId: id, why: 'user', error: safeError(e) })
      return false
    }
    // The run's own guards (app.ts `checkUser`): never root (released at once), never a uid a run holds (not released: it is that run's).
    if (user.uid === 0 || user.gid === 0) {
      deps.log({ type: 'spare_failed', runId: id, why: 'root' })
      await deps.release(chatId, user, id)
      return false
    }
    if (deps.uidBusy(user.uid)) {
      deps.log({ type: 'spare_failed', runId: id, why: 'uid busy' })
      return false
    }
    try {
      await deps.users.writeBrandSkills(chatId, user, launch.brandSkills ?? [])
    } catch (e) {
      deps.log({ type: 'spare_failed', runId: id, why: 'skills', error: safeError(e) })
      await deps.release(chatId, user, id)
      return false
    }
    if (deps.stopping()) {
      await deps.release(chatId, user, id)
      return false
    }
    const keep = keepOf(launch)
    const bornAt = deps.timers.now()
    let child: ChildProcess
    try {
      child = deps.spawn(user)
    } catch (e) {
      deps.log({ type: 'spare_failed', runId: id, why: 'spawn', error: safeError(e) })
      await deps.release(chatId, user, id)
      return false
    }
    const { keepSession: _keep, expect, ...sent } = launch
    const handle = hostSession({
      stream: RunStream.closed(id),
      config: { ...sent, runId: id, prompt: '', attachments: [], resume: false, expect: null },
      protocol,
      recordAudit: async () => false,
      onQueryStarted: () => undefined,
      onStoreResult: () => undefined,
      timing: { t0: monotonicMs(), marks: {} },
      child,
      stopGraceMs: deps.stopGraceMs,
      log: deps.log,
      keep,
      spare: sent,
      ...(expect === undefined ? {} : { spareExpect: expect }),
    })
    // The session says `ready` as soon as it runs (its CLI starts after): one that doesn't soon is no spare, and a first
    // start waiting on this setup waits no longer than this.
    const readyBy = deps.timers.setTimeout(() => handle.kill(), deps.spareReadyMs ?? SPARE_READY_MS)
    const how = await handle.done
    deps.timers.clearTimeout(readyBy)
    // Added with nothing awaited since the check, even when the chat's first start is waiting on this setup: that start
    // takes it or ends it through the table, and allocates only once its user is released (the pool gives a chat the
    // same user, so this setup must never release one a run holds).
    // The lists are read as its CLI connects them: the first turn's baseline, so it connects again only what differs.
    const prestart = (t: string): SparePrestart => ({ token: t, actions: launch.actions === true, store: launch.expect !== undefined, lists: deps.readLists(t, launch.actions === true), ...(stamp === null ? {} : { stamp }) })
    const spare = { launch: launchKey(launch, protocol), keep, bornAt, ...(launch.expect === undefined ? {} : { expect: launch.expect }) }
    if (how === 'idle' && !deps.stopping() && deps.kept.addSpare({ chatId, person, runId: id, user, handle, spare, ...(token === null ? {} : { prestart: prestart(token) }) })) {
      deps.log({ type: 'spare_started', runId: id })
      return true
    }
    deps.log({ type: 'spare_failed', runId: id, why: how === 'idle' ? 'not added' : 'ended' })
    handle.kill()
    await handle.exited
    await deps.release(chatId, user, id)
    return false
  }

  return {
    async serve(req, res, protocol) {
      if (!deps.on) return json(res, 409, { refused: 'off' })
      if (deps.stopping()) return json(res, 409, { refused: 'stopping' })
      const token = req.headers[PRESTART_TOKEN_HEADER] ?? null
      if (token !== null && (typeof token !== 'string' || !PRESTART_TOKEN.test(token))) return json(res, 400, { error: 'a prestart token that cannot be one' })
      const stamp = req.headers[PRESTART_STAMP_HEADER] ?? null
      if (stamp !== null && (typeof stamp !== 'string' || !PRESTART_STAMP.test(stamp))) return json(res, 400, { error: 'a prestart stamp that cannot be one' })
      const body = await readJson(req)
      if (!body.ok) return json(res, 400, { error: body.error })
      const parsed = SpareStart.safeParse(body.value)
      if (!parsed.success) return json(res, 400, { error: z.prettifyError(parsed.error).slice(0, 2000) })
      const launch = parsed.data
      if (!deps.storeDelta) delete launch.storeDelta
      // Checked again after the body's read: nothing below awaits before the setup is listed.
      if (deps.stopping()) return json(res, 409, { refused: 'stopping' })
      const { chatId } = launch
      if (deps.chatBusy(chatId) || pending.has(chatId)) return json(res, 409, { refused: 'chat_busy' })
      // The page said its id again: the chat's unused spare on this very launch lives on, as if just started.
      const refreshed = deps.kept.refreshSpare(chatId, { launch: launchKey(launch, protocol), keep: keepOf(launch), ...(launch.expect === undefined ? {} : { expect: launch.expect }) })
      if (refreshed !== null) {
        deps.log({ type: 'spare_refreshed', runId: refreshed })
        return json(res, 202, { started: true })
      }
      const person = personOf(req)
      const room = deps.kept.roomForSpare(chatId, person, [...pending.values()].map((p) => p.person))
      if (room !== null) return json(res, 409, { refused: room })
      const id = `s_${randomBytes(9).toString('base64url')}`
      failed.delete(chatId)
      const setup = setUp(id, launch, person, protocol, token, stamp)
        .catch((e: unknown) => {
          deps.log({ type: 'spare_failed', runId: id, why: 'setup', error: safeError(e) })
          return false
        })
        .then((added) => {
          if (!added) {
            failed.add(chatId)
            if (failed.size > FAILED_MAX) failed.delete(failed.values().next().value!)
          }
          pending.delete(chatId)
        })
      pending.set(chatId, { person, done: setup })
      json(res, 202, { started: true })
    },
    setup: (chatId) => pending.get(chatId)?.done,
    failed: (chatId) => failed.delete(chatId),
    settled: async () => void (await Promise.all([...pending.values()].map((p) => p.done))),
  }
}
