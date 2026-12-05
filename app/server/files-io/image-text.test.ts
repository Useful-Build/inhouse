// The text read out of an image's metadata for the leak check (#913 round 3), in the Workers runtime (its
// DecompressionStream). The images are real ones (testing/images.ts; each decodes). Ways it can fail, written first:
//  1. a secret in a metadata block (a PNG tEXt, zTXt or iTXt chunk, a GIF comment or XMP block, a JPEG COM or EXIF
//     segment, a WebP EXIF chunk) isn't in the text, so the leak check never sees it; or text in a region that is only
//     scanned (pixel or entropy data, a block skipped by its length, bytes after the image's end) isn't;
//  2. a clean image gives tokens (every read of it would taint junk) or is refused, ordinary phone photos (a big EXIF,
//     a split ICC profile, a motion photo's video after the end), screenshots with a profile and long APNGs included;
//  3. a small compressed chunk inflates without a bound (a bomb), or a big block is held before the cap is checked;
//  4. a file cut short or not well formed is read as clean instead of refused;
//  5. the text depends on how the body is cut into pieces as it streams.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { resultTokens } from '../../shared/taint/index.ts'
import { IMAGE_TEXT_MAX_BLOCKS, IMAGE_TEXT_MAX_BYTES, IMAGE_TEXT_TYPES, imageText, ImageUnreadable, MIN_ORDER_RUN, MIN_RUN, MIN_RUN_DISTINCT } from './image-text.ts'
import { apng, bigGif, bytes, concat, exif, gif, gifComment, gifExtension, gifXmp, iCCP, iccSegments, iTXt, jpeg, jpegSegment, noise, phoneJpeg, png, pngChunk, tEXt, webp, webpChunk, zTXt } from './testing/images.ts'
import { CLIP_MP4, PHOTO_JPEG } from './testing/real-files.ts'

