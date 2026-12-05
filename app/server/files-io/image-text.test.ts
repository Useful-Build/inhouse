// The text read out of an image's metadata for the leak check (#913 round 3), in the Workers runtime (its
// DecompressionStream). The images are real ones (testing/images.ts; each decodes). Ways it can fail, written first:
//  1. a secret in a metadata block (a PNG tEXt, zTXt or iTXt chunk, a GIF comment or XMP block, a JPEG COM or EXIF
//     segment, a WebP EXIF chunk, bytes after the image's end) isn't in the text, so the leak check never sees it;
//  2. a clean image gives tokens (every read of it would taint junk) or is refused;
//  3. a small compressed chunk inflates without a bound (a bomb), or a big block is held before the cap is checked;
//  4. a file cut short or not well formed is read as clean instead of refused;
//  5. the text depends on how the body is cut into pieces as it streams.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { resultTokens } from '../../shared/taint/index.ts'
import { IMAGE_TEXT_MAX_BLOCKS, IMAGE_TEXT_MAX_BYTES, IMAGE_TEXT_TYPES, imageText, ImageUnreadable } from './image-text.ts'
import { bigGif, bytes, concat, exif, gif, gifComment, gifExtension, gifXmp, iTXt, jpeg, jpegSegment, png, pngChunk, tEXt, webp, webpChunk, zTXt } from './testing/images.ts'

type ImageType = (typeof IMAGE_TEXT_TYPES)[number]
const SECRET = 'orders@kestrel-supply-example.net'
const ORDER_ID = '55500000010019'

/** The body in pieces cut at `cuts` (offsets, any order). */
function stream(body: Uint8Array, cuts: number[] = []): ReadableStream<Uint8Array> {
  const at = [...new Set(cuts.map(c => c % (body.length + 1)))].sort((a, b) => a - b)
  const pieces = [0, ...at, body.length].slice(1).map((end, i, ends) => body.slice(i === 0 ? 0 : ends[i - 1], end)).filter(p => p.length > 0)
  return new ReadableStream({
    pull(c) {
      const p = pieces.shift()
      if (p) c.enqueue(p)
      else c.close()
    },
  })
}
const textOf = (body: Uint8Array, type: ImageType, cuts?: number[]) => imageText(stream(body, cuts), type)
/** What the leak check captures from the image's text (egress/files.ts hands it over as the file's own). */
const tokensOf = async (body: Uint8Array, type: ImageType) => resultTokens(await textOf(body, type), { route: 'files', contentType: type }, 200_000)
const refusal = async (p: Promise<unknown>) => {
  try {
    await p
  } catch (e) {
    if (e instanceof ImageUnreadable) return e.reason
    throw e
  }
  return 'read'
}

