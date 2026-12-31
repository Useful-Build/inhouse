// An answer's pictures in a grid: three to a row, two in a narrow answer. A place an image model is still filling is covered
// by drifting silk, which lifts off the picture when it's there to show, whatever the order they come in. Each picture opens
// large, and has its own Download; one the agent made can be edited, and one that failed says why and can be asked for again.
// One that asking again can't help holds no place: it's a line under the grid.
// In the media chunk (media-chunk.ts), with its styles and the silk's drawings.
import { useEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, Ref } from 'react'
import { cn } from '@/lib/utils'
import { Button, Icon, IconButton } from '../../ui'
import type { Place } from './made-images'
import { NOT_MADE_TEXT, retryWords } from './made-words'
import { ImagesSetting } from '../images-setting'
import './picture-grid.css'

/** A saved picture that no image model made (a chart, a tool's photo). */
export interface SavedPicture { fileId: string; name: string; src: string }
type Cell = { key: string } & ({ place: Place; src?: string } | { saved: SavedPicture })

export interface PictureGridProps {
  /** The places the image models fill, each with its picture's address once it's there, then the other pictures. */
  places: readonly { place: Place; src?: string }[]
  saved: readonly SavedPicture[]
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
const FOLD_OVER = 6
const NARROW_SHOWN = 4
const STRIP_MOST = 6
/** A little longer than the lift, for a tile whose animation never runs (folded away, or a hidden page). */
const LIFTED_MS = 820

export default function PictureGrid({ places, saved, ...on }: PictureGridProps) {
  const [open, setOpen] = useState(false)
  const asked: Cell[] = [...places.map(p => ({ key: p.place.key, ...p })), ...saved.map(s => ({ key: s.fileId, saved: s }))]
  // `n` is the picture's place among all that were asked for, so taking a line out renumbers nothing.
  const cells: (Cell & { n: number })[] = []
  const lost: { key: string; text: string; setup: boolean }[] = []
  asked.forEach((c, i) => {
    if ('place' in c && c.place.state === 'failed' && retryWords(c.place.name, c.place.why) === null) lost.push({ key: c.key, text: NOT_MADE_TEXT[c.place.why], setup: c.place.why === 'setup' || c.place.why === 'key' })
    else cells.push({ ...c, n: i + 1 })
  })
  // With nothing else to show and one reason for all, saying it once is enough.
  const lines = cells.length === 0 && lost.every(l => l.text === lost[0]?.text) ? lost.slice(0, 1) : lost
  const folds = cells.length > FOLD_OVER
  return (
    <div className="pictures">
      {cells.length > 0 && (
        <ol className="picture-grid" aria-label="Images" data-single={cells.length === 1 || undefined} data-folded={(folds && !open) || undefined}>
          {cells.map(c => 'saved' in c
            ? <SavedTile key={c.key} picture={c.saved} on={on} />
            : <MadeTile key={c.key} n={c.n} place={c.place} src={c.src} on={on} />)}
        </ol>
      )}
      {folds && (
        <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)} className="mx-auto mt-2 flex gap-2.5 text-muted-foreground">
          {!open && <span aria-hidden="true" className="picture-strip">{cells.slice(NARROW_SHOWN, NARROW_SHOWN + STRIP_MOST).map((c, i) => <Thumb key={c.key} cell={c} i={i + NARROW_SHOWN} />)}</span>}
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

function FailedMark() {
  return <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-full bg-warning-tint font-semibold text-warning-text">!</span>
}

/** `i`: the place in the grid, which picks the part of the ribbon it shows. */
function Silk({ i }: { i: number }) {
  return (
    <span aria-hidden="true" data-silk className="silk" style={{ '--crop': `${((i % 4) * 100) / 3}%` } as CSSProperties}>
      <span className="silk-cloth"><i className="silk-sheet" data-far="" /><i className="silk-sheet" /></span>
    </span>
  )
}

function Thumb({ cell, i }: { cell: Cell; i: number }) {
  const src = 'saved' in cell ? cell.saved.src : cell.src
  const failed = 'place' in cell && cell.place.state === 'failed'
  return (
    <span className="picture-thumb">
      {src !== undefined ? <img src={src} alt="" /> : failed ? <span className="flex h-full items-center justify-center bg-warning-tint text-xs text-warning-text">!</span> : <Silk i={i} />}
    </span>
  )
}

type On = Omit<PictureGridProps, 'places' | 'saved'>

function MadeTile({ n, place, src, on }: { n: number; place: Place; src?: string; on: On }) {
  const [silk, setSilk] = useState<'on' | 'lifting' | 'off'>(place.state === 'waiting' ? 'on' : 'off')
  const img = useRef<HTMLImageElement>(null)
  // The silk stays until the picture can be drawn, so nothing blank shows between them.
  useEffect(() => {
    if (silk !== 'on' || src === undefined) return
    let gone = false
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // One that can't be decoded is the image's own `error`, which takes the tile away.
    img.current?.decode().then(() => { if (!gone) setSilk(still ? 'off' : 'lifting') }, () => { if (!gone) setSilk('off') })
    return () => { gone = true }
  }, [silk, src])
  useEffect(() => {
    if (silk !== 'lifting') return
    const id = setTimeout(() => setSilk('off'), LIFTED_MS)
    return () => clearTimeout(id)
  }, [silk])
  const shape = { aspectRatio: `${place.width} / ${place.height}` }
  if (place.state === 'failed') {
    const words = retryWords(place.name, place.why)
    return (
      <li className="picture-tile" style={shape} data-picture="failed">
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-fill p-1.5 text-center text-sm font-medium text-foreground-2">
          <FailedMark />
          <span>{NOT_MADE_TEXT[place.why]}</span>
          {words !== null && on.onRetry && <Button variant="outline" size="sm" aria-label={`Retry image ${n}`} onClick={() => on.onRetry?.(words)}>Retry</Button>}
        </div>
      </li>
    )
  }
  const file = place.state === 'ready' ? place.file : undefined
  return (
    <li className="picture-tile" style={shape} data-picture={silk === 'off' ? 'ready' : 'waiting'} data-lifting={silk === 'lifting' || undefined}>
      {silk !== 'off' && <Silk i={n - 1} />}
      {file === undefined || src === undefined
        ? <span className="sr-only">Making image {n}</span>
        : <Picture file={file} src={src} alt={`Image ${n}: ${file.name}`} img={img} eager={silk !== 'off'} on={on}>
            {on.onEdit && silk === 'off' && (
              <Button variant="outline" size="sm" aria-label={`Edit image ${n}`} onClick={() => on.onEdit?.(file)} className={cn('picture-edit rounded-full', PILL)}>
                <Icon name="edit" size={16} /><span data-word>Edit</span>
              </Button>
            )}
          </Picture>}
    </li>
  )
}

function SavedTile({ picture, on }: { picture: SavedPicture; on: On }) {
  return (
    <li className="picture-tile aspect-square" data-picture="ready" data-whole="">
      <Picture file={picture} src={picture.src} alt={picture.name} on={on} />
    </li>
  )
}

/** A button over a picture keeps the app's own ground, so it reads on any picture. */
const PILL = 'border-border bg-card shadow-sm hover:bg-fill'

function Picture({ file, src, alt, img, eager, on, children }: {
  file: { fileId: string; name: string }; src: string; alt: string; img?: Ref<HTMLImageElement>; eager?: boolean; on: On; children?: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const download = async (save: NonNullable<On['onDownload']>) => {
    setBusy(true)
    try { await save(file) } finally { setBusy(false) }
  }
  return (
    <>
      <button type="button" className="picture-open" aria-label={`Enlarge ${file.name}`} onClick={() => on.onOpen(file.fileId)}>
        <img ref={img} data-output-image src={src} alt={alt} loading={eager ? 'eager' : 'lazy'} onError={() => on.onFail(file.fileId)} />
      </button>
      {!eager && (
        <span className="picture-actions">
          {children}
          {on.onDownload && <IconButton icon="download_tray" label={`Download ${file.name}`} tip="Download" size={17} box="icon-sm" disabled={busy} aria-busy={busy || undefined} className={cn('rounded-full border', PILL)} onClick={() => { void download(on.onDownload!) }} />}
        </span>
      )}
    </>
  )
}
