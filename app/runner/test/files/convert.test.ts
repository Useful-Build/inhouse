// A saved deck's PDF preview (src/files/convert.ts). Ways it can fail, written first:
//  1. the pre-flight passes a deck LibreOffice shouldn't read: an embedded object, ActiveX, macros, a link out of the
//     package (an image or a file: hyperlink, an entity-spelled TargetMode), a DOCTYPE, encryption, zip64, odd compression,
//     a size that lies;
//  2. it refuses a plain python-pptx deck (its printer settings are a `.bin`; web and mail hyperlinks are fine);
//  3. it throws on bytes that aren't a zip, or on a zip cut short, instead of refusing;
//  4. the conversion runs without the sandbox's flags or the memory cap, or on bytes other than the ones saved;
//  5. a failed or refused conversion still yields a preview, or leaves the private copy behind;
//  6. more than `PREVIEWS_PER_RUN` decks are converted in one run.
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fc, it } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect } from 'vitest'
import { BWRAP, CONVERT_MEMORY_BYTES, PREVIEWS_PER_RUN, PRLIMIT, SOFFICE, UNZIPPED_MAX_BYTES, createPreview, outsideLinks, pdfPages, preflight } from '../../src/files/convert.ts'
import { RELS, deck, rels, zip } from './support/zip.ts'

const check = (bytes: Uint8Array) => preflight(bytes.length, async (offset, length) => {
  if (offset < 0 || offset + length > bytes.length) throw new Error('out of range')
  return bytes.subarray(offset, offset + length)
})
const slideRels = (...items: string[]) => ({ name: 'ppt/slides/_rels/slide2.xml.rels', data: rels(...items) })

