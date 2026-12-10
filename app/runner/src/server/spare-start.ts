// `POST /spares` (the `SESSION_PRESTART` switch, `SPEED_VERSION` only): the Worker asks for a new chat's session process
// ahead of its first message. The root answers at once, then sets the spare up in the background: a session user of its
// own (the pool is asked once, and never ends a kept process for it), the brand's skills, the process, and on its `ready`
// the launch instead of a run (src/server/session-host.ts `spare`). As soon as the launch is sent (no answer is waited
// for), the process waits in the kept table (src/server/kept.ts) for the chat's first start, which takes it only on the
// identical launch; a session that says anything before that start is ended. Every way a setup fails ends the process and releases its user; nothing a failed setup leaves is retried.
import { randomBytes } from 'node:crypto'
import type { ChildProcess } from 'node:child_process'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { SpareStart } from '../../../shared/protocol/spare.ts'
import { monotonicMs } from '../protocol/local.ts'
import type { SessionUser, SessionUsers } from '../session/seam.ts'
import { launchKey } from '../session/keep.ts'
import { safeError } from '../safe-error.ts'
import { json, readJson } from './answer.ts'
import type { KeptTable } from './kept.ts'
import type { Timers } from './pusher.ts'
import { RunStream } from './run-stream.ts'
import { hostSession } from './session-host.ts'

/** How long a spare's process has to say `ready`. */
export const SPARE_READY_MS = 3_000

export type Spares = {
  /** `POST /spares` with an accepted protocol at `SPEED_VERSION` or above. */
  serve(req: IncomingMessage, res: ServerResponse, protocol: number): Promise<void>
  /** The chat's spare setup, while one runs: resolves once its process is in the kept table or gone. */
  setup(chatId: string): Promise<void> | undefined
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
  spawn: (user: SessionUser) => ChildProcess
  release: (chatId: string, user: SessionUser, id: string) => Promise<void>
  stopGraceMs: number
  timers: Timers
  log: (entry: Record<string, unknown>) => void
}): Spares {
  const pending = new Map<string, Promise<void>>()
  const keepOf = (launch: SpareStart) => deps.sessionKeep && launch.keepSession === true && launch.webFetchTyped === undefined

  async function setUp(id: string, launch: SpareStart, protocol: number): Promise<void> {
    const { chatId } = launch
    let user: SessionUser
    try {
      user = await deps.users.allocate(chatId)
    } catch (e) {
      return deps.log({ type: 'spare_failed', runId: id, why: 'user', error: safeError(e) })
    }
    // The run's own guards (app.ts `checkUser`): never root (released at once), never a uid a run holds (not released: it is that run's).
    if (user.uid === 0 || user.gid === 0) {
      deps.log({ type: 'spare_failed', runId: id, why: 'root' })
      return deps.release(chatId, user, id)
    }
    if (deps.uidBusy(user.uid)) return deps.log({ type: 'spare_failed', runId: id, why: 'uid busy' })
    try {
      await deps.users.writeBrandSkills(chatId, user, launch.brandSkills ?? [])
    } catch (e) {
      deps.log({ type: 'spare_failed', runId: id, why: 'skills', error: safeError(e) })
      return deps.release(chatId, user, id)
    }
    if (deps.stopping()) return deps.release(chatId, user, id)
    const keep = keepOf(launch)
    const bornAt = deps.timers.now()
    let child: ChildProcess
    try {
      child = deps.spawn(user)
    } catch (e) {
      deps.log({ type: 'spare_failed', runId: id, why: 'spawn', error: safeError(e) })
      return deps.release(chatId, user, id)
    }
    const { keepSession: _keep, ...sent } = launch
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
    })
    // The session says `ready` as soon as it runs (its CLI starts after): one that doesn't soon is no spare, and a first
    // start waiting on this setup waits no longer than this.
    const readyBy = deps.timers.setTimeout(() => handle.kill(), SPARE_READY_MS)
    const how = await handle.done
    deps.timers.clearTimeout(readyBy)
    // Added with nothing awaited since the check, even when the chat's first start is waiting on this setup: that start
    // takes it or ends it through the table, and allocates only once its user is released (the pool gives a chat the
    // same user, so this setup must never release one a run holds).
    if (how === 'idle' && !deps.stopping() && deps.kept.addSpare({ chatId, runId: id, user, handle, spare: { launch: launchKey(launch, protocol), keep, bornAt } })) {
      return deps.log({ type: 'spare_started', runId: id })
    }
    deps.log({ type: 'spare_failed', runId: id, why: how === 'idle' ? 'not added' : 'ended' })
    handle.kill()
    await handle.exited
    await deps.release(chatId, user, id)
  }

  return {
    async serve(req, res, protocol) {
      if (!deps.on) return json(res, 409, { refused: 'off' })
      if (deps.stopping()) return json(res, 409, { refused: 'stopping' })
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
      const refreshed = deps.kept.refreshSpare(chatId, { launch: launchKey(launch, protocol), keep: keepOf(launch) })
      if (refreshed !== null) {
        deps.log({ type: 'spare_refreshed', runId: refreshed })
        return json(res, 202, { started: true })
      }
      const room = deps.kept.spareRoom(chatId, pending.size)
      if (room !== null) return json(res, 409, { refused: room })
      const id = `s_${randomBytes(9).toString('base64url')}`
      const setup = setUp(id, launch, protocol)
        .catch((e: unknown) => deps.log({ type: 'spare_failed', runId: id, why: 'setup', error: safeError(e) }))
        .finally(() => pending.delete(chatId))
      pending.set(chatId, setup)
      json(res, 202, { started: true })
    },
    setup: (chatId) => pending.get(chatId),
    settled: async () => void (await Promise.all([...pending.values()])),
  }
}
