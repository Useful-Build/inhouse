// "Edit" on a picture the agent made: the picture goes into the composer as a file of the person's next message, by the
// way any attached file goes, so the agent has it by its id and the person only writes what to change.
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'
import { fileIcon, fileSize } from '@/lib/file-meta'
import { MAX_FILES, keepFile } from '../../state/pending-files'
import { useUi } from '../../state/store'

export async function attachPicture(file: { fileId: string; name: string }): Promise<void> {
  const { showToast } = useUi.getState()
  let blob: Blob
  try {
    blob = (await agent.downloadFile(file.fileId)).blob
  } catch (e) {
    if (!(e instanceof AgentError)) console.error('Inhouse: could not read a picture to attach it.', e)
    if (!(e instanceof AgentError && e.code === 'unauthorized')) showToast(`Couldn't attach ${file.name}. Try again.`, { icon: 'error' })
    return
  }
  const s = useUi.getState()
  if (s.atts.length >= MAX_FILES) { showToast(`Only ${MAX_FILES} files per message.`, { icon: 'error' }); return }
  const pending = agent.uploadsFiles() ? { pending: keepFile(new File([blob], file.name, { type: blob.type })) } : {}
  s.patch({ atts: [...s.atts, { name: file.name, meta: fileSize(blob.size), icon: fileIcon(file.name), ...pending }] })
  s.setComposerText(s.chatDraft, { focus: true })
}
