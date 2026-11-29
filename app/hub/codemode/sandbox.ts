// Running one script in the loader's sandbox (P5 W2, A.3; moved out of run.ts for Stage 1 M4-K1 so the Node project
// tests it with a stand-in loader). run.ts gives it the one Workers-only part, each script's RpcTarget (`bindingFor`).
// - The id is a pure function of the code (script.ts); the deadline closes the ScriptApi, so a late call reaches nothing.
// - M4-K1 (#808 round 1): one live run per id, and what a warm isolate may carry from earlier runs of its id
//   (isolates.ts): the run waits for the id's last run to settle before it starts, learns from the loader whether it
//   loaded the code cold, and answers `carried` (route.ts frames a code_run answer with it).
import { DEADLINE_MS, LIMITS } from './caps'
import type { ScriptApi } from './api'
import { sharedLedger, type IsolateLedger } from './isolates'
import { BAD_RETURN, codeScriptId, codeWorkerCode, errorText, readReturn, scriptId, workerCode } from './script'
import type { CodeMode, CodeModeOutcome, ScriptKind } from './types'

export type SandboxDeps = {
  loader: Pick<WorkerLoader, 'get'>
  bumpCounter: CodeMode['bumpCounter']
  now?: () => number
  /** The deadline's timer; tests inject one. Returns a cancel. */
  setTimer?: (ms: number, fn: () => void) => () => void
  /** Test spy: called each time the loader asks for a script's code. */
  onCodeRequested?: (id: string) => void
  /** The warm-isolate ledger (default: the hub isolate's one; tests pass their own). */
  ledger?: IsolateLedger
  /** The script's one RpcTarget over its ScriptApi (run.ts). */
  bindingFor(kind: ScriptKind, api: ScriptApi): unknown
}

const realTimer = (ms: number, fn: () => void): (() => void) => {
  const t = setTimeout(fn, ms)
  return () => clearTimeout(t)
}

type Settled = { kind: 'value'; value: unknown } | { kind: 'error'; error: unknown } | { kind: 'timeout' }

/** Drops an RPC stub the sandbox may have returned instead of a string. */
function dispose(v: unknown): void {
  try {
    const d = (v as { [Symbol.dispose]?: unknown } | null)?.[Symbol.dispose]
    if (typeof d === 'function') d.call(v)
  } catch {
    // Nothing to keep.
  }
}

export function createSandbox(deps: SandboxDeps): CodeMode {
  const now = deps.now ?? (() => Date.now())
  const setTimer = deps.setTimer ?? realTimer
  const ledger = deps.ledger ?? sharedLedger
  return {
    bumpCounter: (key, limit, ttlMs) => deps.bumpCounter(key, limit, ttlMs),
    async run(code: string, api: ScriptApi, kind: ScriptKind = 'shop'): Promise<CodeModeOutcome> {
      const id = kind === 'code' ? await codeScriptId(code) : await scriptId(code)
      // One live run per id: an earlier run's binding is closed before this one's exists.
      const release = await ledger.acquire(id)
      const started = now()
      // The script's clock starts here, not while it waited its turn.
      api.begin()
      let cold = false
      let cancel: () => void = () => {}
      const deadline = new Promise<Settled>(resolve => {
        cancel = setTimer(DEADLINE_MS, () => {
          api.close()
          resolve({ kind: 'timeout' })
        })
      })
      let settled: Settled
      let carried: CodeModeOutcome['carried']
      try {
        const worker = deps.loader.get(id, () => {
          cold = true
          deps.onCodeRequested?.(id)
          return kind === 'code' ? codeWorkerCode(code) : workerCode(code)
        })
        const entry = worker.getEntrypoint('Script', { limits: { ...LIMITS } }) as unknown as { run(binding: unknown): Promise<unknown> }
        const call = (async () => entry.run(deps.bindingFor(kind, api)))().then(
          (value): Settled => ({ kind: 'value', value }),
          (error: unknown): Settled => ({ kind: 'error', error }),
        )
        settled = await Promise.race([call, deadline])
      } catch (error) {
        settled = { kind: 'error', error }
      } finally {
        cancel()
        api.close()
        // Closed first, so nothing more reaches the script's sources; then the id's history, then the next run may go.
        carried = ledger.settle(id, cold, api.sources)
        release()
      }
      const base = { calls: api.calls, bytes: api.bytes, ms: now() - started, carried }
      if (settled.kind === 'timeout') return { outcome: 'timeout', error: `Error: the script ran past ${DEADLINE_MS / 1000} s`, ...base }
      if (settled.kind === 'error') return { outcome: 'error', error: errorText(settled.error), ...base }
      const read = readReturn(settled.value)
      if (!read.ok) {
        dispose(settled.value)
        return { outcome: 'bad_return', error: `Error: ${BAD_RETURN}`, ...base }
      }
      return { outcome: 'ok', result: read.value, ...base }
    },
  }
}
