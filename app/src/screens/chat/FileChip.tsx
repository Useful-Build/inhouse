// A file in the conversation with its Download button: an attachment a person sent or a file the agent saved. Fetches
// route 41 through the agent client (the sign-in goes with it) and saves what comes back; a refusal is a toast.
import { useState } from 'react'
import { cn } from '@/lib/utils'
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import { NOT_FOUND } from '../../../shared/contract/error-codes'
import { saveBlob } from '@/lib/save-file'
import { useUi } from '../../state/store'
import { AttachmentChip } from '../../ui'

const downloadFailedText = (name: string, e: unknown) =>
  e instanceof AgentError && e.code === NOT_FOUND ? `${name} isn't there any more.` : `Couldn't download ${name}. Try again.`

export function FileChip({ fileId, icon, name, meta, tap }: { fileId: string; icon: string; name: string; meta: string; tap?: boolean }) {
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try {
      const got = await agent.downloadFile(fileId)
      saveBlob(got.name ?? name, got.blob)
    } catch (e) {
      if (!(e instanceof AgentError)) console.error('Inhouse: could not download a file.', e)
      // A sign-in that has ended takes the whole app to the signed-out screen: no "try again" over it.
      if (!(e instanceof AgentError && e.code === 'unauthorized')) useUi.getState().showToast(downloadFailedText(name, e), { icon: 'error' })
    } finally { setBusy(false) }
  }
  return <AttachmentChip icon={icon} name={name} meta={meta} tap={tap} downloading={busy} onDownload={() => { void run() }} />
}

/** S-50: the types a saved output shows inline as (each sniffed as an image at save, served `nosniff`). GIF once S-16 lets it be saved. */
export const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/**
 * An image the agent saved, shown under its answer (S-50), from the same signed-in file route the Library shows it from
 * (`fileDownloadUrl`, row 64): same origin, so no CSP change and no outside host. The demo has no file route: nothing shows.
 * A read that fails hides the image; its chip below still offers Download.
 */
export function OutputImage({ fileId, name, contentType }: { fileId: string; name: string; contentType: string }) {
  const [failed, setFailed] = useState(false)
  const src = INLINE_IMAGE_TYPES.has(contentType) ? agent.fileDownloadUrl(fileId) : null
  if (src === null || failed) return null
  return (
    // A box of set size from the first paint (S-50): the answer doesn't move when the image arrives.
    <img data-output-image src={src} alt={name} loading="lazy" onError={() => setFailed(true)}
      className={cn('block h-64 w-full max-w-md rounded-xl border border-border bg-card object-contain')} />
  )
}
