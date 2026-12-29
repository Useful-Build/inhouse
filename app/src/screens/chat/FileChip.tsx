// A file in the conversation with its Download button: an attachment a person sent (a chip) or a file the agent saved (a
// card). Fetches route 41 through the agent client (the sign-in goes with it) and saves what comes back; a refusal is a toast.
import { Suspense, lazy, useRef, useState } from 'react'
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { PPTX_TYPE } from '../../../shared/files/preview'
import { saveBlob } from '@/lib/save-file'
import { scrollParent, useNear } from '@/lib/use-near'
import { useUi } from '../../state/store'
import { panelKindOf } from '../../state/side-panel'
import { cn } from '@/lib/utils'
import { fileIcon, fileLine, fileType, typeTone } from '@/lib/file-meta'
import { AttachmentChip, Icon, IconButton } from '../../ui'
import { Attachment, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from '@/components/ui/attachment'
import { TAP } from '../../ui/fields'
import type { LargeMedia } from './ImageWindow'
import { shapeWords, type Place } from './made-images'

const downloadFailedText = (name: string, e: unknown) =>
  e instanceof AgentError && e.code === NOT_FOUND ? `${name} isn't there any more.` : `Couldn't download ${name}. Try again.`

/** A deck's PDF preview's name: the deck's, ending .pdf. */
export const pdfName = (deck: string) => `${deck.replace(/\.pptx$/i, '')}.pdf`

/** Saves a chat file from route 41 (a deck's PDF preview from route 174, with `preview`); a refusal is a toast. Resolves either way. */
export async function downloadSaved(fileId: string, name: string, o?: { preview?: boolean }): Promise<void> {
  try {
    const got = await agent.downloadFile(fileId, o)
    saveBlob(got.name ?? name, got.blob)
  } catch (e) {
    if (!(e instanceof AgentError)) console.error('Inhouse: could not download a file.', e)
    // A sign-in that has ended takes the whole app to the signed-out screen: no "try again" over it.
    if (!(e instanceof AgentError && e.code === 'unauthorized')) useUi.getState().showToast(downloadFailedText(name, e), { icon: 'error' })
  }
}

export function FileChip({ fileId, icon, name, meta, tap, onOpen }: { fileId: string; icon: string; name: string; meta: string; tap?: boolean; onOpen?: () => void }) {
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try { await downloadSaved(fileId, name) } finally { setBusy(false) }
  }
  return <AttachmentChip icon={icon} name={name} meta={meta} tap={tap} downloading={busy} onDownload={() => { void run() }} onOpen={onOpen} />
}

/**
 * A file the agent saved, under its answer: a card with the type's tile, the name and a quiet line with its kind and size.
 * With `onOpen` (a file the side panel shows, on a desktop) the whole card is one button that opens it beside the chat,
 * and `open` marks the one the panel shows; Download stays its own button on the card's right. Without it (a phone, or a
 * type that only downloads) the card is just Download.
 */
