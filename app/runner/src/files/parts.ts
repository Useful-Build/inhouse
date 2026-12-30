// How many sheets a workbook has, or pages a PDF has, for the saved file's card. The file is the agent's, so nothing
// here trusts it: every read is a bounded range (never the whole file), every inflate has an output limit, and whatever
// can't be followed to a sure answer throws, so there is no count rather than a wrong one.
import type { FileHandle } from 'node:fs/promises'
import { inflateRawSync, inflateSync } from 'node:zlib'
import { FILE_PARTS_MAX } from '../../../shared/protocol/index.ts'

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const PDF_TYPE = 'application/pdf'
/** The types `countParts` counts. */
export const COUNTED_TYPES: readonly string[] = [XLSX_TYPE, PDF_TYPE]
const MiB = 1024 * 1024
/** The most bytes read, reads made, bytes inflated and time spent on one file. */
const READ_MAX = 8 * MiB
const READS_MAX = 2000
const INFLATED_MAX = 16 * MiB
const COUNT_MS = 2000
const ZIP_DIRECTORY_MAX = MiB
const WORKBOOK_PACKED_MAX = MiB
const WORKBOOK_MAX = 4 * MiB
const PDF_STREAM_PACKED_MAX = 4 * MiB
const PDF_OBJECT_MAX = MiB
/** An object stream is inflated and parsed in one go, so it is kept small: past this there is no count. */
const PDF_OBJECT_STREAM_MAX = MiB
const PDF_SECTIONS_MAX = 16
const PDF_DEPTH_MAX = 32

class Unread extends Error {
  override name = 'Unread'
}
function unread(): never {
  throw new Unread()
}

/** The bounded window onto one file that both counts read through. */
function source(fh: FileHandle, size: number, signal: AbortSignal | undefined) {
  const until = performance.now() + COUNT_MS
  /** Ends the count at its deadline or the run's stop: asked at each read, and inside long synchronous work. */
  const check = () => {
    if (signal?.aborted || performance.now() > until) unread()
  }
  let bytes = 0
  let reads = 0
  let inflated = 0
  return {
    size,
    check,
    async read(at: number, length: number): Promise<Buffer> {
      if (!Number.isSafeInteger(at) || !Number.isSafeInteger(length) || at < 0 || length < 0 || at + length > size) unread()
      check()
      bytes += length
      if (bytes > READ_MAX || ++reads > READS_MAX) unread()
      const buf = Buffer.alloc(length)
      for (let done = 0; done < length; ) {
        const { bytesRead } = await fh.read(buf, done, length - done, at + done)
        if (bytesRead === 0) unread()
        done += bytesRead
      }
      return buf
    },
    /** Throws (zlib's own error) past `max` bytes out, or past what's left for this file. */
    inflate(data: Buffer, max: number, raw = false): Buffer {
      const room = Math.min(max, INFLATED_MAX - inflated)
      if (room <= 0) unread()
      const out = (raw ? inflateRawSync : inflateSync)(data, { maxOutputLength: room })
      inflated += out.length
      check()
      return out
    },
  }
}
type Source = ReturnType<typeof source>

/** The saved file's sheets or pages; null for a type that has neither. Throws when the file can't be read for it. */
export async function countParts(fh: FileHandle, size: number, contentType: string, signal?: AbortSignal): Promise<number | null> {
  if (!COUNTED_TYPES.includes(contentType)) return null
  const src = source(fh, size, signal)
  const n = contentType === XLSX_TYPE ? await sheets(src) : await pages(src)
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= FILE_PARTS_MAX ? n : unread()
}

// ---------- a workbook: the `<sheet>` elements of its zip's `xl/workbook.xml` that aren't hidden ----------

