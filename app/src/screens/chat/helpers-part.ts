// The helpers' parts of the chat's lines (HelpersLine.tsx), outside Today's first load: one chunk for all of them, fetched
// once, the first time a turn has a helper.
import { lazy, useEffect, useState } from 'react'
import { chunk } from '@/lib/lazy-route'

const helpersChunk = chunk(() => import('./HelpersLine'))
export const HelpersLine = lazy(async () => ({ default: (await helpersChunk.load()).HelpersLine }))

/** Whether the helpers' code is in. */
export const helpersReady = (): boolean => helpersChunk.get() !== undefined

/**
 * The helpers' code, loaded before a chat's page with a helper turn shows (store-history.ts), so the turn's steps row draws
 * its crew and words in its first frame. A failed load doesn't keep the page back: the row loads it again where it shows.
 */
export const preloadHelpers = (): Promise<void> => helpersChunk.load().then(() => undefined, (e: unknown) => { console.warn('Inhouse: could not load the helpers ahead of their chat.', e) })

/**
 * The chunk as it is now (undefined until it's in), loading it when `want` and drawing again once it's in. Words that
 * read it this way never wait on a Suspense boundary: by a helper turn's end the status line has loaded it, so they're
 * right in the first frame. A failed load is left to the page's error report; the words stay as they were.
 */
export function useHelpersChunk(want: boolean) {
  const [, drawn] = useState(0)
  const m = helpersChunk.get()
  useEffect(() => {
    if (want && m === undefined) void helpersChunk.load().then(() => drawn(n => n + 1))
  }, [want, m])
  return m
}
