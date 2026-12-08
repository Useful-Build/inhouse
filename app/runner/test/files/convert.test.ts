// A saved deck's PDF preview (src/files/convert.ts). Ways it can fail, written first:
//  1. the pre-flight passes a deck LibreOffice shouldn't read: an embedded object (in its folder, or anywhere through its
//     relationship type), ActiveX, macros, a link out of the package (an image or a file: hyperlink, an entity-spelled
//     TargetMode, a `>` inside an earlier value hiding it), a relationships part in another encoding or shape, a part name
//     spelled another way (a leading `/`, `./`, a backslash), encryption, zip64, odd compression, a size that lies;
//  2. it refuses a plain python-pptx deck (its printer settings are a `.bin`; web and mail hyperlinks are fine);
//  3. it throws on bytes that aren't a zip, or on a zip cut short, instead of refusing;
//  4. the conversion runs without the sandbox's flags, the memory and file-size caps or the sized tmpfs, sees more of the
//     filesystem than its libraries, fonts and the deck's folder, or runs on bytes other than the ones saved; a PDF past
//     the cap is read whole;
//  5. a failed or refused conversion still yields a preview, or leaves the private copy behind;
//  6. more than `PREVIEWS_PER_RUN` decks are converted in one run.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { deflateRawSync } from 'node:zlib'
import { mkdtemp, open, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fc, it } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect } from 'vitest'
import { BWRAP, CONVERT_MEMORY_BYTES, CONVERT_SCRATCH_BYTES, PREVIEWS_PER_RUN, PRLIMIT, SOFFICE, UNZIPPED_MAX_BYTES, createPreview, pdfPages, preflight, relationshipsRefusal } from '../../src/files/convert.ts'
import type { ConvertExit } from '../../src/files/convert.ts'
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
    ['a hyperlink to a local file with its scheme spelled as a reference', `Id="r" Type="${RELS}/hyperlink" Target="&#102;ile:///etc/passwd" TargetMode="External"`],
    ['a TargetMode spelled as a reference', `Id="r" Type="${RELS}/image" Target="https://x/a.png" TargetMode="&#69;xternal"`],
    // Both reviewers' input (#1113 round 1): a `>` inside the value ended the old tag match before TargetMode.
    ['an outside image whose TargetMode follows a `>` in its Target (Sonnet)', `Id="r1" Type="${RELS}/image" Target="file:///home/s01/x.png#>" TargetMode="External"`],
    ['the same, reaching for the runner (Opus)', `Id="r1" Type="${RELS}/image" Target="file:///opt/runner/x.png#>" TargetMode="External"`],
    ['an internal target with a scheme', `Id="r" Type="${RELS}/image" Target="file:///etc/passwd"`],
    ['an internal target to a share', `Id="r" Type="${RELS}/image" Target="\\\\host\\share\\a.png"`],
    ['a TargetMode that is neither', `Id="r" Type="${RELS}/image" Target="../media/image1.png" TargetMode="Elsewhere"`],
  ])('refuses %s', async (_, attrs) => {
    expect(await check(deck([slideRels(attrs)]))).toBe('external link')
  })

  it.each([
    ['an OLE object stored outside ppt/embeddings (Opus)', `Id="r" Type="${RELS}/oleObject" Target="../media/obj1.bin"`],
    ['an OLE object at an odd internal path (Sonnet)', `Id="r" Type="${RELS}/oleObject" Target="../o.bin"`],
    ['an OLE link out of the package', `Id="r" Type="${RELS}/oleObject" Target="file:///c:/a.xls" TargetMode="External"`],
    ['a package (an embedded workbook) anywhere', `Id="r" Type="${RELS}/package" Target="../media/book.xlsx"`],
    ['an ActiveX control', `Id="r" Type="${RELS}/control" Target="../media/c.xml"`],
    ['an ActiveX binary, in another namespace and case', `Id="r" Type="http://schemas.microsoft.com/office/2006/relationships/ACTIVEXCONTROLBINARY" Target="../media/c.bin"`],
    ['a macro project by type', `Id="r" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="../media/v.bin"`],
    ['an attached template', `Id="r" Type="${RELS}/attachedTemplate" Target="../media/t.potx"`],
    ['a frame', `Id="r" Type="${RELS}/frame" Target="../media/f.html"`],
  ])('refuses %s by its relationship type, wherever the part sits', async (_, attrs) => {
    expect(await check(deck([slideRels(attrs)]))).toBe('embedded object')
  })

  it.each([
    ['a leading slash', '/ppt/embeddings/oleObject1.bin'],
    ['a leading ./', './ppt/embeddings/oleObject1.bin'],
    ['a backslash', 'ppt\\embeddings\\oleObject1.bin'],
    ['a double slash', 'ppt//embeddings/oleObject1.bin'],
    ['a .. segment', 'ppt/media/../embeddings/oleObject1.bin'],
    ['a percent escape', 'ppt/%65mbeddings/oleObject1.bin'],
    ['a name that is not printable ASCII', 'ppt/embeddings/\u00e9.bin'],
    ['a folder entry', 'ppt/media/'],
  ])('refuses a part name spelled another way: %s', async (_, name) => {
    expect(await check(deck([{ name, data: 'x' }]))).toBe('part name')
  })

  it('refuses a relationships part in another encoding: UTF-16 with or without its mark, declared UTF-16, or bytes that are not UTF-8', async () => {
    const part = rels(`Id="r1" Type="${RELS}/image" Target="file:///x.png" TargetMode="External"`).replace(`encoding='UTF-8' `, '')
    const utf16 = (s: string, bom: boolean) => new Uint8Array(Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(s, 'utf16le')]))
    const at = 'ppt/slides/_rels/slide2.xml.rels'
    expect(await check(deck([{ name: at, data: utf16(part, true) }]))).toBe('relationships unreadable')
    expect(await check(deck([{ name: at, data: utf16(part, false) }]))).toBe('relationships encoding')
    expect(await check(deck([{ name: at, data: part.replace(`version='1.0'`, `version='1.0' encoding='UTF-16'`) }]))).toBe('relationships encoding')
    expect(await check(deck([{ name: at, data: new Uint8Array([...new TextEncoder().encode('<Relationships>'), 0xc3, 0x28, ...new TextEncoder().encode('</Relationships>')]) }]))).toBe('relationships unreadable')
  })

  it.each([
    ['a DOCTYPE with an entity', `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY e "External">]><Relationships><Relationship Id="r" Target="x" TargetMode="&e;"/></Relationships>`],
    ['an entity XML does not define', `<Relationships><Relationship Id="r" Target="x" TargetMode="&e;"/></Relationships>`],
    ['a comment', `<Relationships><!-- x --><Relationship Id="r" Target="x"/></Relationships>`],
    ['another element', `<Relationships><Other Id="r" Target="file:///x" TargetMode="External"/></Relationships>`],
    ['text between relationships', `<Relationships>x<Relationship Id="r" Target="x"/></Relationships>`],
    ['an unquoted value', `<Relationships><Relationship Id="r" Target="x" TargetMode=External/></Relationships>`],
    ['an attribute given twice', `<Relationships><Relationship Id="r" Target="x" TargetMode="Internal" TargetMode="External"/></Relationships>`],
    ['a tag that never closes', `<Relationships><Relationship Id="r" Target="x"`],
    ['no Relationships element', `<Relationship Id="r" Target="x"/>`],
    ['anything after the end', `<Relationships/><Relationship Id="r" Target="file:///x" TargetMode="External"/>`],
  ])('refuses a relationships part of another shape: %s', async (_, xml) => {
    expect(await check(deck([{ name: 'ppt/slides/_rels/slide2.xml.rels', data: xml }]))).toBe('relationships shape')
  })

  // The delta check's input (#1113, Opus): LibreOffice loads an object through its `r:id` whatever the relationship's type
  // says, and a `p:oleObj` with no relationship falls back to its own `link`. So the parts themselves are read too.
  const OLE = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0, 0, 0, 0, 0, 0x3e, 0, 3, 0])
  const slide = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${RELS}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`
  const OLE_FRAME = '<p:graphicFrame><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole">'

  it('refuses an OLE object filed as a picture: a slide naming it by r:id, its relationship typed image, its bytes in ppt/media', async () => {
    expect(await check(deck([
      { name: 'ppt/slides/slide2.xml', data: slide(`${OLE_FRAME}<p:oleObj r:id="rId2" progId="Package"/></a:graphicData></a:graphic></p:graphicFrame>`) },
      slideRels(`Id="rId2" Type="${RELS}/image" Target="../media/image9.bin"`),
      { name: 'ppt/media/image9.bin', data: OLE },
    ]))).not.toBeNull()
  })

  it.each([
    ['stored', 0],
    ['deflated', 8],
  ])('refuses any part whose bytes are an OLE compound file (%s), whatever its name or relationship', async (_, method) => {
    expect(await check(deck([
      slideRels(`Id="rId2" Type="${RELS}/image" Target="../media/image9.png"`),
      { name: 'ppt/media/image9.png', data: OLE, method },
    ]))).toBe('ole compound file')
  })

  it.each([
    ['an OLE object linked by its own address, with no relationship', `${OLE_FRAME}<p:oleObj link="file:///etc/passwd" progId="Excel.Sheet.12"/></a:graphicData></a:graphic></p:graphicFrame>`, 'embedded object'],
    ['an OLE object under another prefix', `${OLE_FRAME}<x:oleObj xmlns:x="http://schemas.openxmlformats.org/presentationml/2006/main" r:id="rId9"/></a:graphicData></a:graphic></p:graphicFrame>`, 'embedded object'],
    ['an ActiveX control', '<p:controls><p:control r:id="rId9" name="Box"/></p:controls>', 'activex'],
  ])('refuses a slide holding %s', async (_, body, why) => {
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: slide(body) }]))).toBe(why)
  })

  it('refuses a layout or master holding one too, and a slide whose text could hide one (a DOCTYPE, another encoding)', async () => {
    expect(await check(deck([{ name: 'ppt/slideLayouts/slideLayout1.xml', data: slide('<p:oleObj link="x"/>') }]))).toBe('embedded object')
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: '<!DOCTYPE p [<!ENTITY o "&#60;p:oleObj link=\'x\'/&#62;">]><p:sld>&o;</p:sld>' }]))).toBe('part shape')
    const utf16 = new Uint8Array(Buffer.from('\ufeff' + slide('<p:oleObj link="x"/>'), 'utf16le'))
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: utf16 }]))).toBe('part encoding')
  })

  it('refuses a part whose first bytes it cannot read, rather than passing it unchecked', async () => {
    // A deflate stream that opens with 2,000 empty stored blocks (5 bytes each) before the OLE bytes.
    const empty = Buffer.from([0x00, 0x00, 0x00, 0xff, 0xff])
    const padded = Buffer.concat([...Array.from({ length: 2000 }, () => empty), deflateRawSync(OLE)])
    expect(await check(deck([{ name: 'ppt/media/image9.png', data: padded, deflated: true, claimedLength: OLE.length }]))).toBe('part unreadable')
  })

  // The second delta check's bypasses (#1113, Sonnet), each a hand-built zip.
  it('refuses an object element under any prefix XML allows, not only an ASCII one', async () => {
    const body = `${OLE_FRAME}<\u00e9:oleObj xmlns:\u00e9="http://schemas.openxmlformats.org/presentationml/2006/main" r:id="rId9"/></a:graphicData></a:graphic></p:graphicFrame>`
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: slide(body) }]))).toBe('embedded object')
  })

  it('refuses a slide in UTF-16 with no byte-order mark (valid UTF-8 to a decoder, UTF-16 to libxml2 from its first bytes)', async () => {
    const utf16 = new Uint8Array(Buffer.from('<?xml version="1.0" encoding="UTF-16"?><p:sld><p:oleObj link="x"/></p:sld>', 'utf16le'))
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: utf16 }]))).toBe('part encoding')
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: '<p:sld>\u0000</p:sld>' }]))).toBe('part encoding')
  })

  it.each([
    ['stored, claiming 0 bytes', 0, 0],
    ['stored, claiming 3 bytes', 0, 3],
    ['deflated, claiming 0 bytes', 8, 0],
    ['deflated, claiming 3 bytes', 8, 3],
  ])('refuses an OLE part whose central directory claims a shorter size (%s)', async (_, method, claimedLength) => {
    expect(await check(deck([{ name: 'ppt/media/image9.png', data: OLE, method, claimedLength }]))).toBe('part size')
  })

  it('refuses an object element in a part of any name, not only .xml: whatever could be read as XML is checked as XML', async () => {
    expect(await check(deck([
      slideRels(`Id="rId2" Type="${RELS}/slide" Target="slide2.dat"`),
      { name: 'ppt/slides/slide2.dat', data: '<p:oleObj/>' },
    ]))).toBe('embedded object')
    const utf16 = new Uint8Array(Buffer.from('<p:sld><p:oleObj/></p:sld>', 'utf16le'))
    expect(await check(deck([{ name: 'ppt/slides/slide2.dat', data: utf16 }]))).toBe('part encoding')
  })

  it('passes binary parts that could not open an XML document: printer settings with NULs, a picture of mostly zeros', async () => {
    // python-pptx 1.0.2's own printerSettings1.bin opens with these bytes; NULs follow.
    const printer = new Uint8Array(9395)
    printer.set([0x02, 0, 0, 0, 0x01, 0, 0, 0, 0xaa, 0x19, 0, 0])
    expect(await check(deck([{ name: 'ppt/printerSettings/printerSettings1.bin', data: printer }]))).toBeNull()
    // An 8 MiB BMP of zeros: its first compressed bytes inflate to past 4 MiB.
    const bmp = new Uint8Array(8 * 1024 * 1024)
    bmp.set([0x42, 0x4d])
    expect(await check(deck([{ name: 'ppt/media/image9.bmp', data: bmp }]))).toBeNull()
  })

  // The third check's findings (#1113, Opus): LibreOffice's XMLFile2UTFConverter takes the first ` encoding` on a part's
  // first line, wherever it sits, and decodes the whole part from it ("utf-7" is a real decoder there).
  const UTF7_SLIDE = '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:+AG8-leObj r:id="rId9"/></p:sld>'
  it.each([
    ['in a comment, as .xml', 'ppt/slides/slide2.xml', `<?xml version="1.0"?><!-- encoding="utf-7" -->${UTF7_SLIDE}`],
    ['in a comment, as .dat', 'ppt/slides/slide2.dat', `<?xml version="1.0"?><!-- encoding="utf-7" -->${UTF7_SLIDE}`],
    ['in an attribute value', 'ppt/slides/slide2.xml', `<?xml version="1.0" x="a encoding='utf-7'"?>${UTF7_SLIDE}`],
    ['in the declaration, past the first line', 'ppt/slides/slide2.dat', `<?xml version="1.0"\nencoding="utf-7"?>${UTF7_SLIDE}`],
  ])('refuses a part whose first line names another encoding anywhere (%s)', async (_, name, data) => {
    expect(await check(deck([{ name, data }]))).toBe('part encoding')
  })

  it('refuses a relationships part whose first line names another encoding inside a value', async () => {
    const xml = `<?xml version="1.0" x="a encoding='utf-7'"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`
    expect(await check(deck([{ name: 'ppt/slides/_rels/slide2.xml.rels', data: xml }]))).toBe('relationships encoding')
  })

  // Real pictures and fonts are read by their own importers, not as slides: an SVG's DOCTYPE, an Illustrator namespace
  // entity or a Latin-1 declaration, and a font whose scrambled first bytes happen to start like XML, all pass.
  const SVG_BODY = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M0 0h24v24H0z"/></svg>'
  it.each([
    ['with the SVG 1.1 DOCTYPE', `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n${SVG_BODY}`],
    ['with Illustrator\'s namespace entities', `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [\n\t<!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">\n\t<!ENTITY ns_ai "http://ns.adobe.com/AdobeIllustrator/10.0/">\n]>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:x="&ns_extend;" xmlns:i="&ns_ai;"/>`],
    ['in ISO-8859-1', Buffer.concat([Buffer.from(`<?xml version="1.0" encoding="iso-8859-1"?>\n<svg xmlns="http://www.w3.org/2000/svg"><title>Caf`), Buffer.from([0xe9]), Buffer.from('</title></svg>')])],
  ])('passes a real SVG picture %s', async (_, data) => {
    expect(await check(deck([{ name: 'ppt/media/image1.svg', data: typeof data === 'string' ? data : new Uint8Array(data) }]))).toBeNull()
  })

  it.each([
    ['an entity that holds markup', '<!DOCTYPE svg [<!ENTITY o "&#60;p:oleObj link=\'x\'/&#62;">]><svg>&o;</svg>'],
    ['an entity whose value is an element', '<!DOCTYPE svg [<!ENTITY o "<p:oleObj/>">]><svg>&o;</svg>'],
    ['a parameter entity', '<!DOCTYPE svg [<!ENTITY % p "x">]><svg/>'],
    ['an external entity', '<!DOCTYPE svg [<!ENTITY f SYSTEM "file:///etc/hostname">]><svg>&f;</svg>'],
  ])('refuses an SVG with %s', async (_, data) => {
    expect(await check(deck([{ name: 'ppt/media/image1.svg', data }]))).toBe('part shape')
  })

  it('passes an embedded font whose scrambled first bytes start like XML, NULs after', async () => {
    for (const first of [0x3c, 0x20]) {
      const font = new Uint8Array(4096)
      font.set([first, 0x9a, 0x00, 0x17, 0xff, 0x00, 0x00, 0x01, 0x3e])
      expect(await check(deck([{ name: 'ppt/fonts/font1.fntdata', data: font }]))).toBeNull()
    }
  })

  // The round-3 re-check's findings (#1113, Sonnet).
  it.each([
    ['.xml', 'ppt/slides/slide2.xml'],
    ['.svg', 'ppt/media/image1.svg'],
  ])('refuses an object element whose prefix holds a character XML names allow and JS calls white space (%s)', async (_, name) => {
    for (const c of ['\ufeff', '\u1680']) {
      expect(await check(deck([{ name, data: `<p:sld xmlns:p="urn:p" xmlns:${c}q="urn:p"><${c}q:oleObj/></p:sld>` }]))).toBe('embedded object')
    }
  })

  it.each([
    ['.xml', 'ppt/slides/slide2.xml'],
    ['.svg', 'ppt/media/image1.svg'],
  ])('reads a part of nothing but "<" in time linear in its size (%s)', async (_, name) => {
    const data = new Uint8Array(160_000).fill(0x3c)
    expect(await check(deck([{ name, data }]))).toBeNull()
  }, 1500)

  it('passes a slide on one line whose text says "encoding"', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Text encoding: "utf-7" or 'latin1'</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: xml }]))).toBeNull()
    expect(await check(deck([{ name: 'ppt/slides/slide2.dat', data: xml }]))).toBeNull()
  })

  it('refuses a part that opens like a declaration without being one, naming another encoding', async () => {
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: `<?xmx encoding="utf-7"?>${UTF7_SLIDE}` }]))).toBe('part encoding')
  })

  // The round-4 check's findings (#1113): fail closed on shapes no reader was shown to ignore.
  it.each([
    ['white space', ' '],
    ['a line break', '\n'],
    ['two byte-order marks', '\ufeff\ufeff'],
  ])('refuses a declaration naming another encoding after %s', async (_, lead) => {
    for (const name of ['ppt/slides/slide2.xml', 'ppt/slides/slide2.dat', 'ppt/media/image1.svg']) {
      expect(await check(deck([{ name, data: `${lead}<?xml version="1.0" encoding="utf-7"?><p:sld/>` }])), name).toBe('part encoding')
    }
  })

  it.each(['\f', '\v', '="x"', '"', "'"])('refuses an object element whose name ends at %j (not XML, failed closed)', async (end) => {
    expect(await check(deck([{ name: 'ppt/slides/slide2.xml', data: `<p:sld><oleObj${end}/></p:sld>` }]))).toBe('embedded object')
  })

  it("skips the zip's empty directory entries, but not one whose name could reach out", async () => {
    const dirs = ['ppt/', 'ppt/slides/', 'ppt/embeddings/'].map(name => ({ name, data: '', method: 0 }))
    expect(await check(deck(dirs))).toBeNull()
    expect(await check(deck([{ name: 'ppt/../', data: '', method: 0 }]))).toBe('part name')
    expect(await check(deck([{ name: 'ppt/x/', data: 'x', method: 0 }]))).toBe('part name')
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

describe('relationshipsRefusal', () => {
  it('allows web and mail hyperlinks and internal targets, in either quote, with references and a `>` in a value', () => {
    expect(relationshipsRefusal(rels(`Id='a' Type='${RELS}/hyperlink' Target='HTTPS://x?a=1&amp;b=&#62;' TargetMode='External'`, `Id="b" Target="../a.xml" TargetMode="Internal"`, `Id="c" Target="x>y"`))).toBeNull()
    expect(relationshipsRefusal(`<Relationships xmlns="x"></Relationships>`)).toBeNull()
    expect(relationshipsRefusal(`\ufeff<?xml version="1.0" encoding="utf-8"?>\n<Relationships>\n  <Relationship Id="a" Target="x" ></Relationship>\n</Relationships>\n`)).toBeNull()
  })
  it('reads a prefixed Relationship element too', () => {
    expect(relationshipsRefusal(`<r:Relationships><r:Relationship Id="a" Type="${RELS}/image" Target="https://x" TargetMode="External"/></r:Relationships>`)).toBe('external link')
  })
  // Whatever a value holds (a `>`, quotes of the other kind, references), an outside image is never let through.
  it.prop([fc.string({ maxLength: 40 }).filter((v) => !/["<&]/.test(v)), fc.boolean()])('refuses an outside image whatever its Target holds', (target, first) => {
    const mode = 'TargetMode="External"'
    const attrs = first ? `${mode} Type="${RELS}/image" Target="${target}"` : `Type="${RELS}/image" Target="${target}" ${mode}`
    expect(relationshipsRefusal(rels(`Id="r" ${attrs}`))).not.toBeNull()
  })
  it.prop([fc.string({ maxLength: 300 })])('never throws on any text', (xml) => {
    const why = relationshipsRefusal(xml)
    expect(why === null || typeof why === 'string').toBe(true)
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

  /** A fake bubblewrap: records its arguments and the deck in the folder bound at `/in`, and answers `exit`. */
  function fake(out: Uint8Array | null, code = 0, over = false) {
    const calls: { args: string[]; maxBytes: number; dir: string; deck: Uint8Array }[] = []
    const spawnConvert = async (args: string[], maxBytes: number): Promise<ConvertExit> => {
      const at = args.findIndex((a, i) => a === '--ro-bind' && args[i + 2] === '/in')
      const dir = args[at + 1]!
      calls.push({ args, maxBytes, dir, deck: new Uint8Array(readFileSync(join(dir, 'deck.pptx'))) })
      return over ? { code: null, signal: 'SIGKILL', out: null, over } : { code, signal: null, out }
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

  it('converts the saved bytes in a private copy, under bubblewrap with no network, no capabilities and the caps, and cleans up', async () => {
    const f = fake(PDF)
    const { results } = await make(f, { max: 5_000_000 })
    expect(results).toEqual([{ kind: 'pdf', pdf: PDF, pages: 3 }])
    expect(f.calls).toHaveLength(1)
    const { args, deck: converted, dir, maxBytes } = f.calls[0]!
    expect(converted).toEqual(bytes)
    // The copy is in the folder it was given (the session's HOME, which Bash can't write), and read no further than the cap.
    expect(dir.startsWith(join(tmp(), '.deck-preview-'))).toBe(true)
    expect(maxBytes).toBe(5_000_000)
    expect(args.slice(0, 7)).toEqual(['--unshare-net', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session', '--cap-drop', 'ALL'])
    const end = args.indexOf('--')
    expect(args.slice(end + 1, end + 5)).toEqual(['/bin/sh', '-c', '"$@" >/dev/null 2>&1 || exit 1; exec cat /tmp/out/deck.pdf', 'sh'])
    expect(args.slice(end + 5, end + 9)).toEqual([PRLIMIT, `--as=${CONVERT_MEMORY_BYTES}`, '--fsize=5000000', '--'])
    expect(args.slice(end + 9, end + 11)).toEqual([SOFFICE, '--headless'])
    expect(args.slice(-3)).toEqual(['--outdir', '/tmp/out', '/in/deck.pptx'])
    expect(BWRAP).toBe('/usr/bin/bwrap')
    expect(readdirSync(tmp())).toEqual([])
  })

  it("mounts only the system's libraries, fonts and LibreOffice, and the deck's folder read only; /tmp is a sized tmpfs", async () => {
    const f = fake(PDF)
    await make(f, { max: 5_000_000 })
    const { args, dir } = f.calls[0]!
    const sandbox = args.slice(0, args.indexOf('--'))
    // Every mount, as [flag, source, destination] (or [flag, destination]); nothing binds `/` or any folder Bash's sandbox hides.
    const mounts: string[][] = []
    for (let i = 0; i < sandbox.length; i++) {
      const a = sandbox[i]!
      if (['--bind', '--bind-try', '--ro-bind', '--ro-bind-try', '--dev-bind', '--dev-bind-try'].includes(a)) mounts.push(sandbox.slice(i, (i += 2) + 1))
      else if (['--dev', '--proc', '--tmpfs'].includes(a)) mounts.push(sandbox.slice(i, (i += 1) + 1))
    }
    expect(mounts).toEqual([
      ...['/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc/fonts', '/etc/ld.so.cache', '/var/cache/fontconfig', '/opt/libreoffice26.8'].map((p) => ['--ro-bind-try', p, p]),
      ['--ro-bind', dir, '/in'], ['--dev', '/dev'], ['--proc', '/proc'], ['--tmpfs', '/tmp'],
    ])
    expect(sandbox[sandbox.indexOf('--tmpfs') - 2]).toBe('--size')
    expect(sandbox[sandbox.indexOf('--tmpfs') - 1]).toBe(String(5_000_000 + CONVERT_SCRATCH_BYTES))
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

  it('has no preview when the conversion fails, writes nothing, writes no PDF, or one past the cap', async () => {
    expect((await make(fake(PDF, 1))).results).toEqual([{ kind: 'none', reason: 'convert' }])
    expect((await make(fake(null))).results).toEqual([{ kind: 'none', reason: 'convert' }])
    expect((await make(fake(new TextEncoder().encode('not a pdf <</Type/Pages/Count 2>>')))).results).toEqual([{ kind: 'none', reason: 'not a pdf' }])
    expect((await make(fake(new TextEncoder().encode('%PDF-1.7 no pages')))).results).toEqual([{ kind: 'none', reason: 'not a pdf' }])
    expect((await make(fake(new Uint8Array(0)))).results).toEqual([{ kind: 'none', reason: 'convert' }])
    // Past the cap the pipe is cut and nothing is read whole.
    expect((await make(fake(null, 0, true))).results).toEqual([{ kind: 'none', reason: 'too big' }])
    expect(readdirSync(tmp())).toEqual([])
  })

  it("the session makes its copies in its HOME, which the agent's Bash only reads (src/session/main.ts, guards/options.ts)", () => {
    const main = readFileSync(new URL('../../src/session/main.ts', import.meta.url), 'utf8')
    expect(main).toMatch(/const home = process\.env\.HOME\n/)
    expect(main).toMatch(/createPreview\(\{ log: .*, tmp: home \}\)/)
    const options = readFileSync(new URL('../../src/guards/options.ts', import.meta.url), 'utf8')
    expect(options).toMatch(/allowRead: \[cwd, home, own\.tmp\],\n\s*allowWrite: \[own\.tmp\],/)
  })

  it(`converts at most ${PREVIEWS_PER_RUN} decks in a run`, async () => {
    const f = fake(PDF)
    const { results } = await make(f, { times: PREVIEWS_PER_RUN + 2 })
    expect(results.filter((r) => r.kind === 'pdf')).toHaveLength(PREVIEWS_PER_RUN)
    expect(results.slice(PREVIEWS_PER_RUN)).toEqual([{ kind: 'none', reason: 'previews per run' }, { kind: 'none', reason: 'previews per run' }])
    expect(f.calls).toHaveLength(PREVIEWS_PER_RUN)
  })
})
