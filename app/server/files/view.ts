// A listed file as the viewer sees it. The chat-title rule: a chat output names its chat
// (title and link) only to the chat's owner; everyone else reads "From a chat by <name>", since a title can reveal the
// conversation. A deleted chat has no link (there's nothing to open). A routine run's output links to the Routines page.
import { LibraryFileSchema } from '../../shared/contract/library.ts'
import type { LibraryFile } from '../../shared/contract/library.ts'
import { libraryDownloadPath, libraryPreviewPath } from '../../shared/contract/files.ts'
import type { Principal } from '../auth/principal.ts'
import { instantOf } from '../activity/render.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import { formatSize, kindOf } from './kinds.ts'
import type { LibraryRow } from './store.ts'

/**
 * The videos the viewer plays, by stored type, with their badge. Kept here, not in the kinds table: that table is also
 * the list of types the agent's Library search offers, and a video is not something the agent reads.
 */
const VIDEOS: Readonly<Record<string, string>> = { 'video/mp4': 'MP4', 'video/webm': 'WEBM' }

const AGENT = 'Inhouse agent'
const FORMER = 'a former member'

/** The member id of whoever views (a person), or null for a service. */
export const viewerOf = (p: Principal): string | null => (p.kind === 'person' ? p.memberId : null)

/** `preview` is the file's text preview, if any (`cut`: only its start); a deleted file (`deleted_at_ms`) never carries one, nor a picture's or a video's `src`. `small`: the picture has a small copy to draw (files/small-picture.ts). */
export function libraryFile(row: LibraryRow, viewerId: string | null, preview: { text: string; cut: boolean } | undefined, small = false): LibraryFile {
  const video = VIDEOS[row.content_type]
  const { kind, type } = video !== undefined ? { kind: 'media' as const, type: video } : kindOf(row.content_type)
  const base = {
    id: row.id, name: row.name, type, kind, size: formatSize(row.bytes), at: instantOf(row.at_ms), rev: row.rev,
    // OC 4: anyone the Library lists a file to may delete or restore it.
    canDelete: true,
    ...(row.deleted_at_ms !== null ? { deletedAt: instantOf(row.deleted_at_ms) } : {}),
    // The trash lists names and metadata only: a withdrawn output's contents never travel through row 62.
    // An SVG's picture comes from its preview (served as SVG with a script-free CSP); the download sends bytes only.
    ...(kind === 'images' && row.deleted_at_ms === null ? { src: row.content_type === 'image/svg+xml' ? libraryPreviewPath(row.id) : libraryDownloadPath(row.id), alt: '' } : {}),
    ...(small && row.deleted_at_ms === null ? { small: libraryPreviewPath(row.id) } : {}),
    // A video plays from its download: that route answers byte ranges, so the player starts and seeks without the whole file.
    ...(video !== undefined && row.deleted_at_ms === null ? { src: libraryDownloadPath(row.id), media: 'video' as const } : {}),
    // An HTML page shows in the viewer's sandboxed frame.
    ...(row.content_type === 'text/html' && row.deleted_at_ms === null ? { frame: libraryPreviewPath(row.id) } : {}),
    ...(preview !== undefined && row.deleted_at_ms === null ? { text: preview.text, ...(preview.cut ? { textCut: true } : {}) } : {}),
  }
  if (row.source === 'upload') {
    const by = row.person_name ?? FORMER
    return LibraryFileSchema.parse({ ...base, place: 'uploads', from: `Uploaded by ${by}`, by, madeByAgent: false })
  }
  if (row.owner_id === SYSTEM_MEMBER_ID) {
    return LibraryFileSchema.parse({ ...base, place: 'routines', from: 'From a routine', link: { to: 'routines' }, by: AGENT, madeByAgent: true })
  }
  const own = viewerId !== null && viewerId === row.owner_id
  const from = own ? `Task: ${row.chat_title ?? ''}` : `From a task by ${row.person_name ?? FORMER}`
  const link = own && row.chat_deleted === 0 && row.chat_id !== null ? { link: { to: 'chat' as const, id: row.chat_id } } : {}
  return LibraryFileSchema.parse({ ...base, place: 'chats', from, ...link, by: AGENT, madeByAgent: true })
}
