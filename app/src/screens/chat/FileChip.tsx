// A file in the conversation with its Download button: an attachment a person sent or a file the agent saved. Fetches
// route 41 through the agent client (the sign-in goes with it) and saves what comes back; a refusal is a toast.
import { useState } from 'react'
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { saveBlob } from '@/lib/save-file'
import { useUi } from '../../state/store'
import { AttachmentChip, IconButton, Window } from '../../ui'

const downloadFailedText = (name: string, e: unknown) =>
  e instanceof AgentError && e.code === NOT_FOUND ? `${name} isn't there any more.` : `Couldn't download ${name}. Try again.`

/** Saves a chat file from route 41; a refusal is a toast. Resolves either way. */
export async function downloadSaved(fileId: string, name: string): Promise<void> {
  try {
    const got = await agent.downloadFile(fileId)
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
 * The types a saved output shows inline as: the pictures sniffed as images at save and served `nosniff` (from the
 * download route), and SVG from its preview route (rebuilt script-free at save, served with a script-free CSP).
 */
const RASTER_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
export const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set([...RASTER_TYPES, 'image/svg+xml'])

const imageSrc = (fileId: string, contentType: string): string | null =>
  contentType === 'image/svg+xml' ? agent.filePreviewUrl(fileId) : RASTER_TYPES.has(contentType) ? agent.fileDownloadUrl(fileId) : null

/**
 * An image the agent saved, shown under its answer, from the same signed-in file routes the Library shows it from: same
 * origin, so no CSP change and no outside host. A click shows it large in a window. A read that fails hides the image;
 * its chip below still offers Download.
 */
export function OutputImage({ fileId, name, contentType }: { fileId: string; name: string; contentType: string }) {
  const [failed, setFailed] = useState(false)
  const [large, setLarge] = useState(false)
  const src = imageSrc(fileId, contentType)
  if (src === null || failed) return null
  return (
    <>
      <button type="button" aria-label={`Enlarge ${name}`} onClick={() => setLarge(true)} className="block w-full max-w-md cursor-zoom-in rounded-xl">
        {/* A box of set size from the first paint: the answer doesn't move when the image arrives. */}
        <img data-output-image src={src} alt={name} loading="lazy" onError={() => setFailed(true)}
          className="block h-64 w-full rounded-xl border border-border bg-card object-contain" />
      </button>
      {large && (
        <Window onClose={() => setLarge(false)} label={`Image: ${name}`} size="lg">
          <div className="flex items-center gap-2.5 border-b border-divider pt-3.5 pr-3.5 pb-3 pl-5.5">
            <span className="min-w-0 flex-1 text-md font-semibold wrap-anywhere">{name}</span>
            <IconButton icon="close" label="Close" onClick={() => setLarge(false)} />
          </div>
          <div className="min-h-0 flex-1 overflow-auto bg-muted p-5.5">
            <img src={src} alt={name} className="mx-auto block max-h-viewer-image w-full rounded-lg object-contain" />
          </div>
        </Window>
      )}
    </>
  )
}
