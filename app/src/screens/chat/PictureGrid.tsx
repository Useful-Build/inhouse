// An answer's pictures in a grid: three to a row, two in a narrow answer. A place an image model is still filling is covered
// by window light, which opens onto the picture when it's there to show, whatever the order they come in. Each picture opens
// large, and has its own Download and, where the person can write, Edit; one that failed says why and can be asked for again.
// One that asking again can't help holds no place: it's a line under the grid. The drafts behind their row (DraftsRow) are
// the same grid with smaller tiles.
// In the media chunk (media-chunk.ts), with its styles and the window light.
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { Ref } from 'react'
import { cn } from '@/lib/utils'
import { Button, Icon, IconButton } from '../../ui'
import type { Place, SavedFile } from './made-images'
import { NOT_MADE_TEXT, retryWords } from './made-words'
import { ImagesSetting } from '../images-setting'
import type { Picture } from './settle'
import { StillLight, WindowLight } from './window-light/WindowLight'
import './picture-grid.css'

type Cell = Picture & { n: number }

export interface PictureGridProps {
  /** In the order they show. */
  pictures: readonly Picture[]
  /** Which settle last moved a picture, by its key (settle.ts): it fades up in its new spot. */
  moved?: Readonly<Record<string, number>>
  /** Past six: whether all of them show. */
  all?: boolean
  onAll?: (all: boolean) => void
  onOpen: (fileId: string) => void
  onDownload?: (file: { fileId: string; name: string }) => Promise<void>
  /** The picture couldn't be read. */
  onFail: (fileId: string) => void
  /** What the person can ask for from here; none where they can't write (a task from Slack). */
  onEdit?: (file: { fileId: string; name: string }) => void
  /** Sends the words; undefined while the answer is still coming. */
  onRetry?: (words: string) => void
}

/** More than this many fold: the first six show (four in a narrow answer), the rest as a strip of small ones. */
export const FOLD_OVER = 6
const NARROW_SHOWN = 4
const STRIP_MOST = 6
/** A settle's fade: with less motion asked for, the picture is simply there. */
const FADE_UP = 'animate-step-in motion-reduce:animate-none'

