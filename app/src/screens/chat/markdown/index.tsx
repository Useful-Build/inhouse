// The app's way in to the markdown renderer: `Markdown({ text, look, linkHosts, live })` (see renderer.tsx for the props).
// Streamdown and the parsers under it are about 170 KB gzip, and Today's first load is held to a budget
// (scripts/check-bundle.mjs), so the renderer is its own chunk: it loads when the browser is idle after the page, well before
// a first answer, and until it is there a text shows as plain lines. Nothing else imports renderer.tsx at run time
// (build-support/markdown-entry.test.ts pins that); tests import it directly.
import { Suspense, lazy, useState } from 'react'
import type { ReactElement } from 'react'
import { stripFrontmatter } from './policy'
import type { MarkdownProps } from './renderer'

export type { Look } from './policy'
export type { MarkdownProps }

let loading: Promise<typeof import('./renderer')> | undefined
/** The renderer once its chunk is in (U-10): rendered directly from then on, so a first answer never shows raw markdown. */
let ready: ((props: MarkdownProps) => ReactElement | null) | undefined
const load = () => (loading ??= import('./renderer').then(m => { ready = m.Markdown; return m }))
const Renderer = lazy(async () => ({ default: (await load()).Markdown }))
/** Loads the renderer's chunk now (the idle prefetch below does the same). */
export const preloadMarkdown = (): Promise<unknown> => load()
// Not after a failed load: that fails loud where the chunk is wanted (a Vite preload error reloads the page).
if (typeof window !== 'undefined') {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => void load(), { timeout: 4000 })
  else setTimeout(() => void load(), 2000)
}

export function Markdown(props: MarkdownProps) {
  // Decided once per mount: a mounted text never swaps from one renderer to the other.
  const [Loaded] = useState(() => ready)
  if (Loaded) return <Loaded {...props} />
  return (
    <Suspense fallback={<p data-markdown-loading="" className="whitespace-pre-wrap">{props.look === 'page' ? stripFrontmatter(props.text) : props.text}</p>}>
      <Renderer {...props} />
    </Suspense>
  )
}