async function sheets(src: Source): Promise<number> {
  const tailLength = Math.min(src.size, 22 + 0xffff)
  const tail = await src.read(src.size - tailLength, tailLength)
  let end = tail.length - 22
  while (end >= 0 && !(tail.readUInt32LE(end) === 0x06054b50 && end + 22 + tail.readUInt16LE(end + 20) === tail.length)) end--
  if (end < 0) unread()
  const entries = tail.readUInt16LE(end + 10)
  const directorySize = tail.readUInt32LE(end + 12)
  const directoryAt = tail.readUInt32LE(end + 16)
  if (directorySize > ZIP_DIRECTORY_MAX || directoryAt + directorySize !== src.size - tailLength + end) unread()
  const directory = await src.read(directoryAt, directorySize)
  let found: { method: number; packed: number; unpacked: number; at: number } | null = null
  let p = 0
  for (let i = 0; i < entries; i++) {
    if (p + 46 > directory.length || directory.readUInt32LE(p) !== 0x02014b50) unread()
    const nameLength = directory.readUInt16LE(p + 28)
    if (directory.toString('latin1', p + 46, p + 46 + nameLength) === 'xl/workbook.xml') {
      if (found !== null) unread() // two of them: which one a reader takes isn't known
      found = { method: directory.readUInt16LE(p + 10), packed: directory.readUInt32LE(p + 20), unpacked: directory.readUInt32LE(p + 24), at: directory.readUInt32LE(p + 42) }
    }
    p += 46 + nameLength + directory.readUInt16LE(p + 30) + directory.readUInt16LE(p + 32)
  }
  if (p !== directory.length || found === null || found.packed > WORKBOOK_PACKED_MAX || found.unpacked > WORKBOOK_MAX) unread()
  const local = await src.read(found.at, 30)
  if (local.readUInt32LE(0) !== 0x04034b50) unread()
  const data = await src.read(found.at + 30 + local.readUInt16LE(26) + local.readUInt16LE(28), found.packed)
  const xml = found.method === 0 ? data : found.method === 8 ? src.inflate(data, WORKBOOK_MAX, true) : unread()
  if (xml.length !== found.unpacked) unread()
  return sheetsOf(xml.toString('utf8'), src.check)
}

