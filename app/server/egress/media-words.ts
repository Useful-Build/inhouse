// What the model reads about the files a connection read's media was saved as (egress/media.ts), beside that read's answer
// (egress/hub.ts `framedResult`).
import type { MediaOutcome } from './media.ts'

/** Our words beside the files a read's media was saved as (egress/media.ts). */
export const OUTSIDE_SAVED_NOTE = "Inhouse saved these pictures and videos from this answer as files in this chat. The person sees each one in the chat and in the Library. Refer to them by these names, and never give the tool's own addresses for them: those stop working within hours."
const filesWord = (n: number) => (n === 1 ? '1 file' : `${n} files`)
/** Our words about the files that weren't saved: the person is told, and never handed an address that is about to stop working. */
export const NOT_SAVED_NOTE = (n: number) => `${filesWord(n)} couldn't be saved to this chat. Say so plainly, and don't give the tool's own ${n === 1 ? 'address' : 'addresses'} for ${n === 1 ? 'it' : 'them'}: those stop working within hours.`

/** Our words about files that failed in a way another read may not: never said to be lost, nor to be saved. */
export const RETRY_NOTE = (n: number) => `${filesWord(n)} couldn't be saved this time. Read this tool again to try ${n === 1 ? 'it' : 'them'} again. If that fails too, say so plainly, and don't give the tool's own ${n === 1 ? 'address' : 'addresses'}.`
/** Our words about files past the most one answer hands on: the same read would cut them again. */
export const CUT_NOTE = (n: number) => `This answer names at least ${n} more ${n === 1 ? 'file' : 'files'} than Inhouse takes from one answer, so ${n === 1 ? "it isn't" : "they aren't"} saved, and the same read won't save ${n === 1 ? 'it' : 'them'}. If the tool can answer with fewer files at a time, read it that way. Otherwise say so plainly.`
/** Our words about files deleted from the Library since they were saved: they stay deleted, and nothing points them back. */
export const DELETED_NOTE = (n: number) => `${filesWord(n)} from this answer ${n === 1 ? 'was' : 'were'} saved before and ${n === 1 ? 'has' : 'have'} since been deleted from the Library, so Inhouse doesn't save ${n === 1 ? 'it' : 'them'} again. Don't offer ${n === 1 ? 'it' : 'them'}, and don't give the tool's own ${n === 1 ? 'address' : 'addresses'}.`

/** What the model reads about a read's saved media: the files' names (new and already held), and plainly what wasn't saved. */
export function savedWords(m: MediaOutcome): { files?: string[]; note?: string; notSaved?: string; retry?: string; more?: string; cut?: string; deleted?: string } | null {
  const files = [...m.already, ...m.saved]
  if (files.length === 0 && m.failed + m.retry + m.left + m.cut + m.deleted === 0) return null
  return {
    ...(files.length > 0 ? { files, note: OUTSIDE_SAVED_NOTE } : {}),
    ...(m.failed > 0 ? { notSaved: NOT_SAVED_NOTE(m.failed) } : {}),
    ...(m.retry > 0 ? { retry: RETRY_NOTE(m.retry) } : {}),
    ...(m.left > 0 ? { more: `${m.left} more ${m.left === 1 ? 'file' : 'files'} not saved yet. Read this tool again to save them.` } : {}),
    ...(m.cut > 0 ? { cut: CUT_NOTE(m.cut) } : {}),
    ...(m.deleted > 0 ? { deleted: DELETED_NOTE(m.deleted) } : {}),
  }
}
