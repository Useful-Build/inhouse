// The media viewer: pictures and videos, large, over the sheet or window it was enlarged from and under a question
// or a toast (its own viewer layer, so a confirm opened from it still stacks over it). A saved image or video in a
// chat or a
// routine run opens it (OutputMedia.tsx), and so does the Library's file window. It is the lightbox library (zoom, pinch,
// swipe, paging) inside one of the app's own windows, which keeps the app's focus, layer and toast rules. Its own
// chunk with the library and its styles, loaded with the first enlarge. The file keeps this name because the product
// build's viewer check finds the chunk by it (scripts/check-product-build.mjs).
import { useEffect, useMemo, useState } from 'react'
import Lightbox from 'yet-another-react-lightbox'
import type { Slide } from 'yet-another-react-lightbox'
import Video from 'yet-another-react-lightbox/plugins/video'
import Zoom from 'yet-another-react-lightbox/plugins/zoom'
import 'yet-another-react-lightbox/styles.css'
import { svgSize } from '@/lib/svg-size'
import { useOwnEscape } from '@/lib/use-own-escape'
import { Button, Icon, IconButton, Window } from '../../ui'

/** One picture or video the viewer shows. `src` is a same-origin address; `download` saves the file (or says why not). */
export type LargeMedia = {
  name: string; src: string; download: () => void | Promise<void>
  /** Under the picture: what it is ("4:5 · Muse Image 2.0"). */
  note?: string
  /** Puts it in the composer to be changed; the viewer closes first. */
  edit?: () => void
} & (
  | { kind: 'image' | 'svg' }
  /** A video's type for the player, its own size in pixels once known, and the second to open at. */
  | { kind: 'video'; contentType: string; width?: number; height?: number; at?: number }
)

/** The app's own glyphs in the lightbox's buttons. */
const ICONS = {
  iconZoomIn: () => <Icon name="composer_plus" />, iconZoomOut: () => <Icon name="minus" />, iconClose: () => <Icon name="close_x" />,
  iconPrev: () => <Icon name="chevron_left" />, iconNext: () => <Icon name="chevron_right" />,
}
/** One item has nothing to page to. */
const ICONS_ALONE = { ...ICONS, buttonPrev: () => null, buttonNext: () => null }

/** The foot's height (h-16), which the picture's room ends above. */
const FOOT_HEIGHT = 64

type Size = { width: number; height: number }

/**
 * An SVG has a shape, not a pixel size: it is drawn sharp at any scale. The viewer gets its shape (lib/svg-size.ts: in
 * an <img> a browser gives an SVG with only a viewBox a small stand-in size) at this many pixels on its longer side,
 * so the picture fills the window and still has room to zoom.
 */
const SVG_SIDE = 4096

async function readSvgSize(src: string, signal: AbortSignal): Promise<Size | null> {
  const res = await fetch(src, { credentials: 'same-origin', signal })
  if (!res.ok) throw new Error(`The picture answered ${res.status}.`)
  const own = svgSize(await res.text())
  if (!own) return null
  const scale = SVG_SIDE / Math.max(own.width, own.height)
  return { width: Math.round(own.width * scale), height: Math.round(own.height * scale) }
}

/**
 * The lightbox's slide for `m`. A sized SVG goes in as its own one-entry source set: that is the form the lightbox
 * sizes from the numbers given, not from what the browser reports for the loaded file.
 */
function slideOf(m: LargeMedia, size: Size | null | undefined): Slide {
  if (m.kind === 'video') {
    // The fragment opens the video on a frame (never a blank box), at the second its card had reached.
    const sources = [{ src: `${m.src}#t=${Math.max(m.at ?? 0, 0.001)}`, type: m.contentType }]
    return m.width && m.height ? { type: 'video', sources, width: m.width, height: m.height } : { type: 'video', sources }
  }
  return size ? { src: m.src, alt: m.name, ...size, srcSet: [{ src: m.src, ...size }] } : { src: m.src, alt: m.name }
}

function Download({ item }: { item: LargeMedia }) {
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try { await item.download() } finally { setBusy(false) }
  }
  return <IconButton icon="download_tray" label={`Download ${item.name}`} tip="Download" box="icon-lg" disabled={busy} aria-busy={busy || undefined} onClick={() => { void run() }} />
}

