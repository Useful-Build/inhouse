// The pictures and videos an answer saved, shown under it and large in the viewer. Its own chunk with the grid
// (media-chunk.ts): Today's first load carries only the file cards.
import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { agent } from '../../agent'
import { scrollParent, useNear } from '@/lib/use-near'
import { IconButton } from '../../ui'
import { INLINE_VIDEO_TYPES, RASTER_TYPES, downloadSaved } from './FileChip'
import type { LargeMedia } from './ImageWindow'
import { arranged, choiceOf } from './made-images'
import type { Place, SavedFile, Shown } from './made-images'
import { shapeWords } from './made-words'
import PictureGrid, { DraftsRow, FOLD_OVER } from './PictureGrid'
import { useSettle } from './settle'
import type { Picture } from './settle'

export { attachPicture } from './attach-picture'

type Inline = SavedFile & { src: string; kind: LargeMedia['kind'] }

/** How a saved file shows under its answer, with the signed-in address of its bytes; null for a type that doesn't. */
function inlineOf(f: SavedFile): Inline | null {
  const kind = f.contentType === 'image/svg+xml' ? 'svg' : RASTER_TYPES.has(f.contentType) ? 'image' : INLINE_VIDEO_TYPES.has(f.contentType) ? 'video' : null
  const src = kind === null ? null : kind === 'svg' ? agent.filePreviewUrl(f.fileId) : agent.taskFileUrl(f.fileId)
  return kind === null || src === null ? null : { ...f, src, kind }
}

// The viewer loads with the first enlarge, so it, the lightbox library and the SVG size reader stay out of this chunk.
const ImageWindow = lazy(() => import('./ImageWindow'))

const FRAME = 'm-0 min-w-0 overflow-hidden rounded-xl border border-border bg-card'
/** A box of set shape from the first paint: the answer doesn't move when the picture or the video's first frame arrives. */
const SHAPE = 'block aspect-video w-full rounded-md object-contain'

