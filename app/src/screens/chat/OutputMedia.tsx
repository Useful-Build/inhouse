// The pictures and videos an answer saved, shown under it and large in the viewer. Its own chunk with the grid
// (media-chunk.ts): Today's first load carries only the file cards.
import { Suspense, lazy, useRef, useState } from 'react'
import { agent } from '../../agent'
import { scrollParent, useNear } from '@/lib/use-near'
import { cn } from '@/lib/utils'
import { IconButton } from '../../ui'
import { INLINE_VIDEO_TYPES, RASTER_TYPES, downloadSaved } from './FileChip'
import type { LargeMedia } from './ImageWindow'
import type { Place } from './made-images'
import { shapeWords } from './made-words'
import PictureGrid from './PictureGrid'

export { attachPicture } from './attach-picture'

type SavedFile = { fileId: string; name: string; contentType: string }
type Inline = SavedFile & { src: string; kind: LargeMedia['kind'] }

/** How a saved file shows under its answer, with the signed-in address of its bytes; null for a type that doesn't. */
function inlineOf(f: SavedFile): Inline | null {
  const kind = f.contentType === 'image/svg+xml' ? 'svg' : RASTER_TYPES.has(f.contentType) ? 'image' : INLINE_VIDEO_TYPES.has(f.contentType) ? 'video' : null
  const src = kind === null ? null : kind === 'svg' ? agent.filePreviewUrl(f.fileId) : agent.fileDownloadUrl(f.fileId)
  return kind === null || src === null ? null : { ...f, src, kind }
}

// The viewer loads with the first enlarge, so it, the lightbox library and the SVG size reader stay out of this chunk.
const ImageWindow = lazy(() => import('./ImageWindow'))

const FRAME = 'm-0 min-w-0 overflow-hidden rounded-xl border border-border bg-card'
/** A box of set shape from the first paint: the answer doesn't move when the picture or the video's first frame arrives. */
const SHAPE = 'block aspect-video w-full rounded-md object-contain'

function ImageFigure({ file, onEnlarge, onDownload, onFail }: { file: Inline; onEnlarge: () => void; onDownload?: () => Promise<void>; onFail: () => void }) {
  const [busy, setBusy] = useState(false)
  const download = async (save: () => Promise<void>) => { setBusy(true); try { await save() } finally { setBusy(false) } }
  return (
    <figure data-output-figure className={FRAME}>
      <button type="button" aria-label={`Enlarge ${file.name}`} onClick={onEnlarge} className="block w-full cursor-zoom-in bg-muted p-3 focus-visible:-outline-offset-2">
        <img data-output-image src={file.src} alt={file.name} loading="lazy" onError={onFail} className={SHAPE} />
      </button>
      <figcaption className={cn('flex items-center gap-2 border-t border-divider pl-4 text-xs text-foreground-3', onDownload ? 'py-1 pr-1.5' : 'py-2 pr-4')}>
        <span className="min-w-0 flex-1 truncate">{file.name}</span>
        {onDownload && <IconButton icon="download" label={`Download ${file.name}`} tip="Download" size={16} box="icon-sm" disabled={busy} aria-busy={busy || undefined} onClick={() => { void download(onDownload) }} />}
      </figcaption>
    </figure>
  )
}

/**
 * A saved video, playing in place with the browser's own controls. It reads only its opening bytes, and only once the
 * card is near the screen (the file routes answer byte ranges); the `#t` in its address makes that a real first frame,
 * where some browsers would show an empty box. Enlarge opens it in the viewer at the second it has reached.
 */