// An attribute and the end of its tag, one at a time: a quoted value may hold a `>`.
const ATTRIBUTE = /\s+([^\s=/<>"']+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y
const TAG_END = /\s*\/?>/y

/** The sheets Excel and the side panel show: a `hidden` or `veryHidden` one isn't counted. */
function sheetsOf(xml: string, check: () => void): number {
  // A comment, CDATA or DOCTYPE could hold an element that isn't a sheet; no spreadsheet writer puts one here.
  if (xml.includes('<!')) unread()
  // The prefix goes into the pattern below, so only a short one of safe characters is taken.
  const open = /<((?:[A-Za-z_][\w-]{0,63}:)?)sheets\s*>/.exec(xml)
  if (open === null) unread()
  const close = xml.indexOf(`</${open[1]}sheets>`, open.index)
  if (close < 0) unread()
  const list = xml.slice(open.index, close)
  const sheet = new RegExp(`<${open[1]}sheet(?=[\\s/>])`, 'g')
  let shown = 0
  for (let n = 1; sheet.exec(list) !== null; n++) {
    if (n % 1024 === 0) check()
    let at = sheet.lastIndex
    let state: string | undefined
    for (;;) {
      ATTRIBUTE.lastIndex = at
      const attribute = ATTRIBUTE.exec(list)
      if (attribute === null) break
      at = ATTRIBUTE.lastIndex
      if (attribute[1] === 'state') state = attribute[2] ?? attribute[3]
    }
    TAG_END.lastIndex = at
    if (!TAG_END.test(list)) unread()
    if (state === undefined || state === 'visible') shown++
    else if (state !== 'hidden' && state !== 'veryHidden') unread()
  }
  return shown
}

// ---------- a PDF: `/Count` of the page tree's root, found through the cross-reference chain ----------
// Followed, never searched for: an updated PDF still holds its older page trees.

type Ref = { ref: number }
type Value = number | string | null | Ref | Value[] | Map<string, Value>

const DELIMITERS = '\\x00\\t\\n\\f\\r ()<>\\[\\]{}/%'
const SPACE = /(?:[\x00\t\n\f\r ]+|%[^\r\n]*)*/y
const TOKEN = new RegExp(`/?[^${DELIMITERS}]*`, 'y')
const REF_TAIL = new RegExp(`[\\x00\\t\\n\\f\\r ]+\\d+[\\x00\\t\\n\\f\\r ]+R(?![^${DELIMITERS}])`, 'y')

/** Reads one PDF value from `s` at `from`: names keep their slash, strings and booleans read as null. */
function parse(s: string, from: number, check: () => void): { value: Value; end: number } {
  let i = from
  let values = 0
  const match = (re: RegExp) => {
    re.lastIndex = i
    const m = re.exec(s)
    if (m !== null) i = re.lastIndex
    return m?.[0] ?? null
  }
  const closes = (mark: string) => {
    match(SPACE)
    if (!s.startsWith(mark, i)) return false
    i += mark.length
    return true
  }
  function value(depth: number): Value {
    if (depth > PDF_DEPTH_MAX) unread()
    if (++values % 1024 === 0) check()
    if (closes('<<')) {
      const dict = new Map<string, Value>()
      while (!closes('>>')) {
        const key = value(depth + 1)
        if (typeof key !== 'string') unread()
        dict.set(key, value(depth + 1))
      }
      return dict
    }
    if (closes('[')) {
      const array: Value[] = []
      while (!closes(']')) array.push(value(depth + 1))
      return array
    }
    if (closes('(')) {
      for (let open = 1; open > 0; i++) {
        if (i >= s.length) unread()
        if (s[i] === '\\') i++
        else if (s[i] === '(') open++
        else if (s[i] === ')') open--
      }
      return null
    }
    if (closes('<')) {
      const close = s.indexOf('>', i)
      if (close < 0) unread()
      i = close + 1
      return null
    }
    const token = match(TOKEN)
    if (!token) unread()
    if (token.startsWith('/')) return token
    if (/^\d+$/.test(token) && match(REF_TAIL) !== null) return { ref: Number(token) }
    if (/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(token)) return Number(token)
    return token === 'true' || token === 'false' || token === 'null' ? null : unread()
  }
  return { value: value(0), end: i }
}

const dictOf = (v: Value | undefined): Map<string, Value> => (v instanceof Map ? v : unread())
const numberOf = (v: Value | undefined): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : unread())
const refOf = (v: Value | undefined): number => (typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Map) ? v.ref : unread())

/** The `N G obj` at `at`: its value, and where its stream's bytes start when it has one. */
async function objectAt(src: Source, at: number, num: number | null): Promise<{ value: Value; stream: number | null }> {
  const attempt = async (window: number) => {
    const s = (await src.read(at, Math.min(window, src.size - at))).toString('latin1')
    const head = /^\s*(\d+)\s+\d+\s+obj/.exec(s)
    if (head === null || (num !== null && Number(head[1]) !== num)) unread()
    const { value, end } = parse(s, head[0].length, src.check)
    // The value must be followed by its end, so one cut off by the window (or the file) is never taken as whole.
    const tail = /\s*(endobj|stream(\r\n|\n))/y
    tail.lastIndex = end
    const after = tail.exec(s)
    if (after === null) unread()
    return { value, stream: after[1] === 'endobj' ? null : at + tail.lastIndex }
  }
  try {
    return await attempt(4096)
  } catch (e) {
    if (!(e instanceof Unread) || src.size - at <= 4096) throw e
    return attempt(PDF_OBJECT_MAX)
  }
}

