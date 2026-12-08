// A saved deck's PDF preview: the session converts its `.pptx` output with LibreOffice (TDF's own build, pinned in the
// Dockerfile; Impress only, no Writer, no Java) so the chat can show the slides in its side panel.
//
// The deck is the agent's, so it's untrusted input to a big C++ parser. What stands between them:
// - a pre-flight of the zip (`preflight`): no embedded objects, ActiveX or macros, no link out of the package but a
//   web or mail hyperlink, no zip64, encryption or odd compression, and a cap on what it unzips to;
// - a private copy (0700 temp folder, checked against the saved hash), converted under bubblewrap with no network, its
//   own pid and IPC namespaces and a fresh profile, under an address-space cap and a time limit, as the session's own user
//   (so nothing it can reach is more than the agent's own Bash reaches);
// - macros off and locked in LibreOffice's own config (runner/libreoffice/inhouse.xcd).
// A deck that fails any of it has no preview ("Download it to open in PowerPoint"); it's still saved as it is.
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import type { FileHandle } from 'node:fs/promises'
import { PREVIEW_PAGES_MAX } from '../../../shared/protocol/index.ts'
import { chunksOf } from './safe-dir.ts'

export const SOFFICE = '/opt/libreoffice26.8/program/soffice'
export const BWRAP = '/usr/bin/bwrap'
export const PRLIMIT = '/usr/bin/prlimit'
/** A conversion past this is killed (the 60-slide spike deck took about 7 s). */
export const CONVERT_TIMEOUT_MS = 60_000
/** soffice's address space (the 60-slide spike deck peaked near 440 MB of RSS; 512 MiB of address space crashes it). */
export const CONVERT_MEMORY_BYTES = 1024 * 1024 * 1024
/** Decks previewed per run: past it a deck is saved with no preview, so a run's end isn't held up by many conversions. */
export const PREVIEWS_PER_RUN = 5
/** The most a deck may unzip to (its central directory's word, checked before LibreOffice reads a byte of it). */
export const UNZIPPED_MAX_BYTES = 256 * 1024 * 1024
/** Entries in a deck's zip. */
export const ZIP_ENTRIES_MAX = 10_000
/** One relationships part, unzipped: python-pptx writes a few KB. */
const RELS_MAX_BYTES = 1024 * 1024

/** LibreOffice's PDF export: pictures at 150 dpi and JPEG quality 80, no hidden slides, no notes pages. */
const PDF_FILTER = 'pdf:impress_pdf_Export:' + JSON.stringify({
  ReduceImageResolution: { type: 'boolean', value: 'true' },
  MaxImageResolution: { type: 'long', value: '150' },
  Quality: { type: 'long', value: '80' },
  ExportHiddenSlides: { type: 'boolean', value: 'false' },
  ExportNotesPages: { type: 'boolean', value: 'false' },
})

export type PreviewResult = { kind: 'pdf'; pdf: Uint8Array; pages: number } | { kind: 'none'; reason: string }
/** Makes the preview of the deck open at `fh` (`bytes` long, hashing to `sha256`); a PDF over `maxBytes` is none. */
export type Preview = (fh: FileHandle, bytes: number, sha256: string, maxBytes: number, signal?: AbortSignal) => Promise<PreviewResult>

/**
 * Why a deck isn't converted, or null when its zip is plain: read from its central directory and its relationship parts
 * only, never trusting a local header's sizes. `read(offset, length)` reads the file.
 */