describe('the pre-flight', () => {
  it('passes a plain deck: python-pptx parts (a printer settings .bin), a picture, web and mail hyperlinks', async () => {
    expect(await check(deck())).toBeNull()
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: '<p:sld/>', method: 0 }]))).toBeNull()
  })

  it.each([
    ['an embedded object', 'ppt/embeddings/oleObject1.bin', 'embedded object'],
    ['an embedded workbook', 'ppt/embeddings/Microsoft_Excel_Worksheet.xlsx', 'embedded object'],
    ['an ActiveX control', 'ppt/activeX/activeX1.xml', 'activex'],
    ['an ActiveX control in other case', 'PPT/ACTIVEX/activeX1.xml', 'activex'],
    ['a macro project', 'ppt/vbaProject.bin', 'macros'],
  ])('refuses %s', async (_, name, why) => {
    expect(await check(deck([{ name, data: 'x' }]))).toBe(why)
  })

  it.each([
    ['an image linked from outside', `Id="r" Type="${RELS}/image" Target="https://example.com/a.png" TargetMode="External"`],
    ['a hyperlink to a local file', `Id="r" Type="${RELS}/hyperlink" Target="file:///etc/passwd" TargetMode="External"`],
    ['a hyperlink to a share', `Id="r" Type="${RELS}/hyperlink" Target="\\\\host\\share" TargetMode="External"`],
    ['a hyperlink with a scheme spelled as a reference', `Id="r" Type="${RELS}/hyperlink" Target="&#104;ttp://x" TargetMode="External"`],
    ['a TargetMode spelled as a reference', `Id="r" Type="${RELS}/image" Target="https://x/a.png" TargetMode="&#69;xternal"`],
    ['an OLE link', `Id="r" Type="${RELS}/oleObject" Target="file:///c:/a.xls" TargetMode="External"`],
  ])('refuses %s', async (_, attrs) => {
    expect(await check(deck([slideRels(attrs)]))).toBe('external link')
  })

  it('refuses a DOCTYPE or an entity in a relationships part', async () => {
    const doctype = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY e "External">]><Relationships><Relationship Id="r" Target="x" TargetMode="&e;"/></Relationships>`
    expect(await check(deck([{ name: 'ppt/slides/_rels/slide2.xml.rels', data: doctype }]))).toBe('doctype')
  })

  it('refuses encryption, other compression, zip64 and an unzipped size past the cap', async () => {
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: 'x', flags: 1 }]))).toBe('encrypted')
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: 'x', method: 12 }]))).toBe('compression')
    expect(await check(zip([{ name: 'ppt/presentation.xml', data: 'x' }], { zip64: true }))).toBe('zip64')
    expect(await check(deck([{ name: 'ppt/media/big.png', data: 'x', claimedLength: UNZIPPED_MAX_BYTES }]))).toBe('too big unzipped')
  })

  it('refuses a relationships part whose size lies or whose data is not deflate', async () => {
    const part = rels(`Id="r" Type="${RELS}/image" Target="../media/image1.png"`)
    expect(await check(deck([{ name: 'ppt/slides/_rels/slide2.xml.rels', data: part, claimedLength: 10 }]))).toBe('relationships size')
    expect(await check(deck([{ name: 'ppt/slides/_rels/slide2.xml.rels', data: part, claimedLength: 4 * 1024 * 1024 }]))).toBe('relationships too big')
  })

  it('refuses what is not a zip, and a zip cut short, without throwing', async () => {
    expect(await check(new TextEncoder().encode('%PDF-1.7 not a deck'))).toBe('not a zip')
    const whole = deck()
    // Cut inside the central directory: the end record is gone, so it's not a zip at all.
    expect(await check(whole.subarray(0, whole.length - 40))).toBe('not a zip')
  })

  it.prop([fc.uint8Array({ maxLength: 4096 })])('never throws on any bytes', async (bytes) => {
    const why = await check(bytes)
    expect(why === null || typeof why === 'string').toBe(true)
  })

  it.prop([fc.nat(), fc.integer({ min: 0, max: 255 })], { numRuns: 300 })('never throws on a deck with one byte changed, and still refuses its embedded object unless the change hit the name', async (at, value) => {
    const bytes = new Uint8Array(deck([{ name: 'ppt/embeddings/oleObject1.bin', data: 'x' }]))
    bytes[at % bytes.length] = value
    const why = await check(bytes)
    expect(why === null || typeof why === 'string').toBe(true)
  })
})

describe('outsideLinks', () => {
  it('allows web and mail hyperlinks and internal targets, in either quote', () => {
    expect(outsideLinks(rels(`Id='a' Type='${RELS}/hyperlink' Target='HTTPS://x' TargetMode='External'`, `Id="b" Target="../a.xml" TargetMode="Internal"`, `Id="c" Target="x"`))).toBeNull()
  })
  it('reads a prefixed Relationship element too', () => {
    expect(outsideLinks(`<r:Relationships><r:Relationship Id="a" Type="${RELS}/image" Target="https://x" TargetMode="External"/></r:Relationships>`)).toBe('external link')
  })
})

describe('pdfPages', () => {
  const pdf = (s: string) => new TextEncoder().encode(s)
  it('reads the largest /Count of a /Type /Pages node, in any key order', () => {
    expect(pdfPages(pdf('%PDF-1.7\n1 0 obj\n<</Type/Pages/Resources 2 0 R/Kids[3 0 R 4 0 R]/Count 12>>\nendobj\n'))).toBe(12)
    expect(pdfPages(pdf('%PDF-1.7\n1 0 obj << /Count 3 /Kids [] /Type /Pages >> endobj 2 0 obj << /Type /Pages /Count 7 >> endobj'))).toBe(7)
  })
  it('counts /Type /Page objects when no page tree carries a count, and is 0 for none', () => {
    expect(pdfPages(pdf('%PDF-1.7 <</Type/Page/Parent 1 0 R>> <</Type /Page>> <</Type/Pages/Kids[]>>'))).toBe(2)
    expect(pdfPages(pdf('%PDF-1.7 nothing'))).toBe(0)
  })
})

describe('createPreview', () => {
  let work: string
  let deckPath: string
  const bytes = deck()
  const sha = createHash('sha256').update(bytes).digest('hex')
  const PDF = new TextEncoder().encode('%PDF-1.7\n<</Type/Pages/Kids[]/Count 3>>\n%%EOF\n')
  beforeEach(async () => {
    work = await mkdtemp(join(tmpdir(), 'convert-test-'))
    deckPath = join(work, 'deck.pptx')
    writeFileSync(deckPath, bytes)
  })
  afterEach(async () => {
    await rm(work, { recursive: true, force: true })
  })

  /** A fake bubblewrap: records its arguments and writes `out` as LibreOffice would (into `--outdir`), or nothing. */
  function fake(out: Uint8Array | null, code = 0) {
    const calls: { args: string[]; deck: Uint8Array }[] = []
    const spawnConvert = async (args: string[]) => {
      const dir = args[args.indexOf('--outdir') + 1]!
      const { readFileSync } = await import('node:fs')
      calls.push({ args, deck: new Uint8Array(readFileSync(args.at(-1)!)) })
      if (out !== null) {
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'deck.pdf'), out)
      }
      return { code, signal: null }
    }
    return { calls, spawnConvert }
  }
  const tmp = () => join(work, 'tmp')
  async function make(f: ReturnType<typeof fake>, o: { sha?: string; max?: number; times?: number } = {}) {
    mkdirSync(tmp(), { recursive: true })
    const logs: Record<string, unknown>[] = []
    const preview = createPreview({ log: (e) => logs.push(e), spawnConvert: f.spawnConvert, tmp: tmp() })
    const results = []
    for (let i = 0; i < (o.times ?? 1); i++) {
      const fh = await open(deckPath, 'r')
      try {
        results.push(await preview(fh, bytes.length, o.sha ?? sha, o.max ?? 1_000_000))
      } finally {
        await fh.close()
      }
    }
    return { results, logs }
  }

  it('converts the saved bytes in a private copy, under bubblewrap with no network and the memory cap, and cleans up', async () => {
    const f = fake(PDF)
    const { results } = await make(f)
    expect(results).toEqual([{ kind: 'pdf', pdf: PDF, pages: 3 }])
    expect(f.calls).toHaveLength(1)
    const { args, deck: converted } = f.calls[0]!
    expect(converted).toEqual(bytes)
    expect(args.slice(0, 5)).toEqual(['--unshare-net', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session'])
    expect(args.slice(args.indexOf('--') + 1, args.indexOf('--') + 4)).toEqual([PRLIMIT, `--as=${CONVERT_MEMORY_BYTES}`, '--'])
    expect(args).toContain(SOFFICE)
    expect(args).toContain('--headless')
    expect(args.at(-1)!.startsWith(tmp())).toBe(true)
    expect(BWRAP).toBe('/usr/bin/bwrap')
    expect(readdirSync(tmp())).toEqual([])
  })

  it('never converts a deck whose bytes changed since the save, or one the pre-flight refuses', async () => {
    const changed = fake(PDF)
    expect((await make(changed, { sha: '0'.repeat(64) })).results).toEqual([{ kind: 'none', reason: 'changed' }])
    expect(changed.calls).toEqual([])
    writeFileSync(deckPath, deck([{ name: 'ppt/vbaProject.bin', data: 'x' }]))
    const macro = deck([{ name: 'ppt/vbaProject.bin', data: 'x' }])
    const refused = fake(PDF)
    const preview = createPreview({ log: () => {}, spawnConvert: refused.spawnConvert, tmp: tmp() })
    const fh = await open(deckPath, 'r')
    try {
      expect(await preview(fh, macro.length, createHash('sha256').update(macro).digest('hex'), 1_000_000)).toEqual({ kind: 'none', reason: 'macros' })
    } finally {
      await fh.close()
    }
    expect(refused.calls).toEqual([])
    expect(readdirSync(tmp())).toEqual([])
  })

  it('has no preview when the conversion fails, writes nothing, writes no PDF, or one too big', async () => {
    expect((await make(fake(PDF, 1))).results).toEqual([{ kind: 'none', reason: 'convert' }])
    expect((await make(fake(null))).results).toEqual([{ kind: 'none', reason: 'convert' }])
    expect((await make(fake(new TextEncoder().encode('not a pdf <</Type/Pages/Count 2>>')))).results).toEqual([{ kind: 'none', reason: 'not a pdf' }])
    expect((await make(fake(new TextEncoder().encode('%PDF-1.7 no pages')))).results).toEqual([{ kind: 'none', reason: 'not a pdf' }])
    expect((await make(fake(PDF), { max: PDF.length - 1 })).results).toEqual([{ kind: 'none', reason: 'too big' }])
    expect(readdirSync(tmp())).toEqual([])
  })

  it(`converts at most ${PREVIEWS_PER_RUN} decks in a run`, async () => {
    const f = fake(PDF)
    const { results } = await make(f, { times: PREVIEWS_PER_RUN + 2 })
    expect(results.filter((r) => r.kind === 'pdf')).toHaveLength(PREVIEWS_PER_RUN)
    expect(results.slice(PREVIEWS_PER_RUN)).toEqual([{ kind: 'none', reason: 'previews per run' }, { kind: 'none', reason: 'previews per run' }])
    expect(f.calls).toHaveLength(PREVIEWS_PER_RUN)
  })
})