function VideoFigure({ file, onEnlarge, onFail }: { file: Inline; onEnlarge: (from: { width: number; height: number; at: number }) => void; onFail: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const video = useRef<HTMLVideoElement>(null)
  const near = useNear(box, scrollParent)
  const enlarge = () => {
    const v = video.current
    v?.pause()
    onEnlarge({ width: v?.videoWidth ?? 0, height: v?.videoHeight ?? 0, at: v?.currentTime ?? 0 })
  }
  return (
    <figure data-output-figure className={FRAME}>
      <div ref={box} className="bg-muted p-3">
        {near
          ? <video data-output-video ref={video} src={`${file.src}#t=0.001`} aria-label={file.name} controls playsInline preload="metadata" onError={onFail} className={SHAPE} />
          : <div className={SHAPE} />}
      </div>
      <figcaption className="flex items-center gap-2 border-t border-divider py-1 pr-1.5 pl-4 text-xs text-foreground-3">
        <span className="min-w-0 flex-1 truncate">{file.name}</span>
        <IconButton icon="open_in_full" label={`Enlarge ${file.name}`} tip="Enlarge" size={16} box="icon-sm" onClick={enlarge} />
      </figcaption>
    </figure>
  )
}

/**
 * The pictures and videos among the files an answer saved, under the answer, from the same signed-in file routes the
 * Library shows them from: same origin, so no CSP change and no outside host. One picture or video takes the column's
 * width in a framed card (as a diagram does); several pictures, and any an image model makes (`places`), share a grid
 * (PictureGrid.tsx). A click on a picture, or a video's Enlarge, opens the viewer on it, and the viewer pages through the
 * rest. One that can't be read or played is left out (`onUnshown`: its file card offers it instead).
 */
export function OutputMedia({ files, places = [], downloads = false, onUnshown, onEdit, onRetry }: {
  files: readonly SavedFile[]
  places?: readonly Place[]
  /** Each picture has its own Download: no card below offers it. */
  downloads?: boolean
  onUnshown?: (fileId: string) => void
  onEdit?: (file: { fileId: string; name: string }) => void
  onRetry?: (words: string) => void
}) {
  const [failed, setFailed] = useState<readonly string[]>([])
  const [large, setLarge] = useState<{ fileId: string; from?: { width: number; height: number; at: number } } | null>(null)
  const fail = (fileId: string) => { setFailed(ids => [...ids, fileId]); onUnshown?.(fileId) }
  const inline = (f: SavedFile) => { const m = inlineOf(f); return m && !failed.includes(f.fileId) ? [m] : [] }
  const made = places.flatMap((place): { place: Place; src?: string }[] => (place.state === 'ready' ? inline(place.file).map(m => ({ place, src: m.src })) : [{ place }]))
  const madeIds = new Set(places.flatMap(p => (p.state === 'ready' ? [p.file.fileId] : [])))
  const rest = files.filter(f => !madeIds.has(f.fileId)).flatMap(inline)
  const pictures = rest.filter(m => m.kind !== 'video')
  const videos = rest.filter(m => m.kind === 'video')
  const grid = made.length > 0 || pictures.length > 1
  const items: (LargeMedia & { fileId: string })[] = [
    ...places.flatMap(p => (p.state === 'ready' ? inline(p.file).map(m => ({
      ...viewed(m), kind: 'image' as const, note: `${shapeWords(p.width, p.height)} · ${p.file.image.model}`, ...(onEdit ? { edit: () => onEdit(p.file) } : {}),
    })) : [])),
    ...[...pictures, ...videos].map(m => (m.kind === 'video' ? { ...viewed(m), kind: m.kind, contentType: m.contentType, ...(large?.fileId === m.fileId ? large.from : {}) } : { ...viewed(m), kind: m.kind })),
  ]
  const index = large === null ? -1 : items.findIndex(m => m.fileId === large.fileId)
  return (
    <>
      {grid
        ? (
          <PictureGrid places={made} saved={pictures} onOpen={fileId => setLarge({ fileId })} onFail={fail} onDownload={downloads ? f => downloadSaved(f.fileId, f.name) : undefined}
            onEdit={onEdit} onRetry={onRetry} />
        )
        : pictures.map(m => <ImageFigure key={m.fileId} file={m} onEnlarge={() => setLarge({ fileId: m.fileId })} onDownload={downloads ? () => downloadSaved(m.fileId, m.name) : undefined} onFail={() => fail(m.fileId)} />)}
      {videos.map(m => <VideoFigure key={m.fileId} file={m} onEnlarge={from => setLarge({ fileId: m.fileId, from })} onFail={() => fail(m.fileId)} />)}
      {index >= 0 && (
        <Suspense fallback={null}>
          <ImageWindow items={items} index={index} onClose={() => setLarge(null)} />
        </Suspense>
      )}
    </>
  )
}
const viewed = (m: Inline) => ({ fileId: m.fileId, name: m.name, src: m.src, download: () => downloadSaved(m.fileId, m.name) })

/** One saved picture or video on its own (a routine run's file row): `OutputMedia` for the one file. */
export function OutputImage({ fileId, name, contentType }: SavedFile) {
  return <OutputMedia files={[{ fileId, name, contentType }]} />
}
