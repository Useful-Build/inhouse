// `getTrace` is async (the steps come from the agent), but the screens read them while they render. This keeps what the
// agent answered, asks once per id, and tells readers when an answer arrived. `useTraces()` makes a component re-render
// then; `traceOf(id)` reads one (undefined until it has arrived, null when the agent has none).
import { useSyncExternalStore } from 'react'
import { agent } from '../../agent'
import type { Trace } from '../../agent/types'
import { useUi } from '../../state/store'

const cache = new Map<string, Trace | null>()
const asked = new Set<string>()
/** Reads that failed (U-04): read as `null` (no steps to show) until `retryTrace` asks again, never cached for good. */
const failed = new Set<string>()
const listeners = new Set<() => void>()
let version = 0

/** The scenario changes what the demo's steps say (a tool can fail), so it's part of the key. */
const keyOf = (id: string) => `${useUi.getState().scenario}|${id}`

/** The reads out, by key: each settles once its answer is in the cache or its failure noted (readers told). */
const reading = new Map<string, Promise<void>>()

function ask(key: string, id: string): Promise<void> {
  const out = reading.get(key)
  if (out) return out
  asked.add(key)
  const read = agent.getTrace(id).then(t => { cache.set(key, t) }, (e: unknown) => { console.warn('Inhouse: could not read the steps.', e); failed.add(key) })
    .finally(() => { reading.delete(key); version++; listeners.forEach(l => l()) })
  reading.set(key, read)
  return read
}

export function traceOf(id: string): Trace | null | undefined {
  // A message the client made itself (a send the server refused) has no turn, so no id: there are no steps to ask for.
  if (id === '') return null
  const key = keyOf(id)
  if (cache.has(key)) return cache.get(key)
  if (failed.has(key)) return null
  if (!asked.has(key)) void ask(key, id)
  return undefined
}

/**
 * The trace when it has been read, without asking for it: a stored answer's steps row is drawn from its summary, and its
 * trace is read only when the row opens (`loadTrace`).
 */
export function peekTrace(id: string): Trace | null | undefined {
  if (id === '') return null
  const key = keyOf(id)
  return cache.has(key) ? cache.get(key) : failed.has(key) ? null : undefined
}

/** Reads `id`'s trace if it isn't here yet. False when the read failed (asked again on the next call). */
export async function loadTrace(id: string): Promise<boolean> {
  const key = keyOf(id)
  if (id === '' || cache.has(key)) return true
  retryTrace(id)
  await ask(key, id)
  return cache.has(key)
}

/** Whether the read of `id`'s steps failed (the trace window offers Retry). */
export const traceFailed = (id: string): boolean => failed.has(keyOf(id))
/** Asks for a trace whose read failed again. */
export function retryTrace(id: string): void {
  const key = keyOf(id)
  if (!failed.delete(key)) return
  asked.delete(key)
  version++
  listeners.forEach(l => l())
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } }
/** Re-renders when a trace arrives. */
export const useTraces = (): number => useSyncExternalStore(subscribe, () => version)