type ImageType = (typeof IMAGE_TEXT_TYPES)[number]
const SECRET = 'orders@kestrel-supply-example.net'
const ORDER_ID = '55500000010019'
/** `n` bytes of letters that don't repeat for 26 (real text to the run filter, unlike `aaaa`). */
const letters = (n: number) => Uint8Array.from({ length: n }, (_, i) => 0x61 + (i % 26))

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
/** The tokens of a JPEG's parsed metadata alone: its APPn and COM segments decoded whole. */
async function metadataTokens(body: Uint8Array): Promise<string[]> {
  const parts: string[] = []
  for (let i = 2; body[i] === 0xff && body[i + 1] !== 0xda; i += 2 + ((body[i + 2]! << 8) | body[i + 3]!)) {
    const m = body[i + 1]!
    const seg = body.subarray(i + 4, i + 2 + ((body[i + 2]! << 8) | body[i + 3]!))
    if ((m >= 0xe0 && m <= 0xef) || m === 0xfe) parts.push(new TextDecoder().decode(seg), new TextDecoder('utf-16le').decode(seg), new TextDecoder('utf-16le').decode(seg.subarray(1)))
  }
  return resultTokens(parts.join('\n'), { route: 'files', contentType: 'image/jpeg' }, 200_000)
}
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

  const utf16 = (s: string, be: boolean) => new Uint8Array([...s].flatMap(c => (be ? [0, c.charCodeAt(0)] : [c.charCodeAt(0), 0])))
  /** The 1x1 GIF with its two-colour table swapped for a 32-colour one (96 bytes) holding `text`. */
  const gifTable = (text: string) => {
    const g = gif()
    const table = new Uint8Array(96)
    table.set(bytes(text))
    return concat(g.subarray(0, 10), [0x84, 0, 0], table, g.subarray(19))
  }
  const scanned: [string, ImageType, () => Promise<Uint8Array>][] = [
    ['PNG IDAT holding text', 'image/png', async () => png([pngChunk('IDAT', bytes(` ${SECRET} `))])],
    ['PNG IEND with a body', 'image/png', async () => concat((await png()).subarray(0, -12), pngChunk('IEND', bytes(SECRET)))],
    ['PNG oversized PLTE', 'image/png', async () => png([pngChunk('PLTE', concat(noise(300), bytes(` ${SECRET} `), noise(300)))])],
    ['PNG fdAT holding text', 'image/png', async () => png([pngChunk('fdAT', concat([0, 0, 0, 1], bytes(SECRET)))])],
    ['JPEG entropy-coded data', 'image/jpeg', async () => concat([0xff, 0xd8, 0xff, 0xda, 0, 2], bytes(SECRET), [0xff, 0xd9])],
    ['JPEG text between stuffed bytes and restart markers', 'image/jpeg', async () => concat([0xff, 0xd8, 0xff, 0xda, 0, 2, 0xff, 0x00, 0xff, 0xd0], bytes(SECRET), [0xff, 0xd9])],
    ['JPEG DQT', 'image/jpeg', async () => jpeg([jpegSegment(0xdb, bytes(SECRET))])],
    ['JPEG reserved marker', 'image/jpeg', async () => jpeg([jpegSegment(0xf0, bytes(SECRET))])],
    ['JPEG motion photo: text deep in a 6 MiB video after EOI', 'image/jpeg', async () => jpeg([], [...concat(noise(3 * 1_048_576), bytes(` ${SECRET} `), noise(3 * 1_048_576))])],
    ['JPEG UTF-16LE after EOI, odd offset', 'image/jpeg', async () => jpeg([], [7, ...utf16(SECRET, false)])],
    ['JPEG UTF-16BE after EOI', 'image/jpeg', async () => jpeg([], [...utf16(SECRET, true)])],
    ['GIF graphic control block with extra sub-blocks', 'image/gif', async () => gif([gifExtension(0xf9, concat([0, 0, 0, 0], bytes(SECRET)))])],
    ['GIF colour table', 'image/gif', async () => gifTable(SECRET)],
    ['GIF image data across sub-blocks', 'image/gif', async () => {
      const text = `${'x'.repeat(250)} ${SECRET} ${'y'.repeat(20)}`
      const blocks = [255, ...bytes(text.slice(0, 255)), text.length - 255, ...bytes(text.slice(255)), 0]
      return gif([concat([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2], blocks)])
    }],
    ['GIF bytes after the trailer', 'image/gif', async () => gif([], [...bytes(SECRET)])],
    ['WebP VP8X', 'image/webp', async () => webp([webpChunk('VP8X', bytes(SECRET))])],
    ['WebP chunk nested in ANMF', 'image/webp', async () => webp([webpChunk('ANMF', concat(new Uint8Array(16), webpChunk('EXIF', bytes(SECRET))))])],
    ['WebP VP8 frame holding text', 'image/webp', async () => webp([webpChunk('VP8 ', bytes(SECRET))])],
  ]
  it.each(scanned)('scanned: %s', async (_label, type, make) => {
    expect(await tokensOf(await make(), type)).toContain(SECRET)
  })

  it(`a run of text shorter than ${MIN_RUN} in scanned bytes isn't kept; one of ${MIN_RUN} is`, async () => {
    expect(await textOf(jpeg([], [0, ...bytes('abcdefg'), 0]), 'image/jpeg')).not.toContain('abcdefg')
    expect(await textOf(jpeg([], [0, ...bytes('abcdefgh'), 0]), 'image/jpeg')).toContain('abcdefgh')
  })

  // Text across the containers' framing (Fable's crafted files, #945 delta): `strings` shows each as one run.
  const PNG_HEAD = (async () => (await png()).subarray(0, 33))()
  const pngEnd = async (...chunks: Uint8Array[]) => concat(await PNG_HEAD, ...chunks, (await png()).subarray(33))
  /** A raw PNG chunk with the CRC given (`crc` bytes stand in for it). */
  const rawChunk = (type: string, data: Uint8Array, crc: Uint8Array) => concat([0, 1, 2, 3].map(i => (data.length >>> (24 - 8 * i)) & 255), bytes(type), data, crc)
  const framed: [string, ImageType, () => Promise<Uint8Array>, string][] = [
    ['PNG IDAT, the email\'s last 4 characters in the CRC', 'image/png', () => pngEnd(rawChunk('IDAT', bytes(SECRET.slice(0, -4)), bytes(SECRET.slice(-4)))), SECRET],
    ['PNG IDAT, a 16-digit id\'s last 4 digits in the CRC', 'image/png', () => pngEnd(rawChunk('IDAT', bytes('555000000100'), bytes('1900'))), '5550000001001900'],
    ['PNG private chunk, the first 4 characters are its type', 'image/png', () => pngEnd(rawChunk(SECRET.slice(0, 4), bytes(SECRET.slice(4)), new Uint8Array(4))), SECRET],
    ['PNG empty chunk, type and CRC', 'image/png', () => pngEnd(rawChunk('1234', new Uint8Array(0), bytes('5678'))), '12345678'],
    ['JPEG DQT, its 2 length bytes and its data', 'image/jpeg', async () => {
      const data = concat(bytes('345678'), new Uint8Array(0x3132 - 2 - 6))
      return jpeg([concat([0xff, 0xdb, 0x31, 0x32], data)])
    }, '12345678'],
    ['GIF image descriptor', 'image/gif', async () => {
      const g = gif()
      return concat(g.subarray(0, 19), [0x2c], bytes('12345678'), [0x39, 2, 2, 0x44, 0x01, 0], g.subarray(19))
    }, '123456789'],
    ['GIF image data, a sub-block size byte is the @', 'image/gif', async () => {
      const second = concat(bytes('kestrel-supply-example.net'), new Uint8Array(64 - 26))
      return gif([concat([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 6], bytes('orders'), [0x40], second, [0])])
    }, SECRET],
  ]
  it.each(framed)('framing: %s', async (_label, type, make, planted) => {
    expect(await textOf(await make(), type)).toContain(planted)
  })

  it(`a scanned run of fewer than ${MIN_RUN_DISTINCT} distinct characters (a flat area's pixels) is neither kept nor charged`, async () => {
    const flat = await png([pngChunk('IDAT', concat([1], bytes('66666666666'), [1], bytes('p8p8p8p8p8p8'), [1], bytes('00000000'), [1], bytes('000000000000')))])
    expect(await tokensOf(flat, 'image/png')).toEqual([])
    expect(await tokensOf(await png([pngChunk('IDAT', concat([1], bytes('10000000'), [1], bytes('00000000-0000')))]), 'image/png')).toEqual([])
    // Padding can't hide text: its own characters are distinct.
    expect(await tokensOf(await png([pngChunk('IDAT', concat(bytes(' '.repeat(500)), bytes(SECRET), bytes(' '.repeat(500))))]), 'image/png')).toContain(SECRET)
    // Many flat runs are free, each a whole chunk long (the whole-file scan reads each as `IDAT3333…`, flat too).
    const many = await png(Array.from({ length: 64 }, () => pngChunk('IDAT', new Uint8Array(65_536).fill(0x33))))
    expect(await refusal(textOf(many, 'image/png'))).toBe('read')
  })

  it('a real id standing alone in scanned bytes is kept, its low-variety digits included (only a chunk type starts a flat tail)', async () => {
    for (const id of [ORDER_ID, '10293844', '2025550100']) {
      expect(await tokensOf(await png([pngChunk('IDAT', concat([0], bytes(id), [0]))]), 'image/png')).toContain(id)
      expect(await tokensOf(await png([pngChunk('IDAT', concat([0x9f, 0xc3], bytes(id), [0xff, 1]))]), 'image/png')).toContain(id)
      expect(await tokensOf(await png([], [0, ...bytes(id), 0]), 'image/png')).toContain(id)
    }
    // A run that starts with a chunk type and is flat past it still drops (the whole-file scan's `IDAT3333…`).
    expect(await tokensOf(await png([pngChunk('IDAT', new Uint8Array(4096).fill(0x33))]), 'image/png')).toEqual([])
  })

  it(`a scanned run under ${MIN_ORDER_RUN} characters keeps no #NNN (a screenshot's noise), a longer run and metadata keep it; a real 8+ digit id is kept`, async () => {
    expect(await tokensOf(await png([pngChunk('IDAT', bytes('x9#288yz'))]), 'image/png')).toEqual([])
    expect(await tokensOf(await png([pngChunk('IDAT', bytes('Fixed in order #1042 today'))]), 'image/png')).toContain('#1042')
    expect(await tokensOf(await png([tEXt('Comment', '#1042')]), 'image/png')).toContain('#1042')
    expect(await tokensOf(await png([pngChunk('IDAT', bytes(` ${ORDER_ID} `))]), 'image/png')).toContain(ORDER_ID)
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
    ['an APNG of 5,000 frames (frame controls are not metadata blocks)', 'image/png', async () => apng(5000)],
    ['JPEG (with its EXIF, Photoshop block and restart markers)', 'image/jpeg', async () => jpeg()],
    ['WebP', 'image/webp', async () => webp()],
  ])('%s: read, and no token in its text', async (_label, type, make) => {
    expect(await tokensOf(await make(), type)).toEqual([])
  })

  // Ordinary photos and screenshots, their thumbnails, profiles, pixels and video stood in for by noise: read, never
  // refused, with little text kept. Random bytes can spell the odd junk token (`c@ba.q`): harmless, as it's nobody's data.
  it.each<[string, ImageType, () => Promise<Uint8Array>]>([
    ['a screenshot PNG with a 200 KB iCCP profile', 'image/png', async () => png([await iCCP(noise(200_000, 3))])],
    ['a JPEG with a 500 KB ICC profile over APP2 segments', 'image/jpeg', async () => jpeg(iccSegments(noise(500_000, 9)))],
    ['a phone-sized JPEG (64 KB EXIF with thumbnail, split ICC, 3 MB of scan data)', 'image/jpeg', async () => phoneJpeg(3 * 1_048_576)],
    ['a motion photo: the JPEG then a 6 MiB MP4 after its EOI', 'image/jpeg', async () => jpeg([], [...concat([0, 0, 0, 24], bytes('ftypmp42'), noise(6 * 1_048_576, 5))])],
  ])('%s: read, a few junk tokens at most', async (_label, type, make) => {
    const body = await make()
    expect(await refusal(textOf(body, type))).toBe('read')
    expect((await tokensOf(body, type)).length).toBeLessThan(10)
  })

  // Real files (testing/real-files.ts): a NASA photo with its camera's EXIF, thumbnail, Photoshop block, XMP and ICC
  // profile, and a real MP4. Their tokens come from the metadata (XMP ids, the camera's serial); the scans add few.
  it.each<[string, () => Uint8Array]>([
    ['a real photo (NASA, NIKON D4 EXIF with thumbnail, XMP, ICC)', () => PHOTO_JPEG],
    ['a real motion photo (the photo, then a real MP4 after its EOI)', () => concat(PHOTO_JPEG, CLIP_MP4)],
  ])('%s: read, and the scans add fewer than 10 tokens to its metadata\'s', async (_label, make) => {
    const body = make()
    expect(await refusal(textOf(body, 'image/jpeg'))).toBe('read')
    const meta = new Set(await metadataTokens(PHOTO_JPEG))
    expect((await tokensOf(body, 'image/jpeg')).filter(t => !meta.has(t)).length).toBeLessThan(10)
  })

  it("a motion photo's 6 MiB video gives under 100 KB of text runs: the cap counts text kept, not bytes read", async () => {
    const text = await textOf(jpeg([], [...noise(6 * 1_048_576, 5)]), 'image/jpeg')
    expect(text.length).toBeLessThan(100_000)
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
    const block = jpegSegment(0xfe, letters(65_533))
    // Text in a parsed block is charged twice: as the block, and as a run of the whole-file scan.
    const fits = Math.floor(IMAGE_TEXT_MAX_BYTES / (2 * 65_533))
    // One block of room is left for the JPEG's own EXIF, Photoshop block and the text runs in its tables.
    expect(await refusal(textOf(jpeg(Array.from({ length: fits - 1 }, () => block)), 'image/jpeg'))).toBe('read')
    expect(await refusal(textOf(jpeg(Array.from({ length: fits + 1 }, () => block)), 'image/jpeg'))).toBe('cap')
  })

  it('more blocks than the count limit is refused, however small; an animation of many frames is not', async () => {
    const tiny = gifComment('a')
    expect(await refusal(textOf(gif(Array.from({ length: IMAGE_TEXT_MAX_BLOCKS }, () => tiny)), 'image/gif'))).toBe('read')
    expect(await refusal(textOf(gif(Array.from({ length: IMAGE_TEXT_MAX_BLOCKS + 1 }, () => tiny)), 'image/gif'))).toBe('cap')
    const control = concat([0x21, 0xf9, 4, 0, 10, 0, 0, 0])
    expect(await refusal(textOf(gif(Array.from({ length: IMAGE_TEXT_MAX_BLOCKS * 2 }, () => control)), 'image/gif'))).toBe('read')
  })

  it('text in scanned bytes is charged in both scans: about half the cap of it is read, a little more is refused', async () => {
    const half = Math.floor(IMAGE_TEXT_MAX_BYTES / 2)
    expect(await refusal(textOf(await png([], [0, ...letters(half - 4096)]), 'image/png'))).toBe('read')
    expect(await refusal(textOf(await png([], [0, ...letters(half + 4096)]), 'image/png'))).toBe('cap')
  })

  it('text after the end past the cap is refused; as many bytes that hold no text are read', async () => {
    expect(await refusal(textOf(await png([], [...letters(IMAGE_TEXT_MAX_BYTES + 1)]), 'image/png'))).toBe('cap')
    expect(await refusal(textOf(await png([], Array.from({ length: IMAGE_TEXT_MAX_BYTES + 1 }, (_, i) => (i % 7 === 0 ? 0 : 0x61))), 'image/png'))).toBe('read')
  })

  it('text in pixel data past the cap is refused', async () => {
    expect(await refusal(textOf(await png([pngChunk('IDAT', letters(IMAGE_TEXT_MAX_BYTES + 1))]), 'image/png'))).toBe('cap')
  })

  it('a 512 MiB bomb in a zTXt (about 520 KB) is refused at the cap', async () => {
    const zeros = new Uint8Array(1_048_576)
    const z = new Uint8Array(await new Response(new ReadableStream({
      start(c) {
        for (let i = 0; i < 512; i++) c.enqueue(zeros)
        c.close()
      },
    }).pipeThrough(new CompressionStream('deflate'))).arrayBuffer())
    expect(z.length).toBeGreaterThan(400_000)
    expect(await refusal(textOf(await png([pngChunk('zTXt', concat(bytes('Comment'), [0, 0], z))]), 'image/png'))).toBe('cap')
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
    'the text is the same however the body is cut into pieces (its parts may come in another order), and holds the secret',
    async (type, cuts) => {
      const body = await sample(type, SECRET)
      const whole = await textOf(body, type)
      const lines = (t: string) => t.split('\n').sort()
      expect(lines(await textOf(body, type, cuts))).toEqual(lines(whole))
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
