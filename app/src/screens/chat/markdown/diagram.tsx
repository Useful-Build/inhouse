// A ```mermaid fence in an answer, drawn as a diagram. Mermaid itself loads the first time one is drawn (diagram-engine.ts).
// States: while the fence is still open (the answer is streaming) or Mermaid is drawing, a quiet line in a box the size
// of the figure when this browser has drawn it before (its size is kept by source and theme, figure-cache.ts), else the
// size its source gives a flowchart, a pie or a sequence diagram (figure-estimate.ts), else DRAWING_BOX_PX tall, so the rows under it don't move
// when it lands; once drawn, a
// bordered card with the figure (a wide one shrinks to the card, down to MIN_FIGURE_SCALE of its size, then scrolls
// sideways), Copy and Show source; if the diagram can't be drawn, a note above its source as a plain code block, and the
// error is logged.
import { useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { IconButton, Window, WindowHeader } from '../../../ui'
import { saveBlob } from '@/lib/save-file'
import { diagramFileName, pngBlob, svgBlob } from './diagram-export'
import { CodeSnippet } from '../../../ui/code-snippet'
import { copyText } from '../copy'
import { drawDiagram } from './diagram-engine'
import { DiagramError } from './diagram-error'
import type { DiagramWhy } from './diagram-error'
import { figureCache, figureSizeOf, figureSizes } from './figure-cache'
import type { FigureSize } from './figure-cache'
import { estimateFigureSize } from './figure-estimate'
import { readTheme } from './diagram-theme'
import { OpenFenceContext, UncheckedContext } from './open-fence'
import { DiagramScopeContext } from './diagram-scope'

/** `why` (U-20): what kept it from being drawn, as the engine's DiagramError says it (diagram-error.ts), never read from an error's words. */
/** `size` (drawing): the figure's size when this browser drew it before, or as its source gives it, so its box is held while it draws. */
export type DiagramView = { kind: 'drawing'; size?: FigureSize } | { kind: 'ready'; svg: string } | { kind: 'failed'; why?: DiagramWhy }
// The reasons with plain words of their own. The others (`draw`, `long`, `sandbox`) get the plain line: no diagram is
// refused for what it could load any more (S-02b draws it in a frame with no network), so that line is gone.
const FAILURE_WORDS: Partial<Record<DiagramWhy, string>> = {
  syntax: "Couldn't draw this diagram: its syntax has a mistake.",
  html: "Couldn't draw this diagram: it uses HTML labels, which aren't drawn.",
}

// The page's theme is the `dark` class on <html> (lib/theme.ts). Watched here rather than imported: that module needs a window at load.
const subscribeTheme = (onChange: () => void) => {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  return () => observer.disconnect()
}
const isDark = () => document.documentElement.classList.contains('dark')
function useDark() { return useSyncExternalStore(subscribeTheme, isDark, () => false) }

// Figures already drawn, by diagram number, theme and source, so a part drawn again (a chat opened again, the answer
// re-rendered) shows its figure at once instead of drawing it again. Kept small by size: oldest out first (figure-cache.ts).
const drawn = figureCache()
const drawnKey = (n: number, dark: boolean, source: string) => `${n}|${dark ? 'dark' : 'light'}|${source}`

/** The browser's local storage, or null where it refuses it (storage turned off): sizes are then kept for this page only. */
function keptStorage(): Storage | null {
  try { return localStorage } catch (e) { console.warn('Inhouse: no local storage; diagram sizes are kept for this page only.', e); return null }
}
// Each figure's size by the same key, kept across tabs and reloads (sign-out clears them, store-session.ts): a figure
// drawing again, in this tab or a new one, reserves its box while it draws.
const sizes = figureSizes(typeof window === 'undefined' ? null : keptStorage())
const remember = (key: string, svg: string) => { const size = figureSizeOf(svg); if (size) sizes.set(key, size) }

// A fresh id for every draw: `mermaid.render(id)` first removes any element with that id, which would take a figure on
// screen (its root carries the id) away while its redraw runs.
let draws = 0
const nextId = () => `ih-diagram-${++draws}`

export function Diagram({ source, n, last }: { source: string; n: number; last: boolean }) {
  // Not drawn yet: its fence is still open, or its words are live and unchecked (it draws when the stored text takes over).
  const unchecked = useContext(UncheckedContext)
  const open = (useContext(OpenFenceContext) && last) || unchecked
  const scope = useContext(DiagramScopeContext)
  const dark = useDark()
  const key = drawnKey(n, dark, source)
  const cached = drawn.get(key)
  const [view, setView] = useState<DiagramView>(() => (cached ? { kind: 'ready', svg: cached } : { kind: 'drawing' }))
  const estimate = useMemo(() => estimateFigureSize(source), [source])
  useEffect(() => {
    if (open) return
    const hit = drawn.get(key)
    // Drawn before for this source and theme: keep it in this card's own state, so a later eviction can't take it away.
    if (hit) { setView({ kind: 'ready', svg: hit }); return }
    let stale = false
    const draw = async () => {
      const style = getComputedStyle(document.documentElement)
      return drawDiagram(source, nextId(), `Diagram ${n}`, readTheme(name => style.getPropertyValue(name), dark), scope)
    }
    // The last good figure stays up while a redraw (a theme change) runs: it keeps its own id, and the redraw takes a new one.
    draw().then(
      svg => { drawn.set(key, svg); remember(key, svg); if (!stale) setView({ kind: 'ready', svg }) },
      err => { if (stale) return; console.error(`Inhouse: could not draw diagram ${n}.`, err); setView({ kind: 'failed', why: err instanceof DiagramError ? err.why : 'syntax' }) },
    )
    return () => { stale = true }
  }, [source, n, open, dark, key, scope])
  // A figure drawn before for this source and theme shows at once, from the first render; one drawn before this reload
  // holds its box while it draws, and one never drawn here the box its source gives.
  const shown: DiagramView = open ? { kind: 'drawing' } : cached ? { kind: 'ready', svg: cached } : view.kind === 'drawing' ? { kind: 'drawing', size: sizes.get(key) ?? estimate } : view
  return <DiagramCard n={n} source={source} view={shown} />
}

const SOURCE_COPIED = 'Diagram source copied'

/** A wide figure shrinks to fit the card only down to this share of its natural width; any smaller and its text turns unreadable, so the card scrolls instead. */
export const MIN_FIGURE_SCALE = 0.7

/**
 * The box a figure is given while it draws when neither this browser nor its source says its size (px), border to
 * border: about a usual drawn card's height, so its arrival moves little. On the house, cards grew 47 to 110 px from the
 * 47 px line, so 94 to 157 px drawn.
 */
export const DRAWING_BOX_PX = 150

/** The figure box's widths, from the figure's natural width W: as wide as W but never wider than the card, and never under MIN_FIGURE_SCALE of W (the card's region scrolls past that). */
export function figureBoxStyle(svg: string): { width: string; minWidth: string } | undefined {
  // Its own width only (tidySvg sets it from the viewBox): one without stays at the browser's own size, never stretched.
  const width = Number(/<svg\b[^>]*\swidth="([\d.]+)"/.exec(svg)?.[1] ?? 0)
  return width > 0 ? boxOfWidth(width) : undefined
}

const boxOfWidth = (width: number) => ({ width: `min(100%, ${width}px)`, minWidth: `${Math.round(width * MIN_FIGURE_SCALE * 100) / 100}px` })

/**
 * The figure's box while it draws: the card as it will be (its header's height, and the figure's box at its aspect ratio,
 * sized as the drawn figure will be) for a figure of known or estimated size, else DRAWING_BOX_PX tall.
 */
function DrawingCard({ size }: { size?: FigureSize }) {
  const label = <span className="text-sm text-foreground-3">Drawing diagram…</span>
  if (!size) {
    return <div data-md-diagram data-state="drawing" aria-busy="true" className="min-w-0 rounded-xl border border-border bg-card px-4 py-3" style={{ height: DRAWING_BOX_PX }}>{label}</div>
  }
  return (
    <div data-md-diagram data-state="drawing" aria-busy="true" className="min-w-0 rounded-xl border border-border bg-card">
      {/* The drawn card's header: its padding, and a spacer as tall as its buttons. */}
      <div className="flex items-center justify-between gap-2 py-1.5 pr-1.5 pl-4">{label}<span aria-hidden="true" className="size-7" /></div>
      <div className="min-w-0 overflow-x-auto px-4 pb-4">
        {/* An empty figure of its size, laid out as the drawn one is: its width is what widens an answer's column to the
            card's, so a box of only CSS widths would leave the column at its narrowest and the box short. */}
        <div data-diagram-reserved className="mx-auto [&>svg]:block [&>svg]:h-auto [&>svg]:w-full" style={{ ...boxOfWidth(size.w), aspectRatio: `${size.w} / ${size.h}` }}>
          <svg aria-hidden="true" width={size.w} height={size.h} viewBox={`0 0 ${size.w} ${size.h}`} />
        </div>
      </div>
    </div>
  )
}

/** The look of each state. Takes the state, so a test can render every one. */
export function DiagramCard({ n, source, view }: { n: number; source: string; view: DiagramView }) {
  const [showSource, setShowSource] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [pngFailed, setPngFailed] = useState(false)
  const box = view.kind === 'ready' ? figureBoxStyle(view.svg) : undefined
  const snippet = <CodeSnippet text={source} label={`Diagram ${n} source`} copyLabel={`Copy diagram ${n} source code`} onCopy={t => copyText(t, SOURCE_COPIED)} />
  if (view.kind === 'failed') {
    return (
      <div data-md-diagram data-state="failed" className="flex min-w-0 flex-col gap-2">
        <p className="text-sm text-foreground-3">{(view.why && FAILURE_WORDS[view.why]) ?? "Couldn't draw this diagram."}</p>
        {snippet}
      </div>
    )
  }
  if (view.kind === 'drawing') return <DrawingCard size={view.size} />
  return (
    <div data-md-diagram data-state="ready" className="min-w-0 rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-2 py-1.5 pr-1.5 pl-4">
        <span className="text-xs text-foreground-3">Diagram {n}</span>
        <span className="flex gap-0.5">
          <IconButton icon="code" label={showSource ? `Hide diagram ${n} source` : `Show diagram ${n} source`} tip={showSource ? 'Hide source' : 'Show source'} size={16} box="icon-sm" aria-pressed={showSource} onClick={() => setShowSource(v => !v)} />
          <IconButton icon="content_copy" label={`Copy diagram ${n} source`} tip="Copy source" size={16} box="icon-sm" onClick={() => copyText(source, SOURCE_COPIED)} />
          <IconButton icon="download" label={`Download diagram ${n} as SVG`} tip="Download SVG" size={16} box="icon-sm" onClick={() => saveBlob(diagramFileName(n, 'svg'), svgBlob(view.svg))} />
          <IconButton icon="image" label={`Download diagram ${n} as PNG`} tip="Download PNG" size={16} box="icon-sm" onClick={() => { void savePng(n, view.svg).then(ok => setPngFailed(!ok)) }} />
          <IconButton icon="open_in_full" label={`Expand diagram ${n}`} tip="Expand" size={16} box="icon-sm" onClick={() => setExpanded(true)} />
        </span>
      </div>
      {/* Focusable so a keyboard can scroll a diagram sideways when it is too wide to shrink to fit. The figure inside is the image (role="img", its label). */}
      <div role="region" aria-label={`Diagram ${n}`} tabIndex={0} className="min-w-0 overflow-x-auto px-4 pb-4">
        {/* figure-box: the figure paints only inside it (index.css), whatever it holds. */}
        <div data-diagram-figure className={`figure-box mx-auto ${box ? '[&>svg]:block [&>svg]:h-auto [&>svg]:w-full' : 'w-fit'}`} style={box} dangerouslySetInnerHTML={{ __html: view.svg }} />
      </div>
      {pngFailed && <p role="alert" className="m-0 border-t border-border px-4 py-2 text-sm text-foreground-3">Couldn't save diagram {n} as a PNG. Download SVG still works.</p>}
      {showSource && <div className="border-t border-border p-2">{snippet}</div>}
      {expanded && <DiagramWindow n={n} svg={view.svg} onClose={() => setExpanded(false)} />}
    </div>
  )
}

/** The PNG's ground: the card's own colour, read from the page (light or dark). */
const cardColour = () => getComputedStyle(document.documentElement).getPropertyValue('--card').trim() || 'white'
/** Saves the PNG; false when it couldn't be drawn (the card says so, and Download SVG still works). */
async function savePng(n: number, svg: string): Promise<boolean> {
  try { saveBlob(diagramFileName(n, 'png'), await pngBlob(svg, cardColour())); return true } catch (e) {
    console.error(`Inhouse: could not save diagram ${n} as a PNG.`, e)
    return false
  }
}

/** The figure at full size in a window (U-19): it scrolls both ways when bigger than the screen. Escape or Close shuts it. */
function DiagramWindow({ n, svg, onClose }: { n: number; svg: string; onClose: () => void }) {
  // The app's windows leave Escape to the screens (ui/index.tsx `Window`); this one is the card's own, so it listens itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  return (
    // The viewer layer, as the media viewer: a routine run's report draws diagrams inside its sheet, which sits over windows.
    <Window onClose={onClose} label={`Diagram ${n}`} size="xl" layer="viewer" className="flex flex-col">
      <WindowHeader title={`Diagram ${n}`} onClose={onClose} />
      <div role="region" aria-label={`Diagram ${n}, full size`} tabIndex={0} data-diagram-expanded className="min-h-0 flex-1 overflow-auto px-6 pb-6">
        {/* figure-box, as in the card: the figure paints only inside it, so it can't cover Close. */}
        <div className="figure-box mx-auto w-fit" dangerouslySetInnerHTML={{ __html: svg }} />
      </div>
    </Window>
  )
}
