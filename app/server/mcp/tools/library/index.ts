// The Library tools: `library_search` finds files in the brand's Library, `library_get` copies
// one into this chat's `inputs/`, where the agent reads it like an attachment, and `library_delete` deletes the files
// the person confirmed on its card.
//
// Who sees what: exactly the Library page's list (server/files/store.ts: a chat's current saved output or a saved team
// upload, not deleted), through the store's own `find` and `live`, never a rule of this file's. That list is the team's,
// so a member, an admin and a routine run (the system member) see the same files, and none of them sees a chat's
// attachments (one person's own) or a transcript: those aren't Library files, so their ids answer `not_found` like an
// unknown one. A routine run therefore only ever reaches team files.
//
// The copy is an attachment in every way after it: files-io/library-copy.ts reserves a `pending` input row of the run's
// chat in one guarded insert (the chat live, the source still listed at the revision checked here, no copy of the same
// file being made or kept, the chat within its file count and the bytes a run can bring in), streams the bytes under
// route 39's name and type rules, and publishes the row only while all of that still holds. The runner brings it into
// the work folder through the egress's files route, which captures a text file for the fetch leak check (with the
// per-file filter past 5,000 tokens) before its bytes go back, exactly as for an attachment.
//
// A delete never happens in the call that asks for it. The card is made when the runner defers the lone call
// (server/questions/ask.ts, library-delete.ts); this handler only reads the card by the call's id in its own chat and,
// once the chat's person has answered Delete, deletes the card's files (never the call's own list) at the revisions the
// card stored, as that person, through the Library's own soft delete: all of them or none. A call with no card says
// why and deletes nothing.
import { z } from 'zod'
import { isTextLikeContentType } from '../../../../shared/taint/index.ts'
import { FileIdSchema } from '../../../../shared/contract/chat-ids.ts'
import { LIBRARY_DATA_TEXT } from '../../../../shared/files/names.ts'
import { MARKUP_TYPES } from '../../../../shared/files/safe-markup.ts'
import { inputName } from '../../../api/attachments.ts'
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { FILE_CAPS, TEXT_READ_MAX_BYTES, typeAllowed } from '../../../files-io/caps.ts'
import { copyIntoChat } from '../../../files-io/library-copy.ts'
import { KINDS, formatSize, kindOf } from '../../../files/kinds.ts'
import { FIND_SCAN_MAX, libraryStore } from '../../../files/store.ts'
import type { LibraryRow } from '../../../files/store.ts'
import { DELETE, KEEP, LibraryDeleteInputSchema, deleteCardOf } from '../../../questions/library-delete.ts'
import type { StoredDelete } from '../../../questions/library-delete.ts'
import { questionStore } from '../../../questions/store.ts'
import { libraryDeleteOf } from '../../../questions/types.ts'
import { answer, refusal, tool, withMarkedFiles } from '../../server/tool.ts'
import type { InhouseToolName, ToolDeps, ToolHandler, ToolResult, ToolScope } from '../../server/tool.ts'

/** What to do when a search finds nothing: try once more, then say so, never guess the file. */
export const NO_LIBRARY_MATCH_TEXT = "Try fewer or other words; if it still isn't there, tell the person (in a routine, say it's missing) and don't guess what it holds."

/** What `library_delete` says when its call got no card, or its card's files can't be deleted as shown: nothing was deleted, and what to do. */
export const DELETE_TEXTS = {
  notInRoutine: "Nothing was deleted: Library files are deleted only when a person asks in their own chat and confirms the list, never from a routine. Say in your summary which files you'd delete and why, so a person can.",
  notShown:
    'Nothing was deleted and no card was shown: the person is asked only when library_delete is the only tool call in your reply. '
    + 'Call it again on its own, with no other tool call beside it and nothing after it. The turn then waits, and their choice comes back as this call\'s result.',
  otherFiles: 'Nothing was deleted: this call names other files than the card the person answered. Call library_delete again on its own with the files to delete, so they see that list.',
  otherPerson: "Nothing was deleted: the card wasn't answered by the person this chat belongs to. Tell them, and don't ask again unless they bring it up.",
  changed:
    'Nothing was deleted: a file on the card changed after the person saw it (someone deleted, restored or replaced it). Find the files again with '
    + 'library_search and, if the person still wants them gone, call library_delete again on its own so they see the list as it is now.',
  kept: "The person chose Keep, so nothing was deleted. Don't ask again unless they bring it up.",
  expired: 'Nobody answered the card within 7 days, so it was closed and nothing was deleted.',
  closed: 'The card was withdrawn before anyone answered it, so nothing was deleted.',
  notYet: "The card has no answer yet, so nothing was deleted. Don't call library_delete again: end your reply and say you're waiting for the person to choose Delete or Keep.",
} as const

