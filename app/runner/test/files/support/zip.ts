// A zip writer for tests: local headers, data (stored or deflated), central directory and end record, with knobs to make
// the shapes a deck pre-flight must refuse (encryption, other methods, zip64 markers, a claimed size that lies).
import { deflateRawSync } from 'node:zlib'

export interface ZipEntry {
  name: string
  data: string | Uint8Array
  /** 8 (deflate, default) or 0 (stored); any other number is written as given with the data stored. */
  method?: number
  flags?: number
  /** The central directory's uncompressed size, when it should lie. */
  claimedLength?: number
  /** `data` is already a raw deflate stream: written as it is under method 8 (`claimedLength` gives its unzipped size). */
  deflated?: boolean
}

export function zip(entries: ZipEntry[], o: { zip64?: boolean } = {}): Uint8Array {
  const enc = new TextEncoder()
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const e of entries) {
    const raw = typeof e.data === 'string' ? Buffer.from(enc.encode(e.data)) : Buffer.from(e.data)
    const method = e.method ?? 8
    const body = method === 8 && !e.deflated ? deflateRawSync(raw) : raw
    const name = Buffer.from(enc.encode(e.name))
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(e.flags ?? 0, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(e.flags ?? 0, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(e.claimedLength ?? raw.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, body)
    centrals.push(central, name)
    offset += 30 + name.length + body.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(o.zip64 ? 0xffff : entries.length, 8)
  end.writeUInt16LE(o.zip64 ? 0xffff : entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, cd, end]))
}

const RELS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'

/** A relationships part with these `<Relationship>` elements (each a string of attributes). */
export const rels = (...items: string[]) =>
  `<?xml version='1.0' encoding='UTF-8' standalone='yes'?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map((a) => `<Relationship ${a}/>`).join('')}</Relationships>`

/**
 * A deck's parts as python-pptx writes them (its printer settings `.bin` included), with a picture and a web hyperlink,
 * plus `extra` entries. Typed as a deck by the files route's sniff (`[Content_Types].xml` first, then `ppt/`).
 */
export function deck(extra: ZipEntry[] = []): Uint8Array {
  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' },
    { name: '_rels/.rels', data: rels(`Id="rId1" Type="${RELS}/officeDocument" Target="ppt/presentation.xml"`) },
    { name: 'ppt/presentation.xml', data: '<p:presentation/>' },
    { name: 'ppt/printerSettings/printerSettings1.bin', data: new Uint8Array([1, 2, 3]), method: 0 },
    { name: 'ppt/slides/slide1.xml', data: '<p:sld/>' },
    {
      name: 'ppt/slides/_rels/slide1.xml.rels',
      data: rels(
        `Id="rId1" Type="${RELS}/image" Target="../media/image1.png"`,
        `Id="rId2" Type="${RELS}/hyperlink" Target="https://example.com/a?b=1&amp;c=2" TargetMode="External"`,
        `Id="rId3" Type="${RELS}/hyperlink" Target="mailto:hi@example.com" TargetMode='External'`,
      ),
    },
    { name: 'ppt/media/image1.png', data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), method: 0 },
    ...extra,
  ])
}

export { RELS }
