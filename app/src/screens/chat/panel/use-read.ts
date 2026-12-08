// Reading a file for the side panel's views.
import { useEffect, useState } from 'react'

export type Load<T> = { state: 'loading' } | { state: 'ready'; value: T } | { state: 'failed' }

/** Reads `read(key)` once per key; a read that settles after the panel moved on is dropped. `read` is a module function. */
export function useRead<T>(key: string, read: (key: string, signal: AbortSignal) => Promise<T>): Load<T> {
  const [got, setGot] = useState<{ key: string; load: Load<T> }>({ key, load: { state: 'loading' } })
  useEffect(() => {
    const ctl = new AbortController()
    read(key, ctl.signal).then(
      value => { if (!ctl.signal.aborted) setGot({ key, load: { state: 'ready', value } }) },
      e => {
        if (ctl.signal.aborted) return
        console.warn('Inhouse: could not read a file for the side panel.', e)
        setGot({ key, load: { state: 'failed' } })
      },
    )
    return () => ctl.abort()
  }, [key, read])
  return got.key === key ? got.load : { state: 'loading' }
}
