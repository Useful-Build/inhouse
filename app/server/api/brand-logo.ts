// Routes 196 to 198: the brand's logo, uploaded and removed by an Admin (the matrix) and read by the whole team through
// the Worker only. The checks on the bytes are the member photo's (photo.ts): the size cap as the body streams, the type
// from the bytes alone, never SVG.
import type { BrandLogo } from '../../shared/contract/settings.ts'
import { PHOTO_RESPONSE_HEADERS, apiError, apiJson } from '../http.ts'
import { brandLogoUrl } from '../db/brand-logo.ts'
import type { LogoWrite } from '../db/brand-logo.ts'
import { readCapped, storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { MAX_PHOTO_BYTES, photoType } from '../db/photo-bytes.ts'

const answer = (done: LogoWrite): Response => {
  // The writer stopped being an active Admin after the route let the request through: the 403 the route gives a Member.
  if ('refused' in done) return apiError('forbidden')
  if ('conflict' in done) return apiError('conflict', { current: { logoUrl: brandLogoUrl(done.conflict) } satisfies BrandLogo })
  return apiJson({ logoUrl: brandLogoUrl(done.version) } satisfies BrandLogo)
}

/** Route 196, `PUT /api/brand/logo` (the image bytes): `{ logoUrl }`. 400 `too_large` past 1 MiB, `bad_type` unless PNG, JPEG or WebP. */
export async function putBrandLogo(c: ApiCtx): Promise<Response> {
  const at = writer(c)
  const bytes = await readCapped(c.request, MAX_PHOTO_BYTES)
  if (bytes === null) return apiError('invalid', { reason: 'too_large' })
  const type = photoType(bytes)
  const declared = c.request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (type === null || declared !== type) return apiError('invalid', { reason: 'bad_type' })
  return answer(await storesOf(c).brandLogo.set({ bytes, type }, at))
}

/** Route 197, `DELETE /api/brand/logo`: `{ logoUrl: null }`, also when there was none. */
export async function deleteBrandLogo(c: ApiCtx): Promise<Response> {
  return answer(await storesOf(c).brandLogo.remove(writer(c)))
}

/** Route 198, `GET /api/brand/logo` (any `?v=` is ignored: the row says which logo): the bytes with the type stored at upload. */
export async function getBrandLogo(c: ApiCtx): Promise<Response> {
  const logo = await storesOf(c).brandLogo.get()
  if (!logo) return apiError('not_found')
  return new Response(logo.body, { status: 200, headers: { 'Content-Type': logo.type, ...PHOTO_RESPONSE_HEADERS } })
}