describe('a secret planted in each container is in the text (failure 1)', () => {
  const cases: [string, ImageType, () => Promise<Uint8Array>][] = [
    ['PNG tEXt', 'image/png', async () => png([tEXt('Comment', SECRET)])],
    ['PNG zTXt (compressed)', 'image/png', async () => png([await zTXt('Comment', bytes(SECRET))])],
    ['PNG iTXt (compressed)', 'image/png', async () => png([await iTXt('XML:com.adobe.xmp', `<x:xmpmeta>${SECRET}</x:xmpmeta>`)])],
    ['PNG private chunk', 'image/png', async () => png([pngChunk('prVt', bytes(SECRET))])],
    ['PNG bytes after IEND', 'image/png', async () => png([], [...bytes(` ${SECRET}`)])],
    ['GIF comment', 'image/gif', async () => gif([gifComment(`note ${SECRET}`)])],
    ['GIF comment over many sub-blocks', 'image/gif', async () => gif([gifComment(`${'x'.repeat(250)} ${SECRET} ${'y'.repeat(300)}`)])],
    ['GIF application (XMP)', 'image/gif', async () => gif([gifXmp(`<x:xmpmeta>${SECRET}</x:xmpmeta>`)])],
    ['GIF plain text', 'image/gif', async () => gif([gifExtension(0x01, concat(new Uint8Array(12), bytes(SECRET)))])],
    ['JPEG COM', 'image/jpeg', async () => jpeg([jpegSegment(0xfe, bytes(SECRET))])],
    ['JPEG EXIF (ASCII)', 'image/jpeg', async () => jpeg([exif(SECRET, 'clean')])],
    ['JPEG EXIF (UTF-16 XPComment)', 'image/jpeg', async () => jpeg([exif('clean', SECRET)])],
    ['JPEG XMP', 'image/jpeg', async () => jpeg([jpegSegment(0xe1, bytes(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${SECRET}</x:xmpmeta>`))])],
    ['JPEG bytes after EOI', 'image/jpeg', async () => jpeg([], [...bytes(SECRET)])],
    ['WebP EXIF', 'image/webp', async () => webp([webpChunk('EXIF', bytes(`II*\0${SECRET}`))])],
    ['WebP XMP', 'image/webp', async () => webp([webpChunk('XMP ', bytes(`<x:xmpmeta>${SECRET}</x:xmpmeta>`))])],
    ['WebP bytes after RIFF', 'image/webp', async () => webp([], [...bytes(` ${SECRET}`)])],
  ]
  it.each(cases)('%s', async (_label, type, make) => {
    expect(await tokensOf(await make(), type)).toContain(SECRET)
  })

  it('a compressed chunk is read inflated: its raw bytes alone hold no token (so the inflate is what finds it)', async () => {
    const chunk = await zTXt('Comment', bytes(`${SECRET} ${ORDER_ID}`))
    expect(resultTokens(new TextDecoder().decode(chunk), { route: 'files', contentType: 'image/png' })).toEqual([])
    expect(await tokensOf(await png([chunk]), 'image/png')).toEqual(expect.arrayContaining([SECRET, ORDER_ID]))
  })

  it('a second JPEG picture after the first one (MPF) is read too', async () => {
    const second = jpeg([jpegSegment(0xfe, bytes(SECRET))])
    expect(await tokensOf(concat(jpeg(), second), 'image/jpeg')).toContain(SECRET)
  })
})

describe('clean images (failure 2)', () => {
  it.each<[string, ImageType, () => Promise<Uint8Array>]>([
    ['PNG', 'image/png', () => png()],
    ['PNG with ordinary text chunks', 'image/png', async () => png([tEXt('Software', 'Inhouse 1.0'), await zTXt('Title', bytes('Weekly numbers'))])],
    ['GIF', 'image/gif', async () => gif()],
    ['GIF with a comment', 'image/gif', async () => gif([gifComment('Made for the spring sale')])],
    ['a GIF animation over 1 MiB', 'image/gif', async () => bigGif([0, 0x3b])],
    ['JPEG (with its EXIF, Photoshop block and restart markers)', 'image/jpeg', async () => jpeg()],
    ['WebP', 'image/webp', async () => webp()],
  ])('%s: read, and no token in its text', async (_label, type, make) => {
    expect(await tokensOf(await make(), type)).toEqual([])
  })
})

describe('bounds (failure 3)', () => {
  it('a decompression bomb (8 MiB of zeros in a few KB of zTXt) stops at the cap and is refused', async () => {
    const bomb = await zTXt('Comment', new Uint8Array(8 * 1_048_576))
    expect(bomb.length).toBeLessThan(64 * 1024)
    expect(await refusal(textOf(await png([bomb]), 'image/png'))).toBe('cap')
  })

  it('a compressed iTXt bomb is refused the same way', async () => {
    expect(await refusal(textOf(await png([await iTXt('k', '\0'.repeat(IMAGE_TEXT_MAX_BYTES + 1))]), 'image/png'))).toBe('cap')
  })

  it('a chunk declaring more than the cap is refused before its bytes are read', async () => {
    let pulled = 0
    const head = await png()
    const big = concat(head.subarray(0, 33), [0x00, 0x50, 0x00, 0x01], bytes('tEXt'))
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled += 1
        c.enqueue(pulled === 1 ? big : new Uint8Array(65_536))
      },
    })
    expect(await refusal(imageText(body, 'image/png'))).toBe('cap')
    expect(pulled).toBe(1)
  })

  it('metadata past the cap in all, over many blocks, is refused; just under it is read', async () => {
    const block = jpegSegment(0xfe, new Uint8Array(65_533).fill(0x61))
    const fits = Math.floor(IMAGE_TEXT_MAX_BYTES / 65_533)
    expect(await refusal(textOf(jpeg(Array.from({ length: fits }, () => block)), 'image/jpeg'))).toBe('read')
    expect(await refusal(textOf(jpeg(Array.from({ length: fits + 1 }, () => block)), 'image/jpeg'))).toBe('cap')
  })

  it('more blocks than the count limit is refused, however small; an animation of many frames is not', async () => {
    const tiny = gifComment('a')
    expect(await refusal(textOf(gif(Array.from({ length: IMAGE_TEXT_MAX_BLOCKS }, () => tiny)), 'image/gif'))).toBe('read')
    expect(await refusal(textOf(gif(Array.from({ length: IMAGE_TEXT_MAX_BLOCKS + 1 }, () => tiny)), 'image/gif'))).toBe('cap')
    const control = concat([0x21, 0xf9, 4, 0, 10, 0, 0, 0])
    expect(await refusal(textOf(gif(Array.from({ length: IMAGE_TEXT_MAX_BLOCKS * 2 }, () => control)), 'image/gif'))).toBe('read')
  })

  it('bytes after the end past the cap are refused', async () => {
    expect(await refusal(textOf(await png([], Array.from({ length: IMAGE_TEXT_MAX_BYTES + 1 }, () => 0x20)), 'image/png'))).toBe('cap')
  })
})

describe('malformed files are refused, never read as clean (failure 4)', () => {
  it.each<[string, ImageType, () => Promise<Uint8Array>]>([
    ['a zTXt that will not inflate', 'image/png', async () => png([pngChunk('zTXt', concat(bytes('k'), [0, 0], bytes('not zlib at all')))])],
    ['a zTXt with an unknown method', 'image/png', async () => png([pngChunk('zTXt', concat(bytes('k'), [0, 1], bytes('x')))])],
    ['an iTXt with an unknown compression flag', 'image/png', async () => png([pngChunk('iTXt', concat(bytes('k'), [0, 2, 0], bytes('en'), [0, 0], bytes('x')))])],
    ['a PNG chunk longer than the file', 'image/png', async () => (await png()).subarray(0, 40)],
    ['a PNG with no IEND', 'image/png', async () => (await png()).subarray(0, -12)],
    ['a PNG with a wrong signature', 'image/png', async () => concat([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0], (await png()).subarray(8))],
    ['a GIF with no trailer', 'image/gif', async () => gif().subarray(0, -1)],
    ['a GIF with a byte that is no block', 'image/gif', async () => gif([new Uint8Array([0x99])])],
    ['a JPEG with bytes between segments', 'image/jpeg', async () => jpeg([new Uint8Array([0x00, 0x01])])],
    ['a JPEG with no EOI', 'image/jpeg', async () => jpeg().subarray(0, -2)],
    ['a JPEG with a segment length under 2', 'image/jpeg', async () => jpeg([new Uint8Array([0xff, 0xfe, 0, 1])])],
    ['a WebP chunk past the RIFF size', 'image/webp', async () => {
      const w = webp([webpChunk('EXIF', bytes('abc'))])
      w[w.length - 8] = 200
      return w
    }],
  ])('%s', async (_label, type, make) => {
    expect(await refusal(textOf(await make(), type))).toBe('malformed')
  })

  test.prop([fc.constantFrom<ImageType>(...IMAGE_TEXT_TYPES), fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true })])(
    'every image cut short anywhere is refused as malformed',
    async (type, where) => {
      const body = await sample(type, SECRET)
      const cut = Math.floor(where * body.length)
      expect(await refusal(textOf(body.subarray(0, cut), type))).toBe('malformed')
    },
  )
})

/** An image of `type` carrying `secret` in its usual metadata block. */
async function sample(type: ImageType, secret: string): Promise<Uint8Array> {
  switch (type) {
    case 'image/png': return png([tEXt('Comment', 'a'), await zTXt('Comment', bytes(secret))])
    case 'image/gif': return gif([gifComment(secret), gifXmp(secret)])
    case 'image/jpeg': return jpeg([exif(secret, secret), jpegSegment(0xfe, bytes(secret))])
    case 'image/webp': return webp([webpChunk('EXIF', bytes(secret))])
  }
}

describe('streaming (failure 5)', () => {
  test.prop([fc.constantFrom<ImageType>(...IMAGE_TEXT_TYPES), fc.array(fc.nat(), { maxLength: 40 })])(
    'the text is the same however the body is cut into pieces, and holds the secret',
    async (type, cuts) => {
      const body = await sample(type, SECRET)
      const whole = await textOf(body, type)
      expect(await textOf(body, type, cuts)).toBe(whole)
      expect(resultTokens(whole, { route: 'files', contentType: type })).toContain(SECRET)
    },
  )

  test.prop([fc.array(fc.nat(), { maxLength: 60 })])('a JPEG scan with restart markers and stuffed bytes, cut anywhere, ends at its EOI', async cuts => {
    // A scan of entropy bytes holding stuffed zeros (FF 00), fill (FF FF) and restart markers (FF D0-D7), then a COM after it.
    const scan = concat(jpegSegment(0xda, new Uint8Array([1, 1, 0, 0, 63, 0])), [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xff, 0xd7, 0x78])
    const body = concat([0xff, 0xd8], scan, jpegSegment(0xfe, bytes(SECRET)), [0xff, 0xd9])
    expect(resultTokens(await textOf(body, 'image/jpeg', cuts), { route: 'files', contentType: 'image/jpeg' })).toEqual([SECRET])
  })
})
