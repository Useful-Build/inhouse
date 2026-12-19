// Reading a file for the side panel's views.
import { useCallback, useEffect, useState } from 'react'
import type { PanelSource } from './download'

/** A failed read offers `retry`, which reads it again from the loading state. */
export type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed'; retry: () => void }
type Got<T> = { state: 'ready'; value: T } | { state: 'failed' }

/**
 * Reads `read(key)` once per key, and again on `retry`; a read that settles after the panel moved on is dropped. `read`
 * is a module function that always settles: a file's read ends at the panel's deadline (`panelDownload`, download.ts), so
 * the panel always comes to the file or to the failure with its retry.
 */
export function useRead<T>(key: string, read: (key: string, signal: AbortSignal, source: PanelSource) => Promise<T>, source: PanelSource = 'chat'): Load<T> {
  // `tries` counts the retries: each one starts a read of its own, and only its answer is shown.
  const [tries, setTries] = useState(0)
  const [got, setGot] = useState<{ key: string; tries: number; load: Got<T> } | null>(null)
  useEffect(() => {
    const ctl = new AbortController()
    read(key, ctl.signal, source).then(
      value => { if (!ctl.signal.aborted) setGot({ key, tries, load: { state: 'ready', value } }) },
      e => {
        if (ctl.signal.aborted) return
        console.warn('Inhouse: could not read a file for the side panel.', e)
        setGot({ key, tries, load: { state: 'failed' } })
      },
    )
    return () => ctl.abort()
  }, [key, read, tries, source])
  const retry = useCallback(() => setTries(n => n + 1), [])
  if (got === null || got.key !== key || got.tries !== tries) return { state: 'loading' }
  return got.load.state === 'failed' ? { state: 'failed', retry } : got.load
}