export default function PictureGrid({ pictures, moved = {}, all: open = false, onAll, ...on }: PictureGridProps) {
  // `n` is the picture's place among all that were asked for, so taking a line out renumbers nothing.
  const cells: Cell[] = []
  const lost: { key: string; text: string; setup: boolean }[] = []
  pictures.forEach((p, i) => {
    const { shown } = p
    if (shown.state === 'failed' && retryWords(shown.name, shown.why) === null) lost.push({ key: shown.key, text: NOT_MADE_TEXT[shown.why], setup: shown.why === 'setup' || shown.why === 'key' })
    else cells.push({ ...p, n: i + 1 })
  })
  // With nothing else to show and one reason for all, saying it once is enough.
  const lines = cells.length === 0 && lost.every(l => l.text === lost[0]?.text) ? lost.slice(0, 1) : lost
  const folds = cells.length > FOLD_OVER
  return (
    <div className="pictures">
      {cells.length > 0 && (
        <ol className="picture-grid" aria-label="Images" data-single={cells.length === 1 || undefined} data-folded={(folds && !open) || undefined}>
          {cells.map(c => <Tile key={tileKey(c, moved)} cell={c} noun="image" settled={moved[c.shown.key] !== undefined} on={on} />)}
        </ol>
      )}
      {folds && (
        <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => onAll?.(!open)} className="mx-auto mt-2 flex gap-2.5 text-muted-foreground">
          {!open && <span aria-hidden="true" className="picture-strip">{cells.slice(Math.max(NARROW_SHOWN, cells.length - STRIP_MOST)).map(c => <Thumb key={c.shown.key} cell={c} />)}</span>}
          {open ? 'Show less' : `Show all ${cells.length}`}
          <Icon name={open ? 'expand_less' : 'expand_more'} size={16} />
        </Button>
      )}
      {lines.length > 0 && (
        <ul aria-label="Images not made" className={cn('flex flex-col items-start gap-2', cells.length > 0 && 'mt-2')}>
          {lines.map(l => (
            <li key={l.key} data-picture="failed" className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-fill px-3 py-2 text-sm font-medium text-foreground-2">
              <FailedMark />
              <span>{l.text}</span>
              {l === lines.find(x => x.setup) && <ImagesSetting making="no-provider" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * The drafts of an answer, closed until asked for: "Show 13 drafts". Opened, they're small tiles with what any picture has
 * on it, and the places that failed among them. `settled`: the last settle brought it, so it fades in with the results.
 */
export function DraftsRow({ drafts, open, onToggle, settled, ...on }: { drafts: readonly Picture[]; open: boolean; onToggle: () => void; settled: boolean } & On) {
  const list = useId()
  const count = drafts.filter(d => d.src !== undefined).length
  return (
    <div data-drafts className={cn('pictures border-t border-border', settled && FADE_UP)}>
      <button type="button" aria-expanded={open} aria-controls={open ? list : undefined} onClick={onToggle}
        className="group/drafts flex w-full items-center gap-2 rounded-sm pt-3 pb-1 text-left text-sm focus-visible:outline-offset-2">
        <span className="font-medium">{open ? 'Hide' : 'Show'} {count} {count === 1 ? 'draft' : 'drafts'}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">Pictures made along the way</span>
        <Icon name="expand_more" size={18} className={cn('flex-none text-muted-foreground transition group-hover/drafts:text-foreground motion-reduce:transition-none', open && 'rotate-180')} />
      </button>
      {open && (
        <ol id={list} className="picture-grid" aria-label="Drafts" data-small="">
          {drafts.map((d, i) => <Tile key={d.shown.key} cell={{ ...d, n: i + 1 }} noun="draft" settled={false} on={on} />)}
        </ol>
      )}
    </div>
  )
}

/** A picture a settle moved is a new tile, drawn whole from its first frame: one that waited in the fold was never loaded. */
const tileKey = ({ shown: { key } }: Cell, moved: Readonly<Record<string, number>>): string => (moved[key] === undefined ? key : `${key}@${moved[key]}`)

function FailedMark() {
  return <span aria-hidden="true" data-failed-mark="" className="flex size-6 shrink-0 items-center justify-center rounded-full bg-warning-tint font-semibold text-warning-text">!</span>
}

function Thumb({ cell }: { cell: Cell }) {
  const { src } = cell
  const failed = cell.shown.state === 'failed'
  return (
    <span className="picture-thumb">
      {src !== undefined ? <img src={src} alt="" /> : failed ? <span className="flex h-full items-center justify-center bg-warning-tint text-xs text-warning-text">!</span> : <StillLight />}
    </span>
  )
}

type On = Omit<PictureGridProps, 'pictures' | 'moved' | 'all' | 'onAll'>
/** `noun`: what its buttons call it, so a draft's never have a result's name. `settled`: a settle put it here. */
interface TileProps { noun: 'image' | 'draft'; settled: boolean; on: On }

function Tile({ cell: { shown, src, n }, ...rest }: TileProps & { cell: Cell }) {
  if (shown.state !== 'saved') return <MadeTile n={n} place={shown} src={src} {...rest} />
  return src === undefined ? null : <SavedTile n={n} file={shown.file} src={src} {...rest} />
}

function MadeTile({ n, place, src, noun, settled, on }: TileProps & { n: number; place: Place; src?: string }) {
  const [cover, setCover] = useState<'on' | 'arriving' | 'off'>(place.state === 'waiting' ? 'on' : 'off')
  const img = useRef<HTMLImageElement>(null)
  // The light stays as it is until the picture can be drawn, so nothing blank shows between them.
  useEffect(() => {
    if (cover !== 'on' || src === undefined) return
    let gone = false
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // One that can't be decoded is the image's own `error`, which takes the tile away.
    img.current?.decode().then(() => { if (!gone) setCover(still ? 'off' : 'arriving') }, () => { if (!gone) setCover('off') })
    return () => { gone = true }
  }, [cover, src])
  const arrived = useCallback(() => setCover('off'), [])
  const shape = { aspectRatio: `${place.width} / ${place.height}` }
  if (place.state === 'failed') {
    const words = retryWords(place.name, place.why)
    return (
      <li className="picture-tile" style={noun === 'draft' ? undefined : shape} data-picture="failed">
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-fill p-1.5 text-center text-sm font-medium text-foreground-2">
          <FailedMark />
          <span>{NOT_MADE_TEXT[place.why]}</span>
          {words !== null && on.onRetry && <Button variant="outline" size="sm" aria-label={`Retry ${noun} ${n}`} onClick={() => on.onRetry?.(words)}>Retry</Button>}
        </div>
      </li>
    )
  }
  const file = place.state === 'ready' ? place.file : undefined
  return (
    <li className={cn('picture-tile', settled && FADE_UP)} style={shape} data-picture={cover === 'off' ? 'ready' : 'waiting'} data-arriving={cover === 'arriving' || undefined} data-picture-file={file?.fileId}>
      {cover !== 'off' && <WindowLight n={n - 1} picture={img} arriving={cover === 'arriving'} onArrived={arrived} />}
      {file === undefined || src === undefined
        ? <span className="sr-only">Making image {n}</span>
        : <PictureButtons n={n} file={file} src={src} alt={`${noun === 'draft' ? 'Draft' : 'Image'} ${n}: ${file.name}`} img={img} covered={cover !== 'off'} noun={noun} settled={settled} on={on} />}
    </li>
  )
}

/** A picture no image model made. Chosen as a result it's drawn as a made one, at its own shape; until that's known, whole in a square. */
function SavedTile({ n, file, src, noun, settled, on }: TileProps & { n: number; file: SavedFile; src: string }) {
  const own = (file.pick ?? 0) > 0 ? file.pixels : undefined
  return (
    <li className={cn('picture-tile', own === undefined && 'aspect-square', settled && FADE_UP)} style={own && { aspectRatio: `${own.width} / ${own.height}` }} data-picture="ready" data-whole={own === undefined ? '' : undefined} data-picture-file={file.fileId}>
      <PictureButtons n={n} file={file} src={src} alt={file.name} noun={noun} settled={settled} on={on} />
    </li>
  )
}

/** A button over a picture keeps the app's own ground, so it reads on any picture. */
const PILL = 'border-border bg-card shadow-sm hover:bg-fill'

/** The picture itself, which opens large, and what's on it. `covered`: under the window light, so nothing is on it yet. */
function PictureButtons({ n, file, src, alt, img, covered, noun, settled, on }: TileProps & {
  n: number; file: { fileId: string; name: string }; src: string; alt: string; img?: Ref<HTMLImageElement>; covered?: boolean
}) {
  const [busy, setBusy] = useState(false)
  const download = async (save: NonNullable<On['onDownload']>) => {
    setBusy(true)
    try { await save(file) } finally { setBusy(false) }
  }
  return (
    <>
      <button type="button" className="picture-open" aria-label={`Enlarge ${file.name}`} onClick={() => on.onOpen(file.fileId)}>
        <img ref={img} data-output-image src={src} alt={alt} loading={covered || settled ? 'eager' : 'lazy'} decoding={settled ? 'sync' : undefined} onError={() => on.onFail(file.fileId)} />
      </button>
      {!covered && (
        <span className="picture-actions">
          {on.onEdit && (
            <Button variant="outline" size="sm" aria-label={`Edit ${noun} ${n}`} onClick={() => on.onEdit?.({ fileId: file.fileId, name: file.name })} className={cn('picture-edit rounded-full text-foreground-3 hover:text-foreground-3', PILL)}>
              <Icon name="edit" size={17} /><span data-edit-word>Edit</span>
            </Button>
          )}
          {on.onDownload && <IconButton icon="download_tray" label={`Download ${file.name}`} tip="Download" size={17} box="icon-sm" disabled={busy} aria-busy={busy || undefined} className={cn('rounded-full border', PILL)} onClick={() => { void download(on.onDownload!) }} />}
        </span>
      )}
    </>
  )
}
