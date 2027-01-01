// The files deleted from the Library, or restored to it, while this tab is open: every task held here that shows one says
// so at once, on an older page of its history too, without reading anything again.
import type { FilesMarked, TurnFile } from '../../shared/contract/runs'
import { closePanel } from './side-panel'
import type { UiState } from './store-types'

/** The same array when none of `files` changes, so nothing draws again. */
function marked(files: TurnFile[], deleted: (f: TurnFile) => boolean): TurnFile[] {
  if (files.every(f => deleted(f) === (f.deleted === true))) return files
  return files.map(f => {
    const { deleted: _was, ...file } = f
    return deleted(f) ? { ...file, deleted: true } : file
  })
}

function markedIn<T extends { files: TurnFile[] }>(tasks: Record<string, T>, deleted: (f: TurnFile) => boolean): Record<string, T> {
  return Object.fromEntries(Object.entries(tasks).map(([id, t]) => {
    const files = marked(t.files, deleted)
    return [id, files === t.files ? t : { ...t, files }]
  }))
}

const said = new Map<string, { deleted: boolean; at: number }>()

/** What a notice changes in the store. The side panel closes on a file that was deleted: it would still offer its Download. */
export function takeMarks(files: FilesMarked, s: UiState): Partial<UiState> {
  const ids = new Set(files.ids)
  for (const id of ids) said.set(id, { deleted: files.deleted, at: Date.now() })
  const deleted = (f: TurnFile) => (ids.has(f.fileId) ? files.deleted : f.deleted === true)
  const open = s.sidePanel.open
  return {
    history: markedIn(s.history, deleted), views: markedIn(s.views, deleted),
    ...(files.deleted && open !== null && ids.has(open.file.fileId) ? { sidePanel: closePanel(s.sidePanel), panelFull: false } : {}),
  }
}

/** A page's files, asked for at `leftAt`: a notice heard since knows better than a page that may have been read before it. */
export const filesSince = (files: TurnFile[], leftAt: number): TurnFile[] => marked(files, f => {
  const m = said.get(f.fileId)
  return m !== undefined && m.at >= leftAt ? m.deleted : f.deleted === true
})
