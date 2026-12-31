// Picture uploads: the checks, a profile photo's crop to a centred 256 px square, and the brand's logo fitted whole.
export const PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp']
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024
const SIZE = 256

/** The file could not be decoded as an image. */
export class PhotoDecodeError extends Error {}
export const NOT_READABLE = "That file isn't a readable image."

/** Why a picked file is refused before it is read, or null. */
export const pictureRefusal = (file: File): string | null =>
  !PHOTO_TYPES.includes(file.type) ? 'Use a PNG, JPG or WebP image.' : file.size > PHOTO_MAX_BYTES ? 'That image is over 5 MB. Choose a smaller one.' : null

const decoded = (file: File) => createImageBitmap(file).catch((e: unknown) => { throw new PhotoDecodeError('Not a readable image', { cause: e }) })

/** The data URL of the whole picture, at most 256 px on its longer side: a PNG, so a logo's clear background stays clear. Rejects as `squarePhoto` does. */
export async function fittedLogo(file: File): Promise<string> {
  const bmp = await decoded(file)
  try {
    const scale = Math.min(1, SIZE / Math.max(bmp.width, bmp.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bmp.width * scale))
    canvas.height = Math.max(1, Math.round(bmp.height * scale))
    const g = canvas.getContext('2d')
    if (!g) throw new Error('No canvas')
    g.imageSmoothingQuality = 'high'
    g.drawImage(bmp, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
  } finally {
    bmp.close()
  }
}

/** The data URL of the file's centred square, scaled to 256 px. Rejects with `PhotoDecodeError` if the file isn't a readable image. */
export async function squarePhoto(file: File): Promise<string> {
  const bmp = await decoded(file)
  try {
    const side = Math.min(bmp.width, bmp.height)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = SIZE
    const g = canvas.getContext('2d')
    if (!g) throw new Error('No canvas')
    g.fillStyle = '#fff'
    g.fillRect(0, 0, SIZE, SIZE)
    g.imageSmoothingQuality = 'high'
    g.drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, SIZE, SIZE)
    return canvas.toDataURL('image/jpeg', 0.9)
  } finally {
    bmp.close()
  }
}

/** The photo an avatar shows: the member's own, else (only for the signed-in person) the one `me()` carries, since a Member may not list the team. */
export const pickPhoto = (memberPhoto: string | null | undefined, isSelf: boolean, mePhotoUrl: string | null | undefined): string | null =>
  memberPhoto || (isSelf ? mePhotoUrl ?? null : null)
