// Tiny PDFs for tests, with real byte offsets: a classic cross-reference table (and updates appended to one), or a
// cross-reference stream over an object stream, as PDF 1.5 writers make.
import { deflateSync } from 'node:zlib'

const HEADER = '%PDF-1.7\n'
const at = (n: number) => String(n).padStart(10, '0')

/** The catalog and a page tree of `count` pages, as objects 1 and 2. */
export const tree = (count: number) => ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [] /Count ${count} >>`]

/** `objects` as objects 1..n, under a classic table; object 1 is the root. */
export function tablePdf(objects: string[]): Buffer {
  let body = HEADER
  const offsets = objects.map((o, i) => {
    const offset = body.length
    body += `${i + 1} 0 obj\n${o}\nendobj\n`
    return offset
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${at(o)} 00000 n \n`).join('')}`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /ID [<ab> <cd>] >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

/** `pdf` with object `num` rewritten by an appended update, as an editor saves one. */
export function updated(pdf: Buffer, num: number, object: string): Buffer {
  const before = pdf.toString('latin1')
  const prev = /startxref\n(\d+)\n%%EOF\n$/.exec(before)![1]
  let body = before
  const offset = body.length
  body += `${num} 0 obj\n${object}\nendobj\n`
  const xref = body.length
  body += `xref\n${num} 1\n${at(offset)} 00000 n \ntrailer\n<< /Root 1 0 R /Prev ${prev} >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

/** The catalog and page tree inside a compressed object stream (object 3), found by a compressed, predicted xref stream.
 * `padding` spaces make the stream that much bigger unzipped. */
export function streamPdf(count: number, padding = 0): Buffer {
  const [catalog, pages] = tree(count) as [string, string]
  const header = `1 0 2 ${catalog.length + 1} `
  const packed = deflateSync(Buffer.from(`${header}${catalog} ${pages}${' '.repeat(padding)}`, 'latin1')).toString('latin1')
  let body = HEADER
  const holder = body.length
  body += `3 0 obj\n<< /Type /ObjStm /N 2 /First ${header.length} /Filter /FlateDecode /Length ${packed.length} >>\nstream\n${packed}\nendstream\nendobj\n`
  const xref = body.length
  // Rows of /W [1 4 1], each then written as PNG "up": its difference from the row above.
  const rows = [[0, 0, 0], [2, 3, 0], [2, 3, 1], [1, holder, 0], [1, xref, 0]].map(([type, second, third]) => {
    const row = Buffer.alloc(6)
    row[0] = type!
    row.writeUInt32BE(second!, 1)
    row[5] = third!
    return row
  })
  const up = Buffer.concat(rows.map((row, i) => Buffer.from([2, ...row.map((b, c) => (b - (i === 0 ? 0 : rows[i - 1]![c]!)) & 0xff)])))
  const table = deflateSync(up).toString('latin1')
  body += `4 0 obj\n<< /Type /XRef /Size 5 /W [1 4 1] /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 6 >> /Length ${table.length} >>\nstream\n${table}\nendstream\nendobj\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}