/** A stream's decoded bytes: none or `FlateDecode`, with the PNG predictors cross-reference streams use. */
async function decode(src: Source, dict: Map<string, Value>, at: number, length: number, max: number): Promise<Buffer> {
  if (length > PDF_STREAM_PACKED_MAX) unread()
  const raw = await src.read(at, length)
  const one = (v: Value | undefined) => (Array.isArray(v) && v.length === 1 ? v[0] : v)
  const filter = one(dict.get('/Filter'))
  if (filter === undefined) return raw.length > max ? unread() : raw
  if (filter !== '/FlateDecode') unread()
  const data = src.inflate(raw, max)
  const parms = one(dict.get('/DecodeParms'))
  const predictor = parms instanceof Map && parms.has('/Predictor') ? numberOf(parms.get('/Predictor')) : 1
  if (predictor === 1) return data
  const columns = parms instanceof Map && parms.has('/Columns') ? numberOf(parms.get('/Columns')) : 1
  if (predictor < 10 || columns < 1 || data.length % (columns + 1) !== 0) unread()
  const out = Buffer.alloc((data.length / (columns + 1)) * columns)
  for (let row = 0, to = 0, n = 1; row < data.length; row += columns + 1, n++) {
    if (n % 1024 === 0) src.check()
    const kind = data[row]!
    if (kind > 2) unread() // none, sub and up are what writers use
    for (let c = 0; c < columns; c++, to++) {
      const before = kind === 1 ? (c > 0 ? out[to - 1]! : 0) : kind === 2 && to >= columns ? out[to - columns]! : 0
      out[to] = (data[row + 1 + c]! + before) & 0xff
    }
  }
  return out
}

/** Where an object is: at a byte, or `index` in the object stream `in`; `free`, or not this section's to say. */
type Entry = { at: number } | { in: number; index: number } | 'free' | undefined
type Section = { trailer: Map<string, Value>; find: (num: number) => Promise<Entry> }

/** A classic `xref` table: only its subsection headers are read, then the one 20-byte line asked for. */
async function tableSection(src: Source, at: number): Promise<Section> {
  const subsections: { first: number; count: number; at: number }[] = []
  let pos = at + 4
  for (;;) {
    const s = (await src.read(pos, Math.min(64, src.size - pos))).toString('latin1')
    const head = /^\s*(\d+) +(\d+) *(\r\n|\r|\n)/.exec(s)
    if (head !== null) {
      const sub = { first: Number(head[1]), count: Number(head[2]), at: pos + head[0].length }
      subsections.push(sub)
      pos = sub.at + sub.count * 20
      continue
    }
    const trailer = /^\s*trailer/.exec(s)
    if (trailer === null) unread()
    pos += trailer[0].length
    break
  }
  const trailer = dictOf(parse((await src.read(pos, Math.min(65536, src.size - pos))).toString('latin1'), 0, src.check).value)
  return {
    trailer,
    async find(num) {
      const sub = subsections.find((x) => num >= x.first && num < x.first + x.count)
      if (sub === undefined) return undefined
      const line = /^(\d{10}) \d{5} ([nf])[\r\n ]{2}$/.exec((await src.read(sub.at + (num - sub.first) * 20, 20)).toString('latin1'))
      if (line === null) unread()
      return line[2] === 'f' ? 'free' : { at: Number(line[1]) }
    },
  }
}

/** A cross-reference stream (PDF 1.5). */
async function streamSection(src: Source, at: number): Promise<Section> {
  const object = await objectAt(src, at, null)
  const dict = dictOf(object.value)
  if (dict.get('/Type') !== '/XRef' || object.stream === null) unread()
  const data = await decode(src, dict, object.stream, numberOf(dict.get('/Length')), INFLATED_MAX / 2)
  const w = dict.get('/W')
  if (!Array.isArray(w) || w.length !== 3) unread()
  const widths = w.map(numberOf)
  const [a, b, c] = widths as [number, number, number]
  const width = a + b + c
  const index = dict.get('/Index') ?? [0, numberOf(dict.get('/Size'))]
  if (!Array.isArray(index) || index.length % 2 !== 0 || widths.some((n) => n > 6) || width === 0) unread()
  const field = (from: number, length: number) => data.subarray(from, from + length).reduce((n, byte) => n * 256 + byte, 0)
  return {
    trailer: dict,
    async find(num) {
      let row = 0
      for (let i = 0; i < index.length; i += 2) {
        const first = numberOf(index[i])
        const count = numberOf(index[i + 1])
        if (num >= first && num < first + count) {
          const from = (row + num - first) * width
          if (from + width > data.length) unread()
          const type = a === 0 ? 1 : field(from, a)
          if (type === 1) return { at: field(from + a, b) }
          return type === 2 ? { in: field(from + a, b), index: field(from + a + b, c) } : 'free'
        }
        row += count
      }
      return undefined
    },
  }
}

