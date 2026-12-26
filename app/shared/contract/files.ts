// The Library's routes: rows 62 to 66. What a file is (`LibraryFile`) is in ./library.ts;
// this file holds the requests and responses around it.
import { z } from 'zod'
import { FileIdSchema } from './chat-ids.ts'
import { LibraryFileSchema } from './library.ts'
import { PageRequestSchema, pageOf } from './paging.ts'

/** Route 62, `GET /api/library?cursor&limit&deleted`: newest first, 50 a page; `deleted=1` lists the deleted files only, last deleted first. */
export const LibraryQuerySchema = PageRequestSchema.extend({ deleted: z.enum(['0', '1']).optional() }).strict()
/**
 * Route 62: `none` in this header leaves the files' text (`text`, `textCut`) out of the list, for a client whose cards
 * read their own through the download. A header, not a query: the query is strict, so a Worker from before this would
 * answer 400 to a new parameter, while it ignores a header and sends the text. Without it the list carries the text.
 */
export const LIBRARY_TEXT_HEADER = 'x-inhouse-library-text'
export const LibraryPageSchema = pageOf(LibraryFileSchema)
export type LibraryPage = z.infer<typeof LibraryPageSchema>

/** Route 63, `POST /api/library/uploads`: the bytes, the name percent-encoded (UTF-8) in this header. */
export const LIBRARY_FILE_NAME_HEADER = 'X-File-Name'
/** Route 63: the bytes' SHA-256 (64 lowercase hex), optional; a mismatch refuses the upload. */
export const LIBRARY_SHA256_HEADER = 'x-inhouse-sha256'

/** Route 64, `GET /api/library/:id/download`: the only path a Library file's bytes take (an image card's `src` too). */
export const libraryDownloadPath = (id: string): string => `/api/library/${encodeURIComponent(id)}/download`

/**
 * Route 172, `GET /api/library/:id/preview` an HTML or SVG file's safe text, served to be shown, never as a
 * download: HTML only inside the viewer's sandboxed frame, under the preview's policy and sandbox (PAGE_CSP, PAGE_SANDBOX in
 * shared/files/safe-markup.ts: no network calls, scripts and styles only from the listed CDNs), SVG as a picture. For a
 * photo it's the small copy a card or a row draws (`small`). Every other type is 404 there.
 */
export const libraryPreviewPath = (id: string): string => `/api/library/${encodeURIComponent(id)}/preview`

/** Routes 65 and 66, `POST /api/library/delete` and `/restore`: 1 to 100 files, each with its last `rev`, no id twice. */
export const LibraryWriteSchema = z.object({
  items: z.array(z.object({ id: FileIdSchema, ifRev: z.number().int().min(1) }).strict()).min(1).max(100)
    .refine(items => new Set(items.map(i => i.id)).size === items.length, { message: 'an id is listed twice' }),
}).strict()
export type LibraryWrite = z.infer<typeof LibraryWriteSchema>

/** Routes 65 and 66: the files as they are after the write. A `conflict` carries the same shape as its `current`. */
export const LibraryFilesSchema = z.object({ items: z.array(LibraryFileSchema) })
export type LibraryFiles = z.infer<typeof LibraryFilesSchema>
