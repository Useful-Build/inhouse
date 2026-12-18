// Delete from chat: `library_delete`. The agent names Library files and the person's click deletes them: the request is
// a question with two options, Delete and Keep, shown in the chat as a card listing the files (their real names, types
// and sizes). Like a connect card it is made when the runner defers the lone call (ask.ts), and the call that runs
// again on the resume acts on the stored answer (mcp/tools/library/index.ts).
//
// What the card holds, fail-closed:
//  - every id is a live Library file when the card is made (the Library page's own list, files/store.ts: never a chat's
//    attachment, a deleted file or an unknown id). One that isn't makes no card at all;
//  - the files as found then, each with the revision it was at. The yes deletes those files at those revisions through
//    the Library's own soft delete, all or none, so a file someone deleted, restored or replaced after the card was
//    shown stops the whole delete;
//  - never a routine's run: nobody is in that chat to have asked, so it makes no card and the tool refuses.
import { z } from 'zod'
import { FileIdSchema } from '../../shared/contract/chat-ids.ts'
import { LIBRARY_DELETE_MAX, LibraryDeleteCardSchema } from '../../shared/contract/questions.ts'
import type { LibraryDeleteCard } from '../../shared/contract/questions.ts'
import { formatSize, kindOf } from '../files/kinds.ts'
import type { LibraryStore } from '../files/store.ts'

export { LIBRARY_DELETE as DELETE, LIBRARY_DELETE_OPTIONS as DELETE_OPTIONS, LIBRARY_KEEP as KEEP, libraryDeleteQuestion as deleteQuestion } from '../../shared/library-delete-card.ts'

/** The tool as the runner and the BrandAgent name it. */
export const LIBRARY_DELETE_TOOL = 'mcp__inhouse__library_delete'

/** The tool's input: the files to delete, by the ids `library_search` returned, no id twice. */
export const LibraryDeleteInputSchema = z.object({
  file_ids: z.array(FileIdSchema).min(1).max(LIBRARY_DELETE_MAX)
    .refine(ids => new Set(ids).size === ids.length, { message: 'A file_id is listed twice' })
    .describe(`The \`file_id\` of each file to delete, as library_search returned it: 1 to ${LIBRARY_DELETE_MAX}, each once. Every one must be a file in the Library now.`),
}).strict()

/** The card as stored: what the person is shown, and for each file the revision their yes deletes it at. */
export const StoredDeleteSchema = z.object({
  files: z.array(LibraryDeleteCardSchema.shape.files.element.extend({ rev: z.number().int().min(1) }).strict()).min(1).max(LIBRARY_DELETE_MAX),
}).strict()
export type StoredDelete = z.infer<typeof StoredDeleteSchema>

/** What the person is shown of a stored card: the files, without their revisions. */
export const shownDelete = (d: StoredDelete): LibraryDeleteCard => ({ files: d.files.map(({ id, name, type, size }) => ({ id, name, type, size })) })

/**
 * The card these ids make, in the order given, or the ids that aren't live Library files (deleted, a chat's attachment
 * or unknown: the Library tells none of them apart, as its routes don't).
 */
export async function deleteCardOf(library: Pick<LibraryStore, 'byIds'>, fileIds: readonly string[]): Promise<{ ok: StoredDelete } | { missing: string[] }> {
  const found = await library.byIds(fileIds)
  const missing = fileIds.filter(id => found.get(id)?.deleted_at_ms !== null)
  if (missing.length > 0) return { missing }
  return {
    ok: {
      files: fileIds.map(id => {
        const r = found.get(id)!
        return { id: r.id, name: r.name, type: kindOf(r.content_type).type, size: formatSize(r.bytes), rev: r.rev }
      }),
    },
  }
}