async function pages(src: Source): Promise<number> {
  const tailLength = Math.min(src.size, 2048)
  const tail = (await src.read(src.size - tailLength, tailLength)).toString('latin1')
  // At the very end of the file: one cut off after an earlier revision's would otherwise answer with that revision's.
  const last = /startxref\s+(\d+)\s+%%EOF[\s\x00]*$/.exec(tail)
  if (last === null) unread()
  const read = new Map<number, Section>()
  const section = async (at: number) => {
    let found = read.get(at)
    if (found === undefined) {
      const table = (await src.read(at, 4)).toString('latin1') === 'xref'
      found = table ? await tableSection(src, at) : await streamSection(src, at)
      read.set(at, found)
    }
    return found
  }
  /** The sections, newest first. */
  async function* chain() {
    const seen = new Set<number>()
    for (let at: number | null = Number(last![1]); at !== null; ) {
      if (seen.has(at) || seen.size >= PDF_SECTIONS_MAX) unread()
      seen.add(at)
      const s: Section = await section(at)
      yield s
      at = s.trailer.has('/Prev') ? numberOf(s.trailer.get('/Prev')) : null
    }
  }
  const entry = async (num: number) => {
    for await (const s of chain()) {
      let found = await s.find(num)
      // A hybrid file's table calls an object free when its `XRefStm` holds it.
      if ((found === undefined || found === 'free') && s.trailer.has('/XRefStm')) found = (await (await section(numberOf(s.trailer.get('/XRefStm')))).find(num)) ?? found
      if (found !== undefined) return found === 'free' ? unread() : found
    }
    return unread()
  }
  /** An object that sits at a byte of its own: a stream, or its length, is never inside an object stream. */
  const direct = async (num: number) => {
    const found = await entry(num)
    return 'at' in found ? objectAt(src, found.at, num) : unread()
  }
  const object = async (num: number): Promise<Value> => {
    const found = await entry(num)
    if ('at' in found) return (await objectAt(src, found.at, num)).value
    const holder = await direct(found.in)
    const dict = dictOf(holder.value)
    if (dict.get('/Type') !== '/ObjStm' || holder.stream === null) unread()
    const length = dict.get('/Length')
    const data = await decode(src, dict, holder.stream, numberOf(typeof length === 'number' ? length : (await direct(refOf(length))).value), PDF_OBJECT_STREAM_MAX)
    const first = numberOf(dict.get('/First'))
    if (first > data.length) unread()
    const header = data.toString('latin1', 0, first).trim().split(/\s+/).map(Number)
    // Every second number is an offset from `/First`, in increasing order (ISO 32000-1, 7.5.7).
    const offsetsHold = header.every((n, i) => i % 2 === 0 || (Number.isSafeInteger(n) && n > (i === 1 ? -1 : header[i - 2]!) && n < data.length - first))
    if (!offsetsHold) unread()
    const from = header[found.index * 2 + 1]
    if (header[found.index * 2] !== num || from === undefined) unread()
    const to = header[found.index * 2 + 3]
    return parse(data.toString('latin1', first + from, to === undefined ? data.length : first + to), 0, src.check).value
  }

  let root: Value | undefined
  for await (const s of chain()) {
    root = s.trailer.get('/Root')
    if (root !== undefined) break
  }
  const tree = dictOf(await object(refOf(dictOf(await object(refOf(root))).get('/Pages'))))
  if (tree.get('/Type') !== '/Pages' || tree.has('/Parent')) unread()
  const count = tree.get('/Count')
  return numberOf(typeof count === 'number' ? count : await object(refOf(count)))
}