function ImageFigure({ file, onEnlarge, onFail }: { file: Inline; onEnlarge: () => void; onFail: () => void }) {
  return (
    <figure data-output-figure className={FRAME}>
      <button type="button" aria-label={`Enlarge ${file.name}`} onClick={onEnlarge} className="block w-full cursor-zoom-in bg-muted p-3 focus-visible:-outline-offset-2">
        <img data-output-image src={file.src} alt={file.name} loading="lazy" onError={onFail} className={SHAPE} />
      </button>
      <figcaption className="truncate border-t border-divider px-4 py-2 text-xs text-foreground-3">{file.name}</figcaption>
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

type Large = LargeMedia & { fileId: string }

/**
 * The pictures and videos among the files an answer saved, under the answer, from the same signed-in file routes the
 * Library shows them from: same origin, so no CSP change and no outside host. An answer's pictures are cards in a grid
 * (PictureGrid.tsx), one alone a little larger, the results the agent chose first and its drafts behind a row under them;
 * a video, and a file row's one picture (it has its own Download), take the column's width in a framed card. A click on a
 * picture, or a video's Enlarge, opens the viewer on it. The viewer pages through the results, or through the drafts from
 * one of them, so its count is of what the person is looking through. One that can't be read or played is left out
 * (`onUnshown`: its file card offers it instead).
 */
export function OutputMedia({ files, places = [], downloads = false, draftsOnly = false, before, onUnshown, onEdit, onRetry }: {
  files: readonly SavedFile[]
  places?: readonly Place[]
  /** Each picture has its own Download: no card below offers it. */
  downloads?: boolean
  /** What isn't a draft is shown elsewhere (a run's sheet has a row for each file). */
  draftsOnly?: boolean
  /** The agent's choice when the answer was first drawn, for one still coming (settle.ts). */
  before?: string
  onUnshown?: (fileId: string) => void
  onEdit?: (file: { fileId: string; name: string }) => void
  onRetry?: (words: string) => void
}) {
  const [failed, setFailed] = useState<readonly string[]>([])
  /** The viewer is open, and the clip it was opened from with the second it had reached. */
  const [large, setLarge] = useState<{ from?: { fileId: string; width: number; height: number; at: number } } | null>(null)
  /** The picture on screen in the viewer. Not state: paging draws nothing here, or the viewer's slide would be cut short. */
  const onScreen = useRef<string>(undefined)
  const enlarge = (fileId: string, from?: { width: number; height: number; at: number }) => { onScreen.current = fileId; setLarge(from ? { from: { fileId, ...from } } : {}) }
  const [all, setAll] = useState(false)
  const [draftsOpen, setDraftsOpen] = useState(false)
  /** The last settle brought the drafts row: it fades in with the results. */
  const [rowCame, setRowCame] = useState(false)
  const fail = (fileId: string) => { setFailed(ids => [...ids, fileId]); onUnshown?.(fileId) }
  const inline = (f: SavedFile) => { const m = inlineOf(f); return m && !failed.includes(f.fileId) ? [m] : [] }
  const drawn = (shown: Shown): Picture[] => ('file' in shown ? inline(shown.file).flatMap(m => (m.kind === 'video' ? [] : [{ shown, src: m.src }])) : [{ shown }])
  const { results: chosen, drafts: left } = arranged(files, places)
  const choice = choiceOf(files)
  const { results, drafts, moved } = useSettle(choice, before ?? choice, { results: draftsOnly ? [] : chosen.flatMap(drawn), drafts: left.flatMap(drawn) }, all ? Infinity : FOLD_OVER,
    (from, to) => {
      const came = from.drafts.length === 0 && to.drafts.length > 0
      setRowCame(came)
      // Everything was in view: it stays so, the drafts now behind their row.
      if (all && came) setDraftsOpen(true)
    })
  const videos = draftsOnly ? [] : files.filter(f => !f.deleted).flatMap(inline).filter(m => m.kind === 'video')
  // With no draft that can be shown there is no row to count: the places that failed stay after the results.
  const shelf = drafts.some(d => d.src !== undefined)
  const shown = shelf ? results : [...results, ...drafts]
  const grid = shown.some(p => p.shown.state !== 'saved') || shown.length > (downloads ? 0 : 1)

  const largeOf = ({ shown }: Picture): Large[] => ('file' in shown ? inline(shown.file).map(m => ({
    ...viewed(m), kind: m.kind === 'svg' ? 'svg' as const : 'image' as const,
    ...(shown.state === 'ready' ? { note: `${shapeWords(shown.width, shown.height)} · ${shown.file.image.model}` } : {}),
    ...(onEdit ? { edit: () => onEdit({ fileId: m.fileId, name: m.name }) } : {}),
  })) : [])
  const clips = videos.map((m): Large => ({ ...viewed(m), kind: 'video', contentType: m.contentType, ...(large?.from?.fileId === m.fileId ? large.from : {}) }))
  const items = large === null ? undefined : [[...results.flatMap(largeOf), ...clips], drafts.flatMap(largeOf)].find(l => l.some(m => m.fileId === onScreen.current))
  const gone = large !== null && items === undefined
  // Closed for good: a picture that comes back (a restore) never opens the viewer by itself.
  useEffect(() => { if (gone) setLarge(null) }, [gone])

  const on = { onOpen: (fileId: string) => enlarge(fileId), onFail: fail, onDownload: downloads ? (f: { fileId: string; name: string }) => downloadSaved(f.fileId, f.name) : undefined, onEdit, onRetry }
  return (
    <>
      {grid
        ? <PictureGrid pictures={shown} moved={moved} all={all} onAll={setAll} {...on} />
        : shown.flatMap(({ shown }) => ('file' in shown ? inline(shown.file) : [])).map(m => <ImageFigure key={m.fileId} file={m} onEnlarge={() => enlarge(m.fileId)} onFail={() => fail(m.fileId)} />)}
      {videos.map(m => <VideoFigure key={m.fileId} file={m} onEnlarge={from => enlarge(m.fileId, from)} onFail={() => fail(m.fileId)} />)}
      {shelf && <DraftsRow drafts={drafts} open={draftsOpen} onToggle={() => setDraftsOpen(!draftsOpen)} settled={rowCame} {...on} />}
      {items !== undefined && (
        <Suspense fallback={null}>
          <ImageWindow items={items} index={items.findIndex(m => m.fileId === onScreen.current)} onShown={i => { onScreen.current = items[i]!.fileId }} onClose={() => setLarge(null)} />
        </Suspense>
      )}
    </>
  )
}
const viewed = (m: Inline) => ({ fileId: m.fileId, name: m.name, src: m.src, download: () => downloadSaved(m.fileId, m.name) })

/** Whether a saved file opens large in the viewer: a picture or a video with an address. */
export const opensLarge = (f: SavedFile): boolean => inlineOf(f) !== null

/** One saved picture or video large in the viewer, with its Download (a routine run's file row opens it). Only for one that `opensLarge`. */
export function OutputWindow({ file, onClose }: { file: SavedFile; onClose: () => void }) {
  const m = inlineOf(file)
  if (m === null) throw new Error(`"${file.name}" is no picture or video the viewer shows.`)
  const item: LargeMedia = m.kind === 'video' ? { ...viewed(m), kind: m.kind, contentType: m.contentType } : { ...viewed(m), kind: m.kind }
  return <Suspense fallback={null}><ImageWindow items={[item]} index={0} onShown={() => {}} onClose={onClose} /></Suspense>
}
