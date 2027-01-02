// Where a Library file came from, and how to go there. Shared by the viewer's link and each file's menu.
import type { LibraryFile, LibraryLink } from '../../agent'
import { agent } from '../../agent'
import { useUi } from '../../state/store'

export const OPEN: Record<string, string> = { chat: 'Open the task', routines: 'Open Routines', approval: 'Open the approval' }

/** Where a file came from, as its card and its row say it: "Task: Stuck orders over 3 days", "Routine: Morning check", "Uploaded by Dana Kim". */
export const sourceWords = (f: LibraryFile): string => (f.routineName === undefined ? f.from : `Routine: ${f.routineName}`)

const KIND_WORD: Record<LibraryLink['to'], string> = { chat: 'Task: ', routines: 'Routine: ', approval: 'Approval: ' }
/** The same without the kind, where the icon and the link beside it already say it: "Stuck orders over 3 days". */
export function sourceName(f: LibraryFile): string {
  const words = sourceWords(f)
  const kind = f.link ? KIND_WORD[f.link.to] : ''
  return words.startsWith(kind) ? words.slice(kind.length) : words
}

/** Goes to where a file came from: its chat, the Routines page or its approval. Uploads have nowhere to go.
 *  A deleted chat can't open, so it says so instead of landing on another chat. Returns whether it went. */
export function openSource(file: LibraryFile): boolean {
  const { openChat, go, openProblem, showToast } = useUi.getState()
  const l = file.link
  if (!l) return false
  if (l.to === 'chat' && agent.getSnapshot().chatDeleted[l.id]) { showToast('That task was deleted', { icon: 'delete' }); return false }
  if (l.to === 'chat') openChat(l.id)
  else if (l.to === 'routines') go('routines')
  else openProblem(l.id)
  return true
}