export function FileCard({ fileId, name, contentType, bytes, parts, deck, open, tap, onOpen }: {
  fileId: string; name: string; contentType: string; bytes: number
  parts?: number
  /** A deck's preview (`fileLine`): its pages once ready, and whether its answer is still live. */
  deck?: { previewPages?: number; live: boolean }
  open?: boolean; tap?: boolean; onOpen?: () => void
}) {
  const [busy, setBusy] = useState<'file' | 'preview' | null>(null)
  const download = async (what: 'file' | 'preview') => {
    setBusy(what)
    try { await (what === 'preview' ? downloadSaved(fileId, pdfName(name), { preview: true }) : downloadSaved(fileId, name)) } finally { setBusy(null) }
  }
  // The press that opens the panel starts its file's read and chunks (panel/early-read.ts, loaded on the press: it stays
  // out of Today's first load, and it is handed the agent's download so it imports nothing Today loads: importing it
  // there split those modules into a chunk of their own); not again for the file it shows. A mouse or pen starts it as
  // the main button goes down; a touch only on its tap, since a finger going down on the card may be the start of a scroll.
  const warm = () => {
    const kind = panelKindOf({ contentType, previewPages: deck?.previewPages })
    if (open || kind === null) return
    import('./panel/early-read').then(
      m => m.startPanel({ fileId, bytes, kind }, id => agent.downloadFile(id)),
      // The panel's view reads the file itself when this didn't start it, and fails loud there.
      (e: unknown) => console.warn('Inhouse: could not start the side panel ahead of its file.', e),
    )
  }
  // A deck is a PowerPoint download, plus its PDF once the preview is ready.
  const isDeck = deck !== undefined && contentType === PPTX_TYPE
  const hasPdf = isDeck && (deck.previewPages ?? 0) > 0
  return (
    <Attachment data-file-card data-open={open || undefined} state={busy !== null ? 'processing' : 'done'}
      className={cn('w-full flex-nowrap rounded-2xl py-2.5 pr-2 pl-2.5', open && 'border-brand bg-brand-tint has-[>button]:hover:bg-brand-tint')}>
      <AttachmentMedia aria-hidden="true" className={cn('size-10 rounded-xl', typeTone(fileType(name)))}>
        <Icon name={fileIcon(name)} size={20} />
      </AttachmentMedia>
      <AttachmentContent>
        <AttachmentTitle className="text-sm font-semibold text-foreground">{name}</AttachmentTitle>
        <AttachmentDescription data-file-line>{fileLine(name, contentType, bytes, deck, parts)}</AttachmentDescription>
      </AttachmentContent>
      {/* The whole card is its button (Attachment's trigger); Download sits above it. Named as the chip's was, so lists and specs find it. */}
      {onOpen && <AttachmentTrigger data-file-open aria-label={`Open ${name}`} aria-current={open || undefined} onPointerDown={e => { if (e.pointerType !== 'touch' && e.button === 0) warm() }} onClick={() => { warm(); onOpen() }} className="cursor-pointer" />}
      <AttachmentActions>
        <IconButton icon="download" label={isDeck ? 'Download PowerPoint' : `Download ${name}`} tip="Download" size={18} box="icon-sm" disabled={busy !== null} aria-busy={busy === 'file' || undefined}
          onClick={() => { void download('file') }} className={cn(tap && TAP)} />
        {hasPdf && (
          <IconButton icon="picture_as_pdf" label="Download PDF" size={18} box="icon-sm" disabled={busy !== null} aria-busy={busy === 'preview' || undefined}
            onClick={() => { void download('preview') }} className={cn(tap && TAP)} />
        )}
      </AttachmentActions>
    </Attachment>
  )
}

/**
 * The types a saved output shows inline as: the pictures sniffed as images at save and served `nosniff` (from the
 * download route), and SVG from its preview route (rebuilt script-free at save, served with a script-free CSP).
 */
const RASTER_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
export const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set([...RASTER_TYPES, 'image/svg+xml'])
/** The types a saved output plays inline as: the two videos the sniffer tells (shared/files/sniff.ts), from the download route. */
export const INLINE_VIDEO_TYPES: ReadonlySet<string> = new Set(['video/mp4', 'video/webm'])

type SavedFile = { fileId: string; name: string; contentType: string }
type Inline = SavedFile & { src: string; kind: LargeMedia['kind'] }

/** How a saved file shows under its answer, with the signed-in address of its bytes; null for a type that doesn't. */
function inlineOf(f: SavedFile): Inline | null {
  const kind = f.contentType === 'image/svg+xml' ? 'svg' : RASTER_TYPES.has(f.contentType) ? 'image' : INLINE_VIDEO_TYPES.has(f.contentType) ? 'video' : null
  const src = kind === null ? null : kind === 'svg' ? agent.filePreviewUrl(f.fileId) : agent.fileDownloadUrl(f.fileId)
  return kind === null || src === null ? null : { ...f, src, kind }
}

// The viewer loads with the first enlarge, so it, the lightbox library and the SVG size reader stay out of the chat's first load.
const ImageWindow = lazy(() => import('./ImageWindow'))
const PictureGrid = lazy(() => import('./PictureGrid'))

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
          <Suspense fallback={null}>
            <PictureGrid places={made} saved={pictures} onOpen={fileId => setLarge({ fileId })} onFail={fail} onDownload={downloads ? f => downloadSaved(f.fileId, f.name) : undefined}
              onEdit={onEdit} onRetry={onRetry} />
          </Suspense>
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
