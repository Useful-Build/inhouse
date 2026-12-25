// `getTrace` is async (the steps come from the agent), but the screens read them while they render. This keeps what the
// agent answered, asks once per id, and tells readers when an answer arrived. `useTraces()` makes a component re-render
// then; `traceOf(id)` reads one (undefined until it has arrived, null when the agent has none).
import { useSyncExternalStore } from 'react'
import { agent } from '../../agent'
import type { Trace } from '../../agent/types'
import { useUi } from '../../state/store'

const cache = new Map<string, Trace | null>()
/** Each id's read, asked once (again only after `retryTrace`, or while the run it tells is still going); it settles once its answer is cached or its failure noted. */
const reads = new Map<string, Promise<void>>()
/** Reads that failed (U-04): read as `null` (no steps to show) until `retryTrace` asks again, never cached for good. */
const failed = new Set<string>()
const listeners = new Set<() => void>()
let version = 0
/** How long after a trace read mid-run it is read again, until one says the run is over. */
export const RUNNING_REREAD_MS = 5000
/** The longest wait after failed reads of a running trace: it is always read again while someone shows it. */
export const FAILED_REREAD_MAX_MS = 60_000
/** Failed reads in a row of a trace that is on screen: each doubles the wait, and a good read clears it. */
const misses = new Map<string, number>()

function read(id: string, key: string): void {
  reads.set(key, agent.getTrace(id).then(
    t => { cache.set(key, t); misses.delete(key); if (t?.running) dueAgain(key) },
    (e: unknown) => {
      console.warn('Inhouse: could not read the steps.', e)
      // One read mid-run stays on screen, and the next read is still due.
      if (cache.has(key)) { misses.set(key, (misses.get(key) ?? 0) + 1); dueAgain(key) }
      else failed.add(key)
    },
  ).finally(tell))
}

/** Makes a running trace due again soon: whoever still shows it asks as they re-render, and nobody asks for one no longer on screen. */
function dueAgain(key: string): void {
  setTimeout(() => { reads.delete(key); tell() }, Math.min(FAILED_REREAD_MAX_MS, RUNNING_REREAD_MS * 2 ** (misses.get(key) ?? 0)))
}
const tell = (): void => { version++; listeners.forEach(l => l()) }

/** The scenario changes what the demo's steps say (a tool can fail), so it's part of the key. */
const keyOf = (id: string) => `${useUi.getState().scenario}|${id}`

/**
 * `ask`: false reads only what has arrived, asking for nothing (a stored answer's steps row is drawn from its summary, and
 * its trace is read when the row opens: `loadTrace`).
 */
export function traceOf(id: string, ask = true): Trace | null | undefined {
  // A message the client made itself (a send the server refused) has no turn, so no id: there are no steps to ask for.
  if (id === '') return null
  const key = keyOf(id)
  if (ask && !reads.has(key)) read(id, key)
  if (cache.has(key)) return cache.get(key)
  return failed.has(key) ? null : undefined
}

/** Reads `id`'s trace if it isn't here yet; rejects when the read failed (asked again on the next call). */
export async function loadTrace(id: string): Promise<void> {
  retryTrace(id)
  if (traceOf(id) === undefined) await reads.get(keyOf(id))
  if (traceFailed(id)) throw new Error('could not read the steps')
}

/** Whether the read of `id`'s steps failed (the trace window offers Retry). */
export const traceFailed = (id: string): boolean => failed.has(keyOf(id))
/** Asks for a trace whose read failed again. */
export function retryTrace(id: string): void {
  const key = keyOf(id)
  if (!failed.delete(key)) return
  reads.delete(key)
  tell()
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
/** Re-renders when a trace arrives. */
export const useTraces = (): number => useSyncExternalStore(subscribe, () => version)
