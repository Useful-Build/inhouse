// A file in the conversation with its Download button: an attachment a person sent (a chip) or a file the agent saved (a
// card). Fetches route 41 through the agent client (the sign-in goes with it) and saves what comes back; a refusal is a toast.
import { Suspense, lazy, useState } from 'react'
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { PPTX_TYPE } from '../../../shared/files/preview'
import { saveBlob } from '@/lib/save-file'
import { useUi } from '../../state/store'
import { panelKindOf } from '../../state/side-panel'
import { cn } from '@/lib/utils'
import { fileIcon, fileLine, fileType, typeTone } from '@/lib/file-meta'
import { AttachmentChip, Icon, IconButton } from '../../ui'
import { Attachment, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentMedia, AttachmentTitle, AttachmentTrigger } from '@/components/ui/attachment'
import { TAP } from '../../ui/fields'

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
export function FileCard({ fileId, name, contentType, bytes, deck, open, tap, onOpen }: {
  fileId: string; name: string; contentType: string; bytes: number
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
        <AttachmentDescription data-file-line>{fileLine(name, contentType, bytes, deck)}</AttachmentDescription>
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

const imageSrc = (fileId: string, contentType: string): string | null =>
  contentType === 'image/svg+xml' ? agent.filePreviewUrl(fileId) : RASTER_TYPES.has(contentType) ? agent.fileDownloadUrl(fileId) : null

/**
 * An image the agent saved, shown under its answer at the column's full width in a framed card (as a diagram is), from
 * the same signed-in file routes the Library shows it from: same origin, so no CSP change and no outside host. A click
 * shows it large in a window. A read that fails hides the image; its card below still offers Download.
 */
// The large view loads with the first enlarge, so it and its SVG size reader stay out of the chat's first load.
const ImageWindow = lazy(() => import('./ImageWindow'))

export function OutputImage({ fileId, name, contentType }: { fileId: string; name: string; contentType: string }) {
  const [failed, setFailed] = useState(false)
  const [large, setLarge] = useState(false)
  const src = imageSrc(fileId, contentType)
  if (src === null || failed) return null
  return (
    <figure data-output-figure className="m-0 min-w-0 overflow-hidden rounded-xl border border-border bg-card">
      <button type="button" aria-label={`Enlarge ${name}`} onClick={() => setLarge(true)} className="block w-full cursor-zoom-in bg-muted p-3 focus-visible:-outline-offset-2">
        {/* A box of set shape from the first paint: the answer doesn't move when the image arrives. */}
        <img data-output-image src={src} alt={name} loading="lazy" onError={() => setFailed(true)}
          className="block aspect-video w-full rounded-md object-contain" />
      </button>
      <figcaption className="truncate border-t border-divider px-4 py-2 text-xs text-foreground-3">{name}</figcaption>
      {large && (
        <Suspense fallback={null}>
          <ImageWindow fileId={fileId} name={name} src={src} svg={contentType === 'image/svg+xml'} onClose={() => setLarge(false)} />
        </Suspense>
      )}
    </figure>
  )
}

