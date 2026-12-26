// Fakes for the kept table's tests (src/server/kept.ts): a clock whose timers fire only when it is advanced, and session
// processes that exit when killed (or when told to).
import { createKeptTable, type KeptProcess, type SpareProcess } from '../../../src/server/kept.ts'
import type { SessionHandle } from '../../../src/server/session-host.ts'
import { launchKey } from '../../../src/session/keep.ts'
import type { RunConfig } from '../../../src/protocol/local.ts'
import { runStart } from './root-client.ts'

export function fakeClock() {
  let now = 0
  const timers = new Map<number, { at: number; fn: () => void }>()
  let id = 0
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number) => (timers.set(++id, { at: now + ms, fn }), id),
      clearTimeout: (h: unknown) => void timers.delete(h as number),
      now: () => now,
    },
    /** Timers still set. */
    set: () => timers.size,
    advance(ms: number) {
      const end = now + ms
      // One at a time, each at its own moment, so a timer set, cleared or set again by an earlier one counts.
      for (;;) {
        const next = [...timers].filter(([, t]) => t.at <= end).sort(([, a], [, b]) => a.at - b.at)[0]
        if (next === undefined) break
        const [k, t] = next
        timers.delete(k)
        now = t.at
        t.fn()
      }
      now = end
    },
  }
}

/** A kept table on a fake clock, with what it released and logged. */
export function table(opts: Pick<Parameters<typeof createKeptTable>[0], 'max' | 'idleMs' | 'chatBusy' | 'freeBytes'> = {}) {
  const clock = fakeClock()
  const released: string[] = []
  const log: Record<string, unknown>[] = []
  const t = createKeptTable({ timers: clock.timers, log: (e) => log.push(e), release: async (chatId) => void released.push(chatId), ...opts })
  const settle = () => new Promise((r) => setImmediate(r))
  return { t, clock, released, log, settle }
}

export function fakeProcess(chatId: string, uid: number): KeptProcess & { killed: () => boolean; exit: () => void } {
  let exit!: () => void
  const exited = new Promise<void>((r) => (exit = r))
  let killed = false
  let gone = false
  void exited.then(() => (gone = true))
  const handle = {
    kill: () => ((killed = true), exit()),
    exited,
    get alive() {
      return !killed && !gone
    },
  } as unknown as SessionHandle
  const config = runStart({ chatId, resume: true, expect: { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }, keepSession: true })
  return {
    chatId,
    runId: `run-${chatId}`,
    user: { uid, gid: 1, user: 'tester', home: '/w', workDir: '/w' },
    handle,
    state: { sessionId: config.sessionId, launch: launchKey(config as RunConfig, 11), checkpoint: { mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }, spentUsd: 0.1, capUsd: 5, turns: 1, bornAt: 0, lists: {} },
    killed: () => killed,
    exit,
  }
}

/** A spare for `chatId` on the launch of `runStart({ chatId, ...over })` (protocol 11), started for `keep`. */
export function fakeSpare(chatId: string, uid: number, over: Record<string, unknown> = {}, keep = false): SpareProcess & { killed: () => boolean; exit: () => void } {
  const { state: _, ...p } = fakeProcess(chatId, uid)
  const launch = launchKey(runStart({ chatId, ...over }) as RunConfig, 11)
  return { ...p, runId: `s_${chatId}`, spare: { launch, keep, bornAt: 0 } }
}