/** The most files one search returns. */
export const LIBRARY_SEARCH_MAX = 25
/** The most words of a query that count (the rest are left out). */
const MAX_WORDS = 8

/** The type badges the Library shows (PDF, CSV, PNG ...), each with its stored types. */
const BADGES = Object.entries(KINDS).reduce<Record<string, string[]>>((out, [contentType, k]) => {
  ;(out[k.type] ??= []).push(contentType)
  return out
}, {})
const BADGE_NAMES = Object.keys(BADGES) as [string, ...string[]]
const KIND_NAMES = ['images', 'documents', 'code', 'media'] as const

export { LIBRARY_DATA_TEXT }

const stores = (deps: ToolDeps) => {
  // The egress always passes the files bucket; a server built without it is a wiring bug, never a quiet refusal.
  if (!deps.bucket) throw new Error('library tools: no files bucket in the MCP deps')
  return { library: libraryStore({ db: deps.db, bucket: deps.bucket }), bucket: deps.bucket }
}

/** Where a listed file came from, from the asker's side: never a chat's title; a channel task names its maker. */
function origin(row: LibraryRow, scope: ToolScope): { place: 'uploads' | 'chats' | 'routines'; yours: boolean; words: string; madeBy: string } {
  if (row.source === 'upload') {
    const yours = row.created_by === scope.memberId && scope.memberId !== SYSTEM_MEMBER_ID
    const madeBy = row.person_name ?? 'a former member'
    return { place: 'uploads', yours, madeBy, words: scope.othersRead === true ? `uploaded by ${madeBy}` : yours ? 'uploaded by you' : 'uploaded by the team' }
  }
  if (row.owner_id === SYSTEM_MEMBER_ID) return { place: 'routines', yours: false, words: 'made by a routine', madeBy: 'a routine' }
  const yours = row.owner_id === scope.memberId
  const madeBy = row.person_name ?? 'a former member'
  return {
    place: 'chats', yours, madeBy,
    words: scope.othersRead === true ? `made by the agent in ${madeBy}’s chat` : yours ? 'made by the agent in one of your chats' : "made by the agent in a teammate's chat",
  }
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** What a delete card's call returns once the person chose Delete: the card's files deleted, all or none. */
async function deleteConfirmed(card: StoredDelete, questionId: string, scope: ToolScope, deps: ToolDeps): Promise<ToolResult> {
  const library = stores(deps).library
  const out = await library.delete(card.files.map(f => ({ id: f.id, ifRev: f.rev })), { actorId: scope.memberId, requestId: scope.requestId, nowMs: scope.nowMs })
  // The same call run again after its delete landed (a resume that was retried) finds every file deleted at the next
  // revision, by this person: that is this delete, done. Any other difference is a file someone changed (a teammate who
  // deleted them all first included: this person's yes deleted nothing), and nothing was deleted here.
  const done = 'ok' in out
    || ('conflict' in out && card.files.every(f => out.conflict.some(r => r.id === f.id && r.deleted_at_ms !== null && r.rev === f.rev + 1))
      && (await library.deletedBy(card.files.map(f => f.id), scope.memberId)).size === card.files.length)
  if (!done) return refusal('changed', DELETE_TEXTS.changed)
  const n = card.files.length
  return withMarkedFiles(answer(
    `Deleted ${n} Library ${n === 1 ? 'file' : 'files'}, as the person confirmed: ${card.files.map(f => JSON.stringify(f.name)).join(', ')}. ${LIBRARY_DATA_TEXT}`,
    { question_id: questionId, answer: DELETE, deleted: card.files.map(f => ({ file_id: f.id, name: f.name, type: f.type, size: f.size })) },
  ), { ids: card.files.map(f => f.id), deleted: true })
}

/** The Library area's handlers (composed in ../index.ts). */
export const handlers: Partial<Record<InhouseToolName, ToolHandler>> = {
  library_search: tool({
    input: z.object({
      query: z.string().trim().max(200).optional().describe('Words from the file\'s name, like "price list" or "logo". Every word must be in the name (any case, any language). Leave it out to list the newest files.'),
      type: z.enum(BADGE_NAMES).optional().describe('Only files of this type, as the Library shows it (CSV, PDF, PNG ...).'),
      kind: z.enum(KIND_NAMES).optional().describe('Only images, documents, code files or media (videos).'),
      limit: z.number().int().min(1).max(LIBRARY_SEARCH_MAX).default(10).describe(`At most this many files, newest first (1 to ${LIBRARY_SEARCH_MAX}).`),
    }).strict(),
    async call({ query, type, kind, limit }, scope, deps) {
      const words = (query ?? '').split(/[^\p{L}\p{N}]+/u).filter(w => w !== '').slice(0, MAX_WORDS)
      let types: string[] | null = type === undefined ? null : BADGES[type]!
      if (kind !== undefined) {
        const ofKind = Object.entries(KINDS).filter(([, k]) => k.kind === kind).map(([t]) => t)
        types = types === null ? ofKind : types.filter(t => ofKind.includes(t))
      }
      const { rows, capped } = types !== null && types.length === 0 ? { rows: [], capped: false } : await stores(deps).library.find({ words, types, limit })
      // A word search reads only the newest files; when it stopped there, the answer says so (an older file may match).
      const scanNote = capped ? ` Searched the newest ${FIND_SCAN_MAX.toLocaleString('en-US')} files.` : ''
      if (rows.length === 0) {
        return answer(`No Library file matches${words.length > 0 ? ` "${words.join(' ')}"` : ''}${type ? ` of type ${type}` : ''}${kind ? ` among ${kind}` : ''}.${scanNote} ${NO_LIBRARY_MATCH_TEXT}`, { files: [] })
      }
      const files = rows.map(r => {
        const { type: badge, kind: k } = kindOf(r.content_type)
        const o = origin(r, scope)
        return { file_id: r.id, name: r.name, type: badge, kind: k, bytes: r.bytes, size: formatSize(r.bytes), at: new Date(r.at_ms).toISOString(), place: o.place, yours: o.yours, ...(scope.othersRead === true ? { made_by: o.madeBy } : {}) }
      })
      const lines = rows.map((r, i) => `- ${JSON.stringify(r.name)} (file_id: ${r.id}, ${files[i]!.type}, ${files[i]!.size}, ${origin(r, scope).words}, ${day(r.at_ms)})`)
      return answer(
        `${files.length} Library ${files.length === 1 ? 'file' : 'files'}, newest first. Bring one into inputs/ with library_get and its file_id.${scanNote} ${LIBRARY_DATA_TEXT}\n${lines.join('\n')}`,
        { files },
      )
    },
  }),

  library_get: tool({
    input: z.object({
      file_id: FileIdSchema.describe('The `file_id` library_search returned.'),
    }).strict(),
    async call({ file_id }, scope, deps) {
      const { library, bucket } = stores(deps)
      const row = await library.live(file_id)
      if (!row) return refusal('not_found', `No Library file you can see has file_id "${file_id}" (it may have been deleted). Find it again with library_search; if it's gone, tell the person.`)
      const named = JSON.stringify(row.name)
      const refuse = (code: string, words: string) => refusal(code, `${words} ${LIBRARY_DATA_TEXT}`)
      if (!typeAllowed(row.content_type)) return refuse('type_not_allowed', `${named} is a type that can't be brought into a chat. Tell the person.`)
      // A text file is kept only up to what the leak check reads whole; any other up to the file cap (route 39's rule).
      const text = isTextLikeContentType(row.content_type)
      const limit = text ? TEXT_READ_MAX_BYTES : FILE_CAPS.maxFileBytes
      if (row.bytes > limit) return refuse('too_large', `${named} is ${formatSize(row.bytes)}, over the ${formatSize(limit)} a chat ${text ? 'text ' : ''}file may be. Tell the person.`)
      const name = inputName(row.name)
      if (name === null) return refuse('bad_name', `${named} has a name a chat file can't have. Ask the person to attach it instead.`)
      const out = await copyIntoChat(
        { db: deps.db, bucket, read: () => library.readObject(row) },
        { chatId: scope.chatId, name, source: row, createdBy: scope.memberId, nowMs: scope.nowMs },
      )
      if ('refused' in out) {
        // An HTML or SVG row whose bytes no save made safe: the copy refuses it rather than change it under its hash.
        if (out.refused === 'type_not_allowed' && MARKUP_TYPES.includes(row.content_type)) {
          return refuse('type_not_allowed', `${named} isn't in the safe form a chat copy needs. Ask the person to save it to the Library again, then find it with library_search and call library_get on it.`)
        }
        switch (out.refused) {
          case 'chat_gone': return refusal('chat_gone', 'This chat was deleted, so no file can be added to it.')
          case 'chat_full': return refusal('chat_full', 'This chat already holds as many files as a run can bring in. Tell the person.')
          case 'in_progress': return refuse('in_progress', `${named} is being brought into this chat by another library_get call. Call library_get once more after that call's answer.`)
          case 'not_found': return refuse('not_found', `${named} was deleted or changed while it was being copied, or can't be read right now. Find it again with library_search; if it's gone, tell the person.`)
          default: return refuse(out.refused, `${named} couldn't be brought into this chat (${out.refused.replaceAll('_', ' ')}). Tell the person.`)
        }
      }
      const said = `${JSON.stringify(name)} is in ${JSON.stringify(out.path)} (${kindOf(out.contentType).type}, ${formatSize(out.bytes)}). Read it there like an attachment. ${LIBRARY_DATA_TEXT}`
      return answer(said, { file_id, path: out.path, name, type: kindOf(out.contentType).type, bytes: out.bytes })
    },
  }),

  library_delete: tool({
    input: LibraryDeleteInputSchema,
    async call({ file_ids }, scope, deps) {
      if (scope.memberId === SYSTEM_MEMBER_ID) return refusal('not_in_routine', DELETE_TEXTS.notInRoutine)
      const row = scope.toolUseId === undefined ? null : await questionStore({ db: deps.db }).byToolUse(scope.chatId, scope.toolUseId)
      const card = row === null ? null : libraryDeleteOf(row)
      if (row === null || card === null) {
        // No card: an id that isn't a live Library file is named, so the next call can leave it out; else the call wasn't alone.
        const found = await deleteCardOf(stores(deps).library, file_ids)
        if ('missing' in found) {
          return refusal('not_found', `Nothing was deleted and no card was shown: ${found.missing.map(id => `"${id}"`).join(', ')} ${found.missing.length === 1 ? "isn't a file" : "aren't files"} in the Library now (deleted already, or never a Library file). Find the files again with library_search and call library_delete with only file_ids it returned.`)
        }
        return refusal('not_shown', DELETE_TEXTS.notShown)
      }
      // The person's answer is for the card's files: a call that comes back naming others deletes nothing.
      if (card.files.map(f => f.id).join() !== file_ids.join()) return refusal('other_files', DELETE_TEXTS.otherFiles)
      // Only an answer its turn still waited for counts: a card that expired or was withdrawn deletes nothing, whatever it holds.
      if (row.state === 'expired') return refusal('question_expired', DELETE_TEXTS.expired)
      if (row.state === 'closed') return refusal('question_closed', DELETE_TEXTS.closed)
      if (row.state !== 'answered') return refusal('not_answered', DELETE_TEXTS.notYet)
      if (row.answer === KEEP) return answer(DELETE_TEXTS.kept, { question_id: row.id, answer: KEEP, deleted: [] })
      if (row.answer !== DELETE) throw new Error('library_delete: a card answered with neither of its options')
      // Deleted as the person who said yes, and only when that is the chat's own person (the card is asked of nobody else).
      if (row.answered_by !== scope.memberId) return refusal('other_person', DELETE_TEXTS.otherPerson)
      // Last, right before the write: a Stop or a Cancel since the person's Delete wins over it.
      if (deps.answerStands === undefined) throw new Error('library_delete: no word on the answer in the MCP deps')
      if (!(await deps.answerStands(scope, row.id))) {
        // An earlier run of this call may have deleted them as the Stop landed.
        const now = await deleteCardOf(stores(deps).library, file_ids)
        const gone = 'missing' in now && now.missing.length === file_ids.length
        return refusal('stopped', `This call deleted nothing: the task was stopped or cancelled after the card was answered.${gone ? ' The files on the card were already deleted.' : ''}`)
      }
      return deleteConfirmed(card, row.id, scope, deps)
    },
  }),
}
