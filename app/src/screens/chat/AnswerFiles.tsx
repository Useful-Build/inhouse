// What an answer saved, under it: its pictures (and the places of those still being made) and videos, then a card for each
// other file. A picture has its own Download where it shows, so it has a card only when it can't be shown. The drafts the
// agent left behind sit in a row under its pictures, or under the card when that's what they were made for. A file deleted
// from the Library is none of these: one line says how many are gone.
import { useState } from 'react'
import type { TurnFile } from '../../../shared/contract/runs'
import { panelKindOf } from '../../state/side-panel'
import { useChunk } from '@/lib/lazy-route'
import { cn } from '@/lib/utils'
import { FileCard, INLINE_IMAGE_TYPES, INLINE_VIDEO_TYPES } from './FileChip'
import { choiceOf } from './made-images'
import type { Place } from './made-images'
import { mediaChunk } from './media-chunk'

export function AnswerFiles({ files, places, live, phone, shownFileId, canWrite, onOpen, onRetry }: {
  files: readonly TurnFile[]; places: readonly Place[]
  /** Its answer is still coming. */
  live: boolean
  phone: boolean
  /** The file the side panel shows. */
  shownFileId: string | null | undefined
  /** The person can write in this task (one from Slack only shows here). */
  canWrite: boolean
  onOpen?: (file: TurnFile) => void
  onRetry: (words: string) => void
}) {
  const [unshown, setUnshown] = useState<readonly string[]>([])
  // An answer is here from its start, before it has any file: a choice it opened with was made before, any other is new.
  const [before] = useState(() => choiceOf(files))
  const kept = files.filter(f => !f.deleted)
  const isMedia = (f: TurnFile) => INLINE_IMAGE_TYPES.has(f.contentType) || INLINE_VIDEO_TYPES.has(f.contentType)
  const hasMedia = places.length > 0 || kept.some(isMedia)
  const media = useChunk(mediaChunk, hasMedia)
  if (files.length === 0 && places.length === 0) return null
  const cards = kept.filter(f => !INLINE_IMAGE_TYPES.has(f.contentType) || unshown.includes(f.fileId))
  const onlyDrafts = places.every(p => p.state === 'ready' && p.file.pick === 0) && kept.every(f => f.pick === 0 || !isMedia(f))
  const shown = [
    hasMedia && media && (
      <div key="media" className={cn('flex w-full flex-col gap-3', onlyDrafts && cards.length > 0 ? 'mt-3' : 'mt-1.5')}>
        <media.OutputMedia files={files} places={places} downloads before={live ? before : undefined} onUnshown={id => setUnshown(ids => [...ids, id])}
          onEdit={canWrite ? f => { void media.attachPicture(f) } : undefined} onRetry={canWrite && !live ? onRetry : undefined} />
      </div>
    ),
    cards.length > 0 && (
      <div key="cards" className="mt-1.5 flex w-full max-w-md flex-col gap-2 self-start">
        {cards.map(f => <FileCard key={f.fileId} fileId={f.fileId} name={f.name} contentType={f.contentType} bytes={f.bytes} parts={f.parts} tap={phone} open={f.fileId === shownFileId}
          deck={{ ...(f.previewPages === undefined ? {} : { previewPages: f.previewPages }), live }}
          onOpen={onOpen && panelKindOf(f) !== null ? () => onOpen(f) : undefined} />)}
      </div>
    ),
  ]
  return (
    <>
      {onlyDrafts ? shown.reverse() : shown}
      <DeletedFiles files={files} className="mt-2" />
    </>
  )
}

/** "3 images deleted", "2 images and 1 file deleted": what `files` no longer shows, since it's in the Library's trash. Nothing when none is. */
export function DeletedFiles({ files, className }: { files: readonly TurnFile[]; className?: string }) {
  const deleted = files.filter(f => f.deleted)
  if (deleted.length === 0) return null
  const images = deleted.filter(f => INLINE_IMAGE_TYPES.has(f.contentType)).length
  const others = deleted.length - images
  const words = [...(images > 0 ? [`${images} ${images === 1 ? 'image' : 'images'}`] : []), ...(others > 0 ? [`${others} ${others === 1 ? 'file' : 'files'}`] : [])]
  return <p data-files-deleted className={cn('text-sm text-muted-foreground', className)}>{words.join(' and ')} deleted</p>
}
