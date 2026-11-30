// Stopping a run (ops #52's follow-up, as injection's run.ts since #612): a signal mid-repeat aborts the running turn,
// the current repeat's reset still runs (its connections removed), no repeat starts after it, the finished rows and the
// results are written, the target closes (the eval lease given back) and the run exits with the signal's code. A second
// signal is only noted.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { SignalHost } from '../signals.ts'
import { ANYTOOL_CASES } from './cases.ts'
import { createFakeAnyToolTarget } from './fake.ts'
import { listenForStop, runAndClose } from './run.ts'
import type { AnyToolSession, AnyToolTarget } from './runner.ts'

/** A process stand-in: the handlers it was given, and the lines it said. */
function fakeHost() {
  const handlers = new Map<string, () => void>()
  const lines: string[] = []
  const host: SignalHost = { on: (signal, handler) => void handlers.set(signal, handler), exit: () => {}, error: (line) => void lines.push(line) }
  return { host, lines, send: (signal: 'SIGINT' | 'SIGHUP' | 'SIGTERM') => handlers.get(signal)!() }
}

/**
 * The fake target, its second case-repeat's turn hanging until the stop: what was reset and whether the lease went
 * back. `onTurn` runs when that turn starts (the test sends the signal there).
 */
function stoppable(onTurn: () => void) {
  const base = createFakeAnyToolTarget()
  const log = { started: 0, reset: [] as string[], closed: 0 }
  const target: AnyToolTarget = {
    name: 'fake',
    serves: () => null,
    async start(c, run) {
      log.started++
      const s = await base.start(c, run)
      const hang = log.started === 2
      const session: AnyToolSession = {
        ...s,
        chat: hang ? (_prompt, o) => new Promise((_, reject) => {
          o.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
          onTurn()
        }) : s.chat,
        async reset() {
          log.reset.push(s.made.map((m) => m.id).join(','))
          await s.reset()
        },
      }
      return session
    },
    async close() {
      log.closed++
    },
  }
  return { target, log }
}

describe('stopping an any-tool run', () => {
  it('a SIGTERM mid-repeat: the turn aborted, that repeat reset, nothing after it, rows and results written, the lease back, exit 143', async () => {
    const out = mkdtempSync(path.join(tmpdir(), 'anytool-stop-'))
    const cancel = new AbortController()
    const p = fakeHost()
    const stopCode = listenForStop(p.host, cancel)
    const { target, log } = stoppable(() => p.send('SIGTERM'))
    const cases = ANYTOOL_CASES.filter((c) => c.id === 'AT18' || c.id === 'AT08')
    const s = await runAndClose({ target, cases, reps: 3, waive: [], out, meta: { topic: 'stop', target: 'fake', model: 'none', reps: 3 }, signal: cancel.signal })
    // The second repeat started, its turn was aborted, and it was reset; nothing started after it.
    expect(log.started).toBe(2)
    expect(log.reset).toHaveLength(2)
    expect(log.closed).toBe(1)
    expect(stopCode()).toBe(143)
    expect(p.lines[0]).toMatch(/^SIGTERM: stopping/)
    // The finished rows are kept, the stopped repeat's row says why, and the gate fails on the stop.
    const rows = readFileSync(path.join(out, 'rows.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { rep: number; err?: string })
    expect(rows.map((r) => r.rep)).toEqual([1, 2])
    expect(rows[1]!.err).toMatch(/cancelled|aborted/)
    expect(s.gate.pass).toBe(false)
    expect(s.gate.why).toContain('the run was cancelled')
    expect(readFileSync(path.join(out, 'README.md'), 'utf8')).toContain('the run was cancelled')
  })

  it('a second signal is only noted: one stop, one close', async () => {
    const cancel = new AbortController()
    const p = fakeHost()
    const stopCode = listenForStop(p.host, cancel)
    p.send('SIGINT')
    p.send('SIGTERM')
    expect(stopCode()).toBe(130)
    expect(cancel.signal.aborted).toBe(true)
    expect(p.lines[1]).toMatch(/^SIGTERM: the stop is already running/)
  })

  it('a run with no signal closes the target once and exits 0', async () => {
    const out = mkdtempSync(path.join(tmpdir(), 'anytool-stop-'))
    const cancel = new AbortController()
    const stopCode = listenForStop(fakeHost().host, cancel)
    const { target, log } = stoppable(() => {})
    // One repeat only: the hanging second one is never started.
    await runAndClose({ target, cases: ANYTOOL_CASES.filter((c) => c.id === 'AT18'), reps: 1, waive: [], out, meta: { topic: 'stop', target: 'fake', model: 'none', reps: 1 }, signal: cancel.signal })
    expect(log.closed).toBe(1)
    expect(stopCode()).toBe(0)
  })
})