export async function preflight(size: number, read: (offset: number, length: number) => Promise<Uint8Array>): Promise<string | null> {
  // The end-of-central-directory record: in the last 22 bytes plus a comment of up to 64 KiB.
  const tailLength = Math.min(size, 22 + 0xffff)
  const tail = Buffer.from(await read(size - tailLength, tailLength))
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) return 'not a zip'
  const entries = tail.readUInt16LE(eocd + 10)
  const cdSize = tail.readUInt32LE(eocd + 12)
  const cdOffset = tail.readUInt32LE(eocd + 16)
  if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return 'zip64'
  if (tail.readUInt16LE(eocd + 4) !== 0 || tail.readUInt16LE(eocd + 6) !== 0 || tail.readUInt16LE(eocd + 8) !== entries) return 'split zip'
  if (entries > ZIP_ENTRIES_MAX) return 'too many entries'
  if (cdOffset + cdSize > size - tailLength + eocd) return 'bad central directory'
  const cd = Buffer.from(await read(cdOffset, cdSize))
  let at = 0
  let unzipped = 0
  const rels: { name: string; method: number; compressed: number; length: number; local: number }[] = []
  for (let n = 0; n < entries; n++) {
    if (at + 46 > cd.length || cd.readUInt32LE(at) !== 0x02014b50) return 'bad central directory'
    const flags = cd.readUInt16LE(at + 8)
    const method = cd.readUInt16LE(at + 10)
    const compressed = cd.readUInt32LE(at + 20)
    const length = cd.readUInt32LE(at + 24)
    const nameLength = cd.readUInt16LE(at + 28)
    const extraLength = cd.readUInt16LE(at + 30)
    const commentLength = cd.readUInt16LE(at + 32)
    const local = cd.readUInt32LE(at + 42)
    if (at + 46 + nameLength > cd.length) return 'bad central directory'
    const name = cd.subarray(at + 46, at + 46 + nameLength).toString('latin1')
    at += 46 + nameLength + extraLength + commentLength
    if (compressed === 0xffffffff || length === 0xffffffff || local === 0xffffffff) return 'zip64'
    if (flags & 0x1) return 'encrypted'
    if (method !== 0 && method !== 8) return 'compression'
    unzipped += length
    if (unzipped > UNZIPPED_MAX_BYTES) return 'too big unzipped'
    const lower = name.toLowerCase()
    if (lower.startsWith('ppt/embeddings/')) return 'embedded object'
    if (lower.startsWith('ppt/activex/')) return 'activex'
    if (lower.endsWith('vbaproject.bin')) return 'macros' // python-pptx's own printer settings are a .bin too: those stay
    if (lower.endsWith('.rels')) rels.push({ name, method, compressed, length, local })
  }
  for (const r of rels) {
    if (r.length > RELS_MAX_BYTES || r.compressed > RELS_MAX_BYTES) return 'relationships too big'
    const header = Buffer.from(await read(r.local, 30))
    if (header.readUInt32LE(0) !== 0x04034b50) return 'bad local header'
    const start = r.local + 30 + header.readUInt16LE(26) + header.readUInt16LE(28)
    if (start + r.compressed > cdOffset) return 'bad local header'
    const raw = await read(start, r.compressed)
    let xml: string
    try {
      const body = r.method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: RELS_MAX_BYTES })
      if (body.length !== r.length) return 'relationships size'
      xml = body.toString('utf8')
    } catch {
      return 'relationships unreadable'
    }
    const why = outsideLinks(xml)
    if (why !== null) return why
  }
  return null
}

const HYPERLINK = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink'

/**
 * Why a relationships part points out of the package, or null: a `TargetMode` other than `Internal` is allowed only on a
 * hyperlink to http(s) or mailto (written as such, no character references). No DOCTYPE or entities at all.
 */
