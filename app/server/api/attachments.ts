// Chat files: routes 39 to 41.
// - 39 uploads an attachment to the caller's own chat (another person's is 404, before `requireObject`).
// - 40 lists a chat's current files: the owner's own chat only (an Admin's too; another person's is 404).
// - 174 downloads a saved deck's PDF preview, to the people route 41 or the Library serves the deck to, the same way.
// - 41 downloads one: an output to any person on the brand (outputs are the team's), an input to its chat's owner
//   only. Always as an attachment, `nosniff` (the site headers), `default-src 'none'; sandbox` and
//   `private, no-store` (`FILE_RESPONSE_HEADERS`, which `keepPhotoHeaders` keeps), the stored type (HTML and SVG as
//   `application/octet-stream`, `servedType`).
import { ChatFileItemSchema, FILE_NAME_HEADER } from '../../shared/contract/attachments.ts'
import type { ChatFileItem, ChatFiles } from '../../shared/contract/attachments.ts'
import { ChatIdSchema, FileIdSchema } from '../../shared/contract/chat-ids.ts'
import { badFileName, rewriteHash } from '../../shared/files/names.ts'
import { storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { downloadName, servedType, typeKept } from '../files-io/caps.ts'
import { fileResponse } from '../files-io/range.ts'
import type { StoredFile } from '../files-io/store.ts'
import { FILE_RESPONSE_HEADERS, apiError, apiJson } from '../http.ts'
import type { Handler } from '../routes.ts'
import { PREVIEW_TYPE } from '../../shared/files/preview.ts'

const item = (f: StoredFile): ChatFileItem =>
  ChatFileItemSchema.parse({ fileId: f.id, kind: f.kind, path: f.path, name: f.name, bytes: f.bytes, contentType: f.contentType, atMs: f.createdAtMs })

/**
 * The decoded `X-File-Name` with each `#` put as `No.` (the stored name: "Invoice #1042.pdf" is kept as "Invoice No.
 * 1042.pdf", and the answer says so), or null when it isn't one segment of 1 to 200 characters the files route can carry.
 */
function fileName(header: string | null): string | null {
  if (header === null) return null
  let name: string
  try {
    name = decodeURIComponent(header)
  } catch {
    return null
  }
  return inputName(name)
}

/**
 * A name as an attachment keeps it (each `#` put as `No.`), or null when it isn't one segment of 1 to 200 characters the
 * files route can carry. Route 39's rule; `library_get` names a Library file's copy with it too.
 */
export function inputName(raw: string): string | null {
  const name = rewriteHash(raw)
  if (name.length < 1 || name.length > 200 || name.includes('/')) return null
  // As it will be stored: `inputs/<fileId>-<name>`, so the segment's 255-byte limit counts the id too.
  if (badFileName(name) || badFileName(`inputs/f_${'x'.repeat(22)}-${name}`)) return null
  return name
}

/** Route 39, `POST /api/chats/:id/attachments` (the bytes, `X-File-Name`): the attachment as kept. */
export const uploadAttachment: Handler = async c => {
  const a: ApiCtx = c
  const chatId = ChatIdSchema.safeParse(a.params.id)
  if (!chatId.success) return apiError('not_found')
  const at = writer(a)
  const stores = storesOf(a)
  // Prefilter by owner: another person's chat is 404, then the owner rule with the owner found.
  const owner = await stores.files.chatOwner(chatId.data)
  if (owner === null || owner !== at.actorId) return apiError('not_found')
  a.access.requireObject({ ownerId: owner })
  const name = fileName(a.request.headers.get(FILE_NAME_HEADER))
  if (name === null) return apiError('invalid', { reason: 'bad_name' })
  const saved = await stores.files.saveInput({ chatId: chatId.data, name, request: a.request, createdBy: at.actorId, nowMs: a.nowMs })
  if ('refused' in saved) return apiError('invalid', { reason: saved.refused })
  return apiJson(item(saved), 201)
}

/** Route 40, `GET /api/chats/:id/files`: `{ items }`, attachments first. */
export const listChatFiles: Handler = async c => {
  const a: ApiCtx = c
  if (new URL(a.request.url).search !== '') return apiError('invalid')
  const chatId = ChatIdSchema.safeParse(a.params.id)
  if (!chatId.success) return apiError('not_found')
  const stores = storesOf(a)
  const owner = await stores.files.chatOwner(chatId.data)
  if (owner === null) return apiError('not_found')
  // A person sees only their own chat (another's is 404, an Admin's ask included); nobody else sees any.
  if (a.principal.kind !== 'person' || owner !== a.principal.memberId) return apiError('not_found')
  a.access.requireObject({ ownerId: owner })
  return apiJson({ items: (await stores.files.listCurrent(chatId.data)).map(item) } satisfies ChatFiles)
}

/** `attachment; filename*=UTF-8''<name>` (RFC 6266), with an ASCII fallback. */
const disposition = (name: string) =>
  `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)}`

/** A saved file the caller may read (route 41's rules), or null: answered 404 whatever the reason. */
async function readable(a: ApiCtx): Promise<(StoredFile & { ownerId: string }) | null> {
  const id = FileIdSchema.safeParse(a.params.fileId)
  if (!id.success) return null
  const stores = storesOf(a)
  const f = await stores.files.savedById(id.data)
  if (!f || !typeKept(f.contentType)) return null
  // Only a person: an input is its chat owner's alone (an Admin's ask included); an output any person's on the brand.
  if (a.principal.kind !== 'person') return null
  if (f.kind === 'input' && f.ownerId !== a.principal.memberId) return null
  // A Library delete withdraws an output from everyone but its chat's owner, until a restore. One its task made once
  // it had read a customer's details was never anyone else's.
  if (f.kind === 'output' && f.ownerId !== a.principal.memberId && ((await stores.library.withdrawn(f.id)) || (await stores.library.keptApart(f.id)))) return null
  return f
}

/** Route 41, `GET /api/files/:fileId`: the bytes, as an attachment; one byte range of them when asked (`fileResponse`). */
export const getFile: Handler = async c => {
  const a: ApiCtx = c
  const f = await readable(a)
  if (!f) return apiError('not_found')
  const file = { size: f.bytes, sha256: f.sha256, contentType: servedType(f.contentType), disposition: disposition(downloadName(f.name, f.contentType)) }
  return (await fileResponse(a.request, file, range => storesOf(a).files.readBytes(f, range))) ?? apiError('not_found')
}

/** A deck the Library still lists though its chat was deleted: the Library's download serves it to anyone on the brand, so its preview goes too. */
async function listedDeck(a: ApiCtx): Promise<Pick<StoredFile, 'name' | 'preview'> | null> {
  const id = FileIdSchema.safeParse(a.params.fileId)
  if (!id.success || a.principal.kind !== 'person') return null
  const stores = storesOf(a)
  const row = await stores.library.live(id.data)
  return row?.source === 'chat' ? { name: row.name, preview: await stores.files.outputPreview(row.id) } : null
}

/**
 * Route 174, `GET /api/files/:fileId/preview`: a saved deck's PDF preview, as an attachment named after the deck
 * (`Q3 review.pptx` gives `Q3 review.pdf`), to whoever may download the deck, from its chat (route 41) or from the
 * Library, which keeps it when its chat is deleted. 404 for a file with no preview.
 */
export const getFilePreview: Handler = async c => {
  const a: ApiCtx = c
  if (new URL(a.request.url).search !== '') return apiError('invalid')
  const f = (await readable(a)) ?? (await listedDeck(a))
  if (!f?.preview) return apiError('not_found')
  const body = await storesOf(a).files.readBytes({ r2Key: f.preview.r2Key })
  if (!body) return apiError('not_found')
  const name = `${f.name.replace(/\.pptx$/i, '')}.pdf`
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': PREVIEW_TYPE, 'Content-Length': String(f.preview.bytes), 'Content-Disposition': disposition(downloadName(name, PREVIEW_TYPE)), ...FILE_RESPONSE_HEADERS },
  })
}
