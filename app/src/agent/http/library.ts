// The Library over HTTP (rows 62 to 66). Plain code, no zod (the entry's size budget, schemas.ts): the transport
// parses each answer and the write bodies are built with the contract's schema once it has loaded.
import type { LibraryFiles, LibraryPage } from '../../../shared/contract/files'
import type { LibraryFile, LibraryPlace } from '../types'
import type { Contract, Transport } from './transport'

/** The Library's places in screen order. The server sends only a file's place id. */
export const PLACES: LibraryPlace[] = [
  { id: 'chats', name: 'Tasks', icon: 'chat_bubble' },
  { id: 'routines', name: 'Routines', icon: 'event_repeat' },
  { id: 'approvals', name: 'Approvals', icon: 'task_alt' },
  { id: 'uploads', name: 'Uploaded by the team', icon: 'upload_file' },
]

/** Files per page; the client reads every page (a brand's Library is hundreds of files, not millions). */
export const LIBRARY_PAGE = 100
/** Row 63's name header (`LIBRARY_FILE_NAME_HEADER`). */
const FILE_NAME_HEADER = 'X-File-Name'
/** Row 62's header for a list without the files' text (`LIBRARY_TEXT_HEADER`): the cards read their own (TextCard.tsx). */
const NO_TEXT = { 'x-inhouse-library-text': 'none' }
/** An upload may take longer than a JSON call: a 50 MB file on a slow line. */
const UPLOAD_TIMEOUT_MS = 5 * 60_000

/** Row 64: where a file downloads from (`libraryDownloadPath`), the same path an image card's `src` uses. */
export const libraryDownloadPath = (id: string): string => `/api/library/${encodeURIComponent(id)}/download`
/** Row 172: where an HTML page or an SVG picture shows from (`libraryPreviewPath`). */
export const libraryPreviewPath = (id: string): string => `/api/library/${encodeURIComponent(id)}/preview`

/** Row 62: one page of live files (`deleted`: the deleted ones), newest first (`cursor` is the previous page's `nextCursor`). */
export function readLibraryPage(http: Transport, cursor?: string, deleted = false): Promise<LibraryPage> {
  const q = new URLSearchParams({ limit: String(LIBRARY_PAGE) })
  if (cursor !== undefined) q.set('cursor', cursor)
  if (deleted) q.set('deleted', '1')
  return http.call({ method: 'GET', path: `/api/library?${q}`, schema: 'libraryPage', headers: NO_TEXT })
}

/** Every live file (or every deleted one), page by page. */
export async function readLibrary(http: Transport, deleted = false): Promise<LibraryFile[]> {
  const out: LibraryFile[] = []
  let cursor: string | undefined
  do {
    const page = await readLibraryPage(http, cursor, deleted)
    out.push(...page.items)
    cursor = page.nextCursor ?? undefined
  } while (cursor !== undefined)
  return out
}

/**
 * The live files and the deleted ones after a read of either side: a file both sides list is on the side with the newer
 * revision (a tie goes live), so a read that arrives late, or that the other read hasn't caught up with, can't put a
 * deleted file back in the list or a restored one back in the trash. The arrays are kept as they are when nothing moves.
 */
export function reconcileSides(files: LibraryFile[], gone: Record<string, LibraryFile>): { files: LibraryFile[]; gone: Record<string, LibraryFile> } {
  const live = new Map(files.map(f => [f.id, f]))
  const newerGone = new Set<string>()
  const left = { ...gone }
  for (const [id, g] of Object.entries(gone)) {
    const l = live.get(id)
    if (!l) continue
    if (g.rev > l.rev) newerGone.add(id)
    else delete left[id]
  }
  const moved = newerGone.size > 0 || Object.keys(left).length !== Object.keys(gone).length
  return { files: newerGone.size > 0 ? files.filter(f => !newerGone.has(f.id)) : files, gone: moved ? left : gone }
}

/** Rows 65 and 66: delete or restore these files, each against the revision the client holds. */
export const postLibraryWrite = (http: Transport, k: Contract, to: 'delete' | 'restore', items: { id: string; ifRev: number }[]): Promise<LibraryFiles> =>
  http.call({ method: 'POST', path: `/api/library/${to}`, schema: 'libraryFiles', json: k.BODIES.libraryWrite.parse({ items }) })

/** Row 63: one file as the server kept it. The body is the `File` itself, so the browser streams it and declares its length. */
export const uploadLibraryFile = (http: Transport, file: File): Promise<LibraryFile> =>
  http.call({
    method: 'POST', path: '/api/library/uploads', schema: 'libraryFile',
    bytes: { data: file, type: 'application/octet-stream' }, headers: { [FILE_NAME_HEADER]: encodeURIComponent(file.name) }, timeoutMs: UPLOAD_TIMEOUT_MS,
  })
