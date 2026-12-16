// The chat's picture, large (a click on an image the agent saved, FileChip.tsx's OutputImage). Its own chunk, loaded
// with the first enlarge.
import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { svgSize } from '@/lib/svg-size'
import { IconButton, Segmented, Window } from '../../ui'
import { downloadSaved } from './FileChip'

/**
 * The picture, large: fitted to the window, or at its actual size with the window scrolling it (the page's own scroll
 * on both axes). An SVG's actual size is the one its own tag gives (lib/svg-size.ts), read from the same file: in an
 * <img> a browser gives an SVG with only a viewBox a small stand-in size. Escape, Close or a click outside closes it;
 * Download saves it.
 */
export default function ImageWindow({ fileId, name, src, svg, onClose }: { fileId: string; name: string; src: string; svg: boolean; onClose: () => void }) {
  const [zoom, setZoom] = useState<'fit' | 'actual'>('fit')
  const [busy, setBusy] = useState(false)
  const [own, setOwn] = useState<{ width: number; height: number } | null>(null)
  useEffect(() => {
    if (!svg) return
    const ctl = new AbortController()
    fetch(src, { credentials: 'same-origin', signal: ctl.signal })
      .then(r => { if (!r.ok) throw new Error(`The picture answered ${r.status}.`); return r.text() })
      .then(t => setOwn(svgSize(t)), e => { if (!ctl.signal.aborted) console.warn("Inhouse: couldn't read an SVG's size; Actual size uses the browser's.", e) })
    return () => ctl.abort()
  }, [src, svg])
  // The app's windows leave Escape to the screens (ui/index.tsx `Window`); this one is the picture's own, so it listens itself.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  const download = async () => {
    setBusy(true)
    try { await downloadSaved(fileId, name) } finally { setBusy(false) }
  }
  return (
    <Window onClose={onClose} label={`Image: ${name}`} size="xl" layer="confirm">
      <div className="flex flex-wrap items-center gap-2.5 border-b border-divider py-3 pr-3.5 pl-5.5">
        <span className="min-w-0 flex-1 text-md font-semibold wrap-anywhere">{name}</span>
        <Segmented label="Zoom" value={zoom} onChange={setZoom} options={[['fit', 'Fit'], ['actual', 'Actual size']]} />
        <IconButton icon="download" label={`Download ${name}`} tip="Download" disabled={busy} aria-busy={busy || undefined} onClick={() => { void download() }} />
        <IconButton icon="close" label="Close" tip={false} onClick={onClose} />
      </div>
      {/* Auto margins centre the picture while it fits and let it scroll from its edge once it doesn't. */}
      <div role="region" aria-label={`${name}, ${zoom === 'fit' ? 'fitted' : 'actual size'}`} tabIndex={0} data-image-zoom={zoom}
        className="flex h-image-window min-h-0 overflow-auto bg-muted p-5.5 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring">
        <img src={src} alt={name} {...(zoom === 'actual' && own ? own : {})}
          className={cn('m-auto block rounded-lg', zoom === 'fit' ? 'max-h-full max-w-full object-contain' : 'max-w-none flex-none')} />
      </div>
    </Window>
  )
}
