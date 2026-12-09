// The app's way in to the markdown renderer: `Markdown({ text, look, linkHosts, live, linksChecked })` (see renderer.tsx for the props).
// Streamdown and the parsers under it are about 170 KB gzip, and Today's first load is held to a budget
// (scripts/check-bundle.mjs), so the renderer is its own chunk: it loads when the browser is idle after the page, well before
// a first answer, and until it is there a text shows as plain lines. Nothing else imports renderer.tsx at run time
// (build-support/markdown-entry.test.ts pins that); tests import it directly.
import { Suspense, lazy, useState } from 'react'
import type { ReactElement } from 'react'
import { pageType, stripFrontmatter } from './policy'
import type { MarkdownProps } from './renderer'

export type { Look } from './policy'
export type { MarkdownProps }

let loading: Promise<typeof import('./renderer')> | undefined
/** The renderer once its chunk is in (U-10): rendered directly from then on, so a first answer never shows raw markdown. */
let ready: ((props: MarkdownProps) => ReactElement | null) | undefined
// A failed load is forgotten, so the next text tries again (an offline blip during the idle prefetch doesn't stick).
const load = () => (loading ??= import('./renderer').then(m => { ready = m.Markdown; return m }, (err: unknown) => { loading = undefined; throw err }))
const Renderer = lazy(async () => ({ default: (await load()).Markdown }))
/** Loads the renderer's chunk now (the idle prefetch below does the same). */
export const preloadMarkdown = (): Promise<unknown> => load()
// A failed prefetch is let go here: the load where the chunk is wanted tries again and fails loud (a Vite preload error
// reloads the page).
const prefetch = () => { load().catch(() => {}) }
if (typeof window !== 'undefined') {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(prefetch, { timeout: 4000 })
  else setTimeout(prefetch, 2000)
}

export function Markdown(props: MarkdownProps) {
  // Decided once per mount: a mounted text never swaps from one renderer to the other.
  const [Loaded] = useState(() => ready)
  if (Loaded) return <Loaded {...props} />
  return (
    <Suspense fallback={<p data-markdown-loading="" className="whitespace-pre-wrap">{props.look !== undefined && pageType(props.look) ? stripFrontmatter(props.text) : props.text}</p>}>
      <Renderer {...props} />
    </Suspense>
  )
}
