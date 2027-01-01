// The Library's routes: rows 62 to 66. All `baseline`; the matrix and the request path decide
// who reaches a route (members and Admins). Every person check
// is on the object: each id resolves to a listed file first (server/files/store.ts), and anything else answers 404,
// never 403, so ids can't be probed; a batch with one such id changes nothing.
import { FileIdSchema } from '../../shared/contract/chat-ids.ts'
import { LIBRARY_FILE_NAME_HEADER, LIBRARY_SHA256_HEADER, LIBRARY_TEXT_HEADER, LibraryFilesSchema, LibraryPageSchema, LibraryQuerySchema, LibraryWriteSchema } from '../../shared/contract/files.ts'
import type { LibraryFiles, LibraryWrite } from '../../shared/contract/files.ts'
import { decodeCursor, encodeCursor, readBody, readQuery, storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { servedType } from '../files-io/caps.ts'
import { attachmentDisposition, libraryDownloadName, uploadName } from '../files/names.ts'
import { SMALL_PICTURE_TYPE, hasSmallPicture } from '../files/small-picture.ts'
import type { LibraryRow, OwnReader, WriteOutcome } from '../files/store.ts'
import { libraryFile, viewerOf } from '../files/view.ts'
import { previewHtml } from '../../shared/files/safe-markup.ts'
import { FILE_RESPONSE_HEADERS, HTML_PREVIEW_HEADERS, SVG_PREVIEW_HEADERS, apiError, apiJson, markedFiles } from '../http.ts'
import { fileResponse } from '../files-io/range.ts'

const KEY = /^(\d{1,16})\.(f_[A-Za-z0-9_-]{22})$/
const SHA256 = /^[0-9a-f]{64}$/
async function view(c: ApiCtx, rows: readonly LibraryRow[], text = true): Promise<LibraryFiles['items']> {
  const library = storesOf(c).library
  const viewer = viewerOf(c.principal)
  // A deleted file gets no preview: its bytes aren't read at all.
  return Promise.all(rows.map(async r => libraryFile(r, viewer, text && r.deleted_at_ms === null ? await library.textPreview(r) : undefined, library.hasSmallPicture(r))))
}

/** Row 62, `GET /api/library?cursor&limit&deleted`: a page of listed files, newest first (deleted ones: last deleted first), without their text when `LIBRARY_TEXT_HEADER` says `none`. */
export async function listLibrary(c: ApiCtx): Promise<Response> {
  const q = readQuery(c.request, LibraryQuerySchema)
  if ('error' in q) return q.error
  let before: { atMs: number; id: string } | null = null
  if (q.ok.cursor !== undefined) {
    const m = KEY.exec(decodeCursor(q.ok.cursor) ?? '')
    if (!m) return apiError('invalid')
    before = { atMs: Number(m[1]), id: m[2] }
  }
  const { rows, last } = await storesOf(c).library.page({ deleted: q.ok.deleted === '1', limit: q.ok.limit, before })
  const text = c.request.headers.get(LIBRARY_TEXT_HEADER) !== 'none'
  return apiJson(LibraryPageSchema.parse({ items: await view(c, rows, text), nextCursor: last === null ? null : encodeCursor(`${last.atMs}.${last.id}`) }))
}

/** Row 63, `POST /api/library/uploads` (the bytes, `X-File-Name`, optional `x-inhouse-sha256`): the file as kept, 201. */
export async function uploadLibraryFile(c: ApiCtx): Promise<Response> {
  const at = writer(c)
  const name = uploadName(c.request.headers.get(LIBRARY_FILE_NAME_HEADER))
  if (name === null) return apiError('invalid', { reason: 'bad_name' })
  const claimed = c.request.headers.get(LIBRARY_SHA256_HEADER)
  if (claimed !== null && !SHA256.test(claimed)) return apiError('invalid', { reason: 'hash' })
  // An empty file is refused before anything is written (the audit line counts 1 byte or more).
  if (c.request.headers.get('content-length') === '0') return apiError('invalid', { reason: 'empty' })
  const saved = await storesOf(c).library.upload({ name, request: c.request, sha256: claimed ?? undefined, at })
  if ('refused' in saved) return apiError('invalid', { reason: saved.refused })
  const [file] = await view(c, [saved.ok])
  return apiJson(file, 201)
}

/**
 * Who asks for one file by its id, for the files the list leaves out (files/store.ts `OwnReader`): a chat shows its own
 * pictures, videos and pages through these two routes, so the person whose chat made a file still opens it here.
 */
const readerOf = (c: ApiCtx): OwnReader | undefined => (c.principal.kind === 'person' ? { person: c.principal.memberId } : undefined)

/**
 * Row 64, `GET /api/library/:id/download`: the bytes, always as an attachment, `nosniff` (also the site headers),
 * `default-src 'none'; sandbox` and `private, no-store` (`FILE_RESPONSE_HEADERS`, as route 41; `keepPhotoHeaders` keeps
 * them through the API's wrap), the stored type or `application/octet-stream`. One byte range of it when asked
 * (`fileResponse`), which is how the viewer's video plays and seeks. A deleted file is 404.
 */
export async function downloadLibraryFile(c: ApiCtx): Promise<Response> {
  const id = FileIdSchema.safeParse(c.params.id)
  if (!id.success) return apiError('not_found')
  const library = storesOf(c).library
  const row = await library.live(id.data, readerOf(c))
  if (!row) return apiError('not_found')
  const file = { size: row.bytes, sha256: row.sha256, contentType: servedType(row.content_type), disposition: attachmentDisposition(libraryDownloadName(row.name, row.content_type)) }
  return (await fileResponse(c.request, file, async range => (await library.readObject(row, range))?.body ?? null)) ?? apiError('not_found')
}

/**
 * The types route 172 shows: the type it shows each as, its headers, and how the viewer loads it (`Sec-Fetch-Dest`):
 * an HTML page in its sandboxed frame (Previews.tsx `PageFrame`), an SVG as a picture (`<img>` in the viewer and the
 * list). `empty` is a script's fetch, which shows nothing.
 */
const PREVIEWS: Readonly<Record<string, { type: string; headers: Readonly<Record<string, string>>; dests: readonly string[] }>> = {
  'text/html': { type: 'text/html; charset=utf-8', headers: HTML_PREVIEW_HEADERS, dests: ['iframe', 'empty'] },
  'image/svg+xml': { type: 'image/svg+xml', headers: SVG_PREVIEW_HEADERS, dests: ['image', 'empty'] },
}

/** The pictures a card or a row draws small, loaded as a picture (`<img>`) or by a script's fetch. */
const SMALL_PICTURE_DESTS: readonly string[] = ['image', 'empty']

/**
 * Row 172, `GET /api/library/:id/preview`: an HTML or SVG file's stored (safe) text, to show, with the same
 * object rules as the download (row 64). HTML shows under the preview's stamp (`previewHtml`: PAGE_CSP, browser storage in
 * memory, links to a new tab) with the same policy as a header, its `sandbox` (PAGE_SANDBOX) and
 * `frame-ancestors 'self'`, SVG a script-free one; both `nosniff`, `private, no-store` and same-origin only. Any other
 * type, a deleted file or an unknown id is 404, and so is a load the viewer never makes (`Sec-Fetch-Dest` present and
 * not the type's own): a page opened as its own tab has no frame or sandbox attribute around it to stop it sending
 * itself elsewhere, and would show under the brand's address. A request without the header (not a browser) is served.
 * A PNG or JPEG in the small copies' size range answers its small copy, or the original when there's none to give.
 */
export async function previewLibraryFile(c: ApiCtx): Promise<Response> {
  const id = FileIdSchema.safeParse(c.params.id)
  if (!id.success) return apiError('not_found')
  const library = storesOf(c).library
  const reader = readerOf(c)
  const row = await library.byId(id.data, reader)
  const dest = c.request.headers.get('sec-fetch-dest')
  if (row && row.deleted_at_ms === null && hasSmallPicture(row)) {
    if (dest !== null && !SMALL_PICTURE_DESTS.includes(dest)) return apiError('not_found')
    const small = await library.smallPicture(row, reader)
    if (!small) return downloadLibraryFile(c)
    return new Response(small.body, { status: 200, headers: { 'Content-Type': SMALL_PICTURE_TYPE, 'Content-Length': String(small.size), 'X-Content-Type-Options': 'nosniff', ...FILE_RESPONSE_HEADERS } })
  }
  const preview = row ? PREVIEWS[row.content_type] : undefined
  if (!row || row.deleted_at_ms !== null || !preview) return apiError('not_found')
  if (dest !== null && !preview.dests.includes(dest)) return apiError('not_found')
  const o = await library.readObject(row)
  if (!o) return apiError('not_found')
  // A page shows under the preview's stamp (its policy, storage and link rules) in place of the one it was saved with.
  const page = row.content_type === 'text/html' ? new TextEncoder().encode(previewHtml(new TextDecoder().decode(await new Response(o.body).arrayBuffer()))) : null
  return new Response(page ?? o.body, {
    status: 200,
    headers: { 'Content-Type': preview.type, 'Content-Length': String(page?.length ?? o.size), 'X-Content-Type-Options': 'nosniff', ...preview.headers },
  })
}

async function answer(c: ApiCtx, out: WriteOutcome, deleted: boolean): Promise<Response> {
  if ('not_found' in out) return apiError('not_found')
  if ('conflict' in out) return apiError('conflict', { current: LibraryFilesSchema.parse({ items: await view(c, out.conflict) }) })
  return markedFiles(apiJson(LibraryFilesSchema.parse({ items: await view(c, out.ok) })), { ids: out.ok.map(f => f.id), deleted })
}

const write = (to: 'delete' | 'restore') => async (c: ApiCtx): Promise<Response> => {
  const body = await readBody(c.request, LibraryWriteSchema)
  if ('error' in body) return body.error
  const items: LibraryWrite['items'] = body.ok.items
  const library = storesOf(c).library
  return answer(c, await library[to](items, writer(c)), to === 'delete')
}

/** Row 65, `POST /api/library/delete` `{ items: [{ id, ifRev }] }`: a soft delete (a mark) of 1 to 100 listed files. */
export const deleteLibraryFiles = write('delete')
/** Row 66, `POST /api/library/restore` `{ items: [{ id, ifRev }] }`: undo a delete. */
export const restoreLibraryFiles = write('restore')
