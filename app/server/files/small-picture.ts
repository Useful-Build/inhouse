// The small copy of a Library picture that a card or a row draws, so scrolling the Library doesn't download the
// originals. Made by the Cloudflare Images binding on the picture's first view and kept in R2, so each picture is
// transformed once. Anything that stops it (no binding, a failed transform) answers null, and the caller sends the original.
// Binding: 20 MB of input at most, streamed; a transform is billed once per picture and size each calendar month, and the
// free plan's 5,000 a month end in error 9422, not a charge.
// https://developers.cloudflare.com/images/optimization/binding/ , .../images/pricing/ (read 2026-12-25)
import { smallPictureKey } from '../db/r2-keys.ts'
import type { KeyedBucket } from '../db/r2-keys.ts'
import { storage } from '../db/sql.ts'
import { safeError } from '../safe-error.ts'

export const SMALL_PICTURE_TYPE = 'image/webp'
/**
 * Enough for a gallery tile on a 2x screen: a tile of the two-column gallery is at most 360 px wide, and a 16:9 photo
 * filling its 16:11 shape is drawn 440 px wide.
 */
export const SMALL_PICTURE_WIDTH = 960
/** A lighter original gains little, so it's drawn as it is. */
export const SMALL_PICTURE_FROM = 100 * 1024
/** The most the binding takes. */
export const SMALL_PICTURE_MAX = 20_000_000
/** Never a GIF or a WebP (either may be animated) nor an SVG (its preview is already light, and stays sharp). */
const TYPES: readonly string[] = ['image/png', 'image/jpeg']

export interface Picture { id: string; content_type: string; bytes: number; r2_key: string }

export const hasSmallPicture = (p: Pick<Picture, 'content_type' | 'bytes'>): boolean =>
  TYPES.includes(p.content_type) && p.bytes >= SMALL_PICTURE_FROM && p.bytes <= SMALL_PICTURE_MAX

export interface SmallPictureDeps {
  images: ImagesBinding
  bucket: Pick<KeyedBucket, 'get' | 'put' | 'delete'>
  /** Whether the Library still lists the picture, asked after the copy is written. */
  stillLive: () => Promise<boolean>
}

/** Two first views at once each make the same copy and write it to the same key: harmless, and billed once. */
export async function smallPicture({ images, bucket, stillLive }: SmallPictureDeps, p: Picture): Promise<{ body: ReadableStream | ArrayBuffer; size: number } | null> {
  const key = smallPictureKey(p.r2_key)
  const kept = await storage('R2', () => bucket.get(key))
  if (kept) return { body: kept.body, size: kept.size }
  const original = await storage('R2', () => bucket.get(p.r2_key))
  if (!original) return null
  const failed = (step: string, error: string) => console.error({ event: 'small_picture_failed', step, fileId: p.id, error })
  let small: ArrayBuffer
  try {
    // The original streams through; only the small copy is held.
    const out = await images.input(original.body).transform({ width: SMALL_PICTURE_WIDTH, fit: 'scale-down' }).output({ format: SMALL_PICTURE_TYPE, quality: 85 })
    if (out.contentType() !== SMALL_PICTURE_TYPE) throw new Error('small picture: not a WebP')
    small = await out.response().arrayBuffer()
  } catch (err) {
    failed('transform', safeError(err))
    return null
  }
  try {
    await storage('R2', () => bucket.put(key, small, { httpMetadata: { contentType: SMALL_PICTURE_TYPE } }))
  } catch (err) {
    failed('keep', safeError(err))
  }
  // Deleted or replaced while the copy was made: that delete ran before this write, so the copy goes here and is never
  // sent. A check that fails throws, since nothing then says the picture may be shown.
  if (!(await stillLive())) {
    await storage('R2', () => bucket.delete(key)).catch((err: unknown) => failed('remove', safeError(err)))
    return null
  }
  return { body: small, size: small.byteLength }
}