export function outsideLinks(xml: string): string | null {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return 'doctype'
  for (const m of xml.matchAll(/<(?:[\w.-]+:)?Relationship\b([^>]*)>/g)) {
    const attrs = new Map<string, string>()
    for (const a of (m[1] ?? '').matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs.set(a[1] ?? '', a[2] ?? a[3] ?? '')
    const mode = attrs.get('TargetMode')
    if (mode === undefined || mode === 'Internal') continue
    if (attrs.get('Type') !== HYPERLINK || !/^(https?:\/\/|mailto:)/i.test(attrs.get('Target') ?? '')) return 'external link'
  }
  return null
}

/** The pages of a PDF LibreOffice wrote: the largest `/Count` of a `/Type /Pages` node, else its `/Type /Page` objects. */
export function pdfPages(pdf: Uint8Array): number {
  const text = Buffer.from(pdf.buffer, pdf.byteOffset, pdf.byteLength).toString('latin1')
  let most = 0
  for (const m of text.matchAll(/<<((?:(?!<<|>>)[\s\S])*?\/Type\s*\/Pages\b(?:(?!<<|>>)[\s\S])*?)>>/g)) {
    const count = /\/Count\s+(\d+)/.exec(m[1] ?? '')
    if (count) most = Math.max(most, Number(count[1]))
  }
  if (most === 0) most = (text.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length
  return most
}

/** The bubblewrap and soffice command line that converts `deck` (in `dir`) into `dir/out`. */
export function convertArgs(dir: string, deck: string): string[] {
  return [
    '--unshare-net', '--unshare-pid', '--unshare-ipc', '--die-with-parent', '--new-session',
    '--ro-bind', '/', '/', '--tmpfs', '/tmp', '--bind', dir, dir, '--dev', '/dev', '--proc', '/proc',
    '--setenv', 'HOME', '/tmp',
    '--', PRLIMIT, `--as=${CONVERT_MEMORY_BYTES}`, '--',
    SOFFICE, '--headless', '--norestore', '--nologo', '--nodefault', '--nolockcheck',
    '-env:UserInstallation=file:///tmp/profile', '--convert-to', PDF_FILTER, '--outdir', join(dir, 'out'), deck,
  ]
}

/**
 * The session's preview maker: at most `PREVIEWS_PER_RUN` decks per run (one call per run), each converted as the
 * module's header says. Never throws for a deck's sake; a cut (`signal`) is none, and the caller sees the signal.
 */
export function createPreview(deps: {
  log: (entry: Record<string, unknown>) => void
  spawnConvert?: (args: string[], signal?: AbortSignal) => Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  tmp?: string
}): Preview {
  const run = deps.spawnConvert ?? spawnConvert
  let made = 0
  return async (fh, bytes, sha256, maxBytes, signal) => {
    if (made >= PREVIEWS_PER_RUN) return { kind: 'none', reason: 'previews per run' }
    made++
    const started = Date.now()
    const dir = await mkdtemp(join(deps.tmp ?? tmpdir(), 'deck-'))
    try {
      // A private copy of the bytes that were saved: a deck that changed since doesn't match the hash and has no preview.
      const deck = join(dir, 'deck.pptx')
      const copy = await open(deck, 'wx', 0o600)
      const hash = createHash('sha256')
      try {
        let at = 0
        for await (const piece of chunksOf(fh, bytes)) {
          if (signal?.aborted) return { kind: 'none', reason: 'cut' }
          hash.update(piece)
          // A write may take less than it's given: go on from where it stopped, and never loop on one that takes nothing.
          for (let done = 0; done < piece.length;) {
            const { bytesWritten } = await copy.write(piece, done, piece.length - done, at + done)
            if (bytesWritten <= 0) throw new Error('wrote nothing')
            done += bytesWritten
          }
          at += piece.length
        }
      } finally {
        await copy.close()
      }
      if (hash.digest('hex') !== sha256) return { kind: 'none', reason: 'changed' }
      const own = await open(deck, 'r')
      let refused: string | null
      try {
        refused = await preflight(bytes, async (offset, length) => {
          const buf = Buffer.alloc(length)
          const { bytesRead } = await own.read(buf, 0, length, offset)
          if (bytesRead !== length) throw new Error('short read')
          return buf
        })
      } catch {
        refused = 'unreadable'
      } finally {
        await own.close()
      }
      if (refused !== null) {
        deps.log({ type: 'deck_preview_refused', reason: refused })
        return { kind: 'none', reason: refused }
      }
      const exit = await run(convertArgs(dir, deck), signal)
      if (signal?.aborted) return { kind: 'none', reason: 'cut' }
      const out = join(dir, 'out', 'deck.pdf')
      const st = await stat(out).catch(() => null)
      if (exit.code !== 0 || st === null) {
        deps.log({ type: 'deck_preview_failed', code: exit.code, signal: exit.signal, ms: Date.now() - started })
        return { kind: 'none', reason: 'convert' }
      }
      if (st.size > maxBytes) return { kind: 'none', reason: 'too big' }
      const pdf = new Uint8Array(await readFile(out))
      const pages = pdfPages(pdf)
      if (pages < 1 || pages > PREVIEW_PAGES_MAX || Buffer.from(pdf.subarray(0, 5)).toString('latin1') !== '%PDF-') return { kind: 'none', reason: 'not a pdf' }
      deps.log({ type: 'deck_preview_made', ms: Date.now() - started, bytes: pdf.length, pages })
      return { kind: 'pdf', pdf, pages }
    } catch (e) {
      deps.log({ type: 'deck_preview_failed', error: e instanceof Error ? e.name : 'unknown' })
      return { kind: 'none', reason: 'error' }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch((e: unknown) => deps.log({ type: 'deck_preview_cleanup_failed', error: e instanceof Error ? e.name : 'unknown' }))
    }
  }
}

/** Runs bubblewrap with no stdin and its output dropped, killed (with soffice, `--die-with-parent`) past the timeout or on `signal`. */
function spawnConvert(args: string[], signal?: AbortSignal): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve) => {
    const child = spawn(BWRAP, args, { stdio: 'ignore', timeout: CONVERT_TIMEOUT_MS, killSignal: 'SIGKILL', env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }, ...(signal ? { signal } : {}) })
    child.on('error', () => resolve({ code: null, signal: null })) // an abort or a missing binary (a later `close` changes nothing)
    child.on('close', (code, sig) => resolve({ code, signal: sig }))
  })
}