/** Under a picture: its name, for one the agent made its shape and model, and the way to change it where the person can write. */
function Foot({ item, onClose }: { item: LargeMedia; onClose: () => void }) {
  const { edit } = item
  return (
    <div data-viewer-foot className="absolute inset-x-0 bottom-0 z-raised flex h-16 items-center justify-between gap-3 bg-background px-5">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{item.name}</p>
        {item.note !== undefined && <p className="truncate text-xs text-muted-foreground">{item.note}</p>}
      </div>
      {edit && <Button size="sm" onClick={() => { onClose(); edit() }}>Use as reference</Button>}
    </div>
  )
}

/**
 * `items` large, opened on `index`: Left and Right (or a swipe) page through them, + and - or a pinch zoom a picture,
 * a video plays with the browser's own controls. Escape, Close, a click on the backdrop or a pull down closes it, and
 * focus goes back to what opened it. It holds the item on screen, not its place in the list: one arriving earlier moves
 * nothing, and if that item leaves the list the viewer closes, so Download and Edit never act on one the person didn't open.
 * `onShown` hears which item came on screen.
 */
export default function ImageWindow({ items, index, onShown, onClose }: { items: readonly LargeMedia[]; index: number; onShown?: (index: number) => void; onClose: () => void }) {
  const [shown, setShown] = useState(() => items[index]?.src)
  const at = items.findIndex(m => m.src === shown)
  const gone = at < 0
  useEffect(() => { if (gone) onClose() }, [gone, onClose])
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const [sizes, setSizes] = useState<Readonly<Record<string, Size | null>>>({})
  const svgs = items.filter(m => m.kind === 'svg').map(m => m.src).join('\n')
  useEffect(() => {
    if (svgs === '') return
    const ctl = new AbortController()
    for (const src of svgs.split('\n')) {
      readSvgSize(src, ctl.signal).then(
        size => setSizes(s => ({ ...s, [src]: size })),
        (e: unknown) => {
          if (ctl.signal.aborted) return
          console.warn("Inhouse: couldn't read an SVG's size; the viewer shows it at the browser's.", e)
          setSizes(s => ({ ...s, [src]: null }))
        },
      )
    }
    return () => ctl.abort()
  }, [svgs])
  useOwnEscape(onClose)
  const current = items[at] ?? items[0]
  // A picture is laid out once, at its real shape: the lightbox waits for every SVG's size.
  const foot = current.note !== undefined || current.edit !== undefined
  const ready = items.every(m => m.kind !== 'svg' || m.src in sizes)
  // The lightbox goes back to the `index` it is given whenever its slides or that index change, so it gets the slide
  // it shows now and one list for as long as the files and their sizes stay the same: paging then stays where it went.
  const slides = useMemo(() => items.map(m => slideOf(m, sizes[m.src])), [items, sizes])
  if (gone) return null
  return (
    <Window onClose={onClose} label={`${current.kind === 'video' ? 'Video' : 'Image'}: ${current.name}`} size="fill" layer="viewer">
      {/* The lightbox mounts into this box, and as its child: Arrow keys page and pan in it, and stop here, so the screen
          under the window (the Library steps its files on them) never hears them. */}
      <div ref={setRoot} data-media-viewer onKeyDown={e => { if (e.key.startsWith('Arrow')) e.stopPropagation() }}>
        {root && ready && (
          <Lightbox open close={onClose} index={at} slides={slides} plugins={[Video, Zoom]} className="media-viewer"
            // Inside the window: it is the dialog, with the app's focus trap and scroll lock, so the lightbox is neither.
            portal={{ root, container: { role: undefined, 'aria-modal': undefined, 'aria-label': undefined } }} noScroll={{ disabled: true }}
            controller={{ closeOnBackdropClick: true, closeOnPullDown: true, closeOnEscape: false }}
            carousel={{ finite: true, preload: 1 }} zoom={{ maxZoomPixelRatio: 2 }} video={{ preload: 'metadata' }}
            on={{ view: ({ index: i }) => { setShown(items[i]?.src); if (items[i]) onShown?.(i) } }}
            styles={foot ? { container: { bottom: FOOT_HEIGHT } } : {}}
            toolbar={{ buttons: [items.length > 1 ? <span key="at" className="px-3 text-sm tabular-nums">{at + 1} of {items.length}</span> : null, 'zoom', <Download key="download" item={current} />, 'close'] }}
            render={items.length > 1 ? ICONS : ICONS_ALONE} />
        )}
      </div>
      {/* Beside the lightbox's box, never in it: it makes everything else in there inert. */}
      {foot && <Foot item={current} onClose={onClose} />}
    </Window>
  )
}
