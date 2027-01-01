// Saving `outputs/` and restoring the chat's files. Ways it could fail, written first:
// - a name the proxy refuses (`#`) is sent anyway and fails as `save_failed`, or is refused instead of saved under
//   `No.`, or a name it can carry (spaces, unicode) is refused; an encoded name doesn't decode back to the file's
//   own; a rewritten name overwrites another file's, or its local rename overwrites one, or `file_saved` names the old path;
// - a file over the size cap is read or sent; the count cap lets one more through; a type is taken from the name, not
//   the bytes; a symlink is followed;
// - an unchanged file (or one just restored) is saved again;
// - a restore writes outside `inputs/` and `outputs/` (`..`, absolute), goes past its size cap, or takes a body longer
//   than its listing said;
// - a failed upload throws out of save instead of becoming a refusal;
// - a symlink the agent planted leads a save to read, or a restore to write, outside `inputs/` and `outputs/`: the
//   folder itself, a folder under it, the restore's temp name, the target (and a symlink there passes the skip check);
// - a hard link to a file elsewhere is saved, or the read isn't checked against what lstat saw;
// - thousands of refusals or left-out names flood the stream or break the schema;
// - HTML or SVG behind a comment, a processing instruction or another tag sniffs as text;
// - a folder under outputs/ that can't be opened (chmod 000) is skipped without a notice;
// - a FIFO swapped in between lstat and the open hangs the read;
// - a Markdown or text file that opens with a tag is taken for HTML;
// - a stop's deadline is checked only between files (not in the walk, nor between a read and its upload), or a restore
//   ignores it, or a cut restore leaves a half-written temp file.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { appendFileSync, chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fc, it } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect, vi } from 'vitest'
import { RunEventBody, type FileCaps } from '../../../shared/protocol/index.ts'
import { LEFT_OUT_MAX, REFUSALS_MAX, capLeftOut, createFiles, filesPath, localPath, snapshotOutputs } from '../../src/files/files.ts'
import { LEND_MAX_BYTES, createLend, type Files } from '../../src/files/lend.ts'
import { closeDir, openDir, openFileIn, readPrefix } from '../../src/files/safe-dir.ts'
import { sniffType } from '../../../shared/files/sniff.ts'
import { HTML_STAMP } from '../../../shared/files/safe-markup.ts'
import { badProxyPath, createProxy } from '../../src/proxy/server.ts'
import { PROXY_URL, fakeEgress, type FakeEgress } from '../run/support/fake-egress.ts'
import { PPTX_TYPE, PREVIEW_MAX_BYTES } from '../../../shared/files/preview.ts'
import type { Preview, PreviewResult } from '../../src/files/convert.ts'
import { deck, zip, type ZipEntry } from './support/zip.ts'
import { streamPdf, tablePdf, tree, updated } from './support/pdf.ts'
import { countParts } from '../../src/files/parts.ts'

// Runs right after each read of a file being saved, so a test can cut a save between the read and the hash.
const afterRead = vi.hoisted(() => ({ fn: null as (() => void) | null, onOpen: null as (() => void) | null, opened: 0 }))
vi.mock('../../src/files/safe-dir.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/files/safe-dir.ts')>()
  return {
    ...real,
    openFileIn: async (...args: Parameters<typeof real.openFileIn>) => {
      afterRead.opened++
      afterRead.onOpen?.()
      return real.openFileIn(...args)
    },
    readPrefix: async (...args: Parameters<typeof real.readPrefix>) => {
      const body = await real.readPrefix(...args)
      afterRead.fn?.()
      return body
    },
  }
})

// A restore's temp file (opened `wx`) whose writes take only part of what they are given ('short') or nothing ('zero').
const writes = vi.hoisted(() => ({ mode: null as 'short' | 'zero' | null }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const fh = await real.open(...args)
      if (args[1] !== 'wx') return fh
      return new Proxy(fh, {
        get(target, key) {
          if (key === 'write') {
            return async (buf: Uint8Array, offset: number, length: number) => {
              if (writes.mode === 'zero') return { bytesWritten: 0, buffer: buf }
              return target.write(buf, offset, writes.mode === 'short' ? Math.max(1, Math.floor(length / 3)) : length)
            }
          }
          const v = Reflect.get(target, key)
          return typeof v === 'function' ? v.bind(target) : v
        },
      })
    },
  }
})

const PDF = Buffer.from('%PDF-1.7\n%test\n')
/** SHA-256 of the fixtures' bytes, worked out with `shasum -a 256` (not by the code under test). */
const PDF_SHA = 'c8268d253e803393702f74a502278d92bed7fb8657a04c4c10259173c3e9e3b1'
const CSV_SHA = '492d5ea496056f1a6a6592241032fab764c321596317930b4fa0e1e8bc3b7470'
const PDF_MORE_SHA = '65c0faf3dbb71dbe2ab7fb02848654a14271fd637f0729503814dc6a305f441d'
const GIF = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0xff, 0xff, 0xff, 0x00, 0x00, 0x00, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b])
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const caps = (over: Partial<FileCaps> = {}): FileCaps => ({
  maxFileBytes: 1000,
  maxFilesPerTurn: 10,
  maxRestoreBytes: 1000,
  allowedTypes: ['application/pdf', 'image/png', 'text/csv', 'text/plain'],
  ...over,
})

let cwd: string
/** A folder outside the work folder, as anything else the session's user can read or write. */
let elsewhere: string
let egress: FakeEgress
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'runner-files-'))
  elsewhere = mkdtempSync(join(tmpdir(), 'runner-elsewhere-'))
  egress = fakeEgress()
})
afterEach(() => {
  afterRead.fn = null
  afterRead.onOpen = null
  writes.mode = null
  rmSync(cwd, { recursive: true, force: true })
  rmSync(elsewhere, { recursive: true, force: true })
})

function files(c: FileCaps = caps(), preview?: Preview | null) {
  const logs: Record<string, unknown>[] = []
  return { f: createFiles({ fetch: egress.fetch, proxyUrl: PROXY_URL, cwd, caps: c, log: (e) => logs.push(e), ...(preview === undefined ? {} : { preview }) }), logs }
}

/** Lends as an image tool's call does: what was sent is a working file. */
const lendOf = (f: Files) => {
  const lend = createLend({ fetch: (url, init) => egress.fetch(url, init), proxyUrl: PROXY_URL, cwd, log: () => undefined, files: () => f, before: () => new Map() })
  return async (path: string) => {
    const sent = await lend.send(path)
    if (sent === 'sent') lend.leaveOut(path)
    return sent
  }
}

async function saveAll(c: FileCaps = caps(), before = new Map<string, string>()) {
  const events: RunEventBody[] = []
  await files(c).f.save(before, (e) => void events.push(e))
  return events
}

const out = (name: string, body: Uint8Array | string) => {
  const p = join(cwd, 'outputs', name)
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, body)
}

describe('names through /files/', () => {
  // Segments the proxy can carry: no '#', no '\', not '.' or '..', not empty, no unpaired surrogate, and no control
  // character: NUL to U+001F, DEL (U+007F) and U+0080 to U+009F (the shared name rule, app/shared/files/names.ts).
  // At most 12 characters, so far under the 255-byte segment limit.
  const CONTROLS = /[\u0000-\u001f\u007f\u0080-\u009f]/
  const segment = fc
    .string({ unit: 'binary', minLength: 1, maxLength: 12 })
    .filter((s) => !s.includes('/') && !s.includes('#') && !s.includes('\\') && s !== '.' && s !== '..' && s.isWellFormed() && !CONTROLS.test(s))

  it.prop([fc.array(segment, { minLength: 1, maxLength: 4 })])('a carriable name encodes to a path the proxy takes, which decodes back to the name', (segs) => {
    const p = filesPath(segs.join('/'))
    expect(p).not.toBeNull()
    expect(badProxyPath(p!)).toBe(false)
    expect(p!.slice('/files/'.length).split('/').map(decodeURIComponent)).toEqual(segs)
  })

  it.prop([fc.array(segment, { minLength: 1, maxLength: 3 }), fc.constantFrom('#', 'a#b', '\\', '..', '.', '', '\ud800', '\u0000', 'a\u001fb', '\u007f', 'c\u0085', 'x'.repeat(256))])(
    'a name with a segment the proxy cannot carry gets no path',
    (segs, bad) => {
      expect(filesPath([...segs, bad].join('/'))).toBeNull()
    },
  )

  it('saves names with spaces and unicode under their own names, and a # as No. (the proxy still never sees one)', async () => {
    out('quarterly report.pdf', PDF)
    out('résumé ✓ 日本.pdf', PDF)
    out('issue #4.pdf', PDF)
    const events = await saveAll()
    expect(events).toEqual([
      { type: 'file_saved', path: 'outputs/issue No. 4.pdf', bytes: PDF.length, contentType: 'application/pdf', sha256: PDF_SHA },
      { type: 'file_saved', path: 'outputs/quarterly report.pdf', bytes: PDF.length, contentType: 'application/pdf', sha256: PDF_SHA },
      { type: 'file_saved', path: 'outputs/résumé ✓ 日本.pdf', bytes: PDF.length, contentType: 'application/pdf', sha256: PDF_SHA },
    ])
    expect([...egress.files.keys()].sort()).toEqual(['outputs/issue No. 4.pdf', 'outputs/quarterly report.pdf', 'outputs/résumé ✓ 日本.pdf'])
    expect(egress.calls.some((c) => c.includes('#') || c.includes('%23'))).toBe(false)
  })

  it('the agent\'s own file is renamed to the saved name, so the next turn finds it there; a second save does not save it again', async () => {
    out('Invoice #1042.pdf', PDF)
    out('Invoice #.pdf', Buffer.concat([PDF, Buffer.from('more')]))
    const { f } = files()
    const events: RunEventBody[] = []
    await f.save(new Map(), (e) => void events.push(e))
    expect(events.map((e) => (e.type === 'file_saved' ? e.path : e.type))).toEqual(['outputs/Invoice No.pdf', 'outputs/Invoice No. 1042.pdf'])
    expect(existsSync(join(cwd, 'outputs', 'Invoice No. 1042.pdf'))).toBe(true)
    expect(existsSync(join(cwd, 'outputs', 'Invoice #1042.pdf'))).toBe(false)
    expect(existsSync(join(cwd, 'outputs', 'Invoice No.pdf'))).toBe(true)
    const before = egress.calls.length
    const again: RunEventBody[] = []
    await f.save(new Map(), (e) => void again.push(e))
    expect(again).toEqual([])
    expect(egress.calls.length).toBe(before)
  })

  it('a # in a folder name is refused as bad_name, as before: only the file is renamed, so a folder would disagree with the disk', async () => {
    out('Q #1/Order #7.pdf', PDF)
    out('Q #1/plain.pdf', PDF)
    expect(await saveAll()).toEqual([
      { type: 'file_refused', path: 'outputs/Q #1/Order #7.pdf', reason: 'bad_name', bytes: PDF.length },
      { type: 'file_refused', path: 'outputs/Q #1/plain.pdf', reason: 'bad_name', bytes: PDF.length },
    ])
    expect(egress.files.size).toBe(0)
    expect(existsSync(join(cwd, 'outputs', 'Q #1', 'Order #7.pdf'))).toBe(true)
    // A # in the file's own name inside a clean folder is fine.
    out('Q1/Order #7.pdf', PDF)
    expect((await saveAll()).map((e) => (e.type === 'file_saved' ? e.path : e.type))).toContain('outputs/Q1/Order No. 7.pdf')
  })

  it('a # file never overwrites a file with the saved name in the same run: the # file is refused, the server copy is the other one\'s', async () => {
    const more = Buffer.concat([PDF, Buffer.from('more')])
    out('a No. 1.pdf', PDF)
    out('a #1.pdf', more)
    const events = await saveAll()
    expect(events).toEqual([
      { type: 'file_refused', path: 'outputs/a #1.pdf', reason: 'bad_name', bytes: more.length },
      { type: 'file_saved', path: 'outputs/a No. 1.pdf', bytes: PDF.length, contentType: 'application/pdf', sha256: PDF_SHA },
    ])
    expect(Buffer.from(egress.files.get('outputs/a No. 1.pdf')!.body)).toEqual(PDF)
    expect(readFileSync(join(cwd, 'outputs', 'a No. 1.pdf'))).toEqual(PDF)
    expect(readFileSync(join(cwd, 'outputs', 'a #1.pdf'))).toEqual(more)
  })

  it('a # file never overwrites a restored file with the saved name: no upload, no rename, the server copy is unchanged', async () => {
    const more = Buffer.concat([PDF, Buffer.from('more')])
    egress.files.set('outputs/a No. 1.pdf', { body: PDF })
    out('a No. 1.pdf', PDF) // as restored, so unchanged
    const before = await snapshotOutputs(cwd)
    out('a #1.pdf', more)
    const calls = egress.calls.length
    expect(await saveAll(caps(), before)).toEqual([{ type: 'file_refused', path: 'outputs/a #1.pdf', reason: 'bad_name', bytes: more.length }])
    expect(egress.calls.length).toBe(calls)
    expect(Buffer.from(egress.files.get('outputs/a No. 1.pdf')!.body)).toEqual(PDF)
    expect(readFileSync(join(cwd, 'outputs', 'a No. 1.pdf'))).toEqual(PDF)
    expect(readFileSync(join(cwd, 'outputs', 'a #1.pdf'))).toEqual(more)
  })

  it('a name still refused after the rewrite (a backslash beside the #) is refused with its own path', async () => {
    out('odd\\name #1.pdf', PDF)
    expect(await saveAll()).toEqual([{ type: 'file_refused', path: 'outputs/odd\\name #1.pdf', reason: 'bad_name', bytes: PDF.length }])
    expect(egress.files.size).toBe(0)
  })
})

describe('saving outputs/', () => {
  it('applies the caps: size per file (never read), count per run, type by magic bytes', async () => {
    out('a.pdf', PDF)
    out('b-really-a-png.pdf', PNG)
    out('c.exe', Buffer.from([0x4d, 0x5a, 0x00, 0x00]))
    out('d.pdf', Buffer.concat([PDF, Buffer.alloc(2000, 0x20)]))
    out('e.csv', 'a,b\n1,2\n')
    out('f.txt', 'hello')
    const events = await saveAll(caps({ maxFilesPerTurn: 2, allowedTypes: ['application/pdf', 'text/csv', 'text/plain'] }))
    expect(events).toEqual([
      { type: 'file_saved', path: 'outputs/a.pdf', bytes: PDF.length, contentType: 'application/pdf', sha256: PDF_SHA },
      { type: 'file_refused', path: 'outputs/b-really-a-png.pdf', reason: 'type_not_allowed', bytes: PNG.length },
      { type: 'file_refused', path: 'outputs/c.exe', reason: 'type_not_allowed', bytes: 4 },
      { type: 'file_refused', path: 'outputs/d.pdf', reason: 'too_large', bytes: PDF.length + 2000 },
      { type: 'file_saved', path: 'outputs/e.csv', bytes: 8, contentType: 'text/csv', sha256: CSV_SHA },
      { type: 'file_refused', path: 'outputs/f.txt', reason: 'too_many', bytes: 5 },
    ])
    expect(egress.files.get('outputs/e.csv')?.contentType).toBe('text/csv')
  })

  it('sends an HTML file with the no-network CSP stamped in and an SVG cleaned, hashed as sent; an SVG whose root is not svg is refused', async () => {
    out('dash.html', '<p>hi</p>')
    out('logo.svg', '<svg onload="x"><script>alert(1)</script><rect width="1"/></svg>')
    out('fake.svg', '<!DOCTYPE svg><html><script>x</script></html>')
    const events = await saveAll(caps({ allowedTypes: ['text/html', 'image/svg+xml'] }))
    // The stamped page and the cleaned drawing, as the Worker stores them (safe-markup.ts); hashes by `shasum -a 256`.
    const page = `${HTML_STAMP}<p>hi</p>`
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1"/></svg>'
    expect(events).toEqual([
      { type: 'file_saved', path: 'outputs/dash.html', bytes: page.length, contentType: 'text/html', sha256: '964dbaf6559f0d790d98c2d7e0daba3b9ebb71e2229bbab745f7b0c791925d08' },
      { type: 'file_refused', path: 'outputs/fake.svg', reason: 'type_not_allowed', bytes: 45 },
      { type: 'file_saved', path: 'outputs/logo.svg', bytes: svg.length, contentType: 'image/svg+xml', sha256: 'bf51d68275a0d383d09f89545ba447ce07f1b73c845d0a29862ed25292490bc5' },
    ])
    expect(new TextDecoder().decode(egress.files.get('outputs/dash.html')!.body)).toBe(page)
    expect(new TextDecoder().decode(egress.files.get('outputs/logo.svg')!.body)).toBe(svg)
  })

  it('an HTML file over the 5 MiB markup cap is refused as too large, never sent', async () => {
    out('big.html', `<p>${'x'.repeat(5 * 1024 * 1024)}`)
    const events = await saveAll(caps({ maxFileBytes: 20_971_520, allowedTypes: ['text/html'] }))
    expect(events).toEqual([{ type: 'file_refused', path: 'outputs/big.html', reason: 'too_large', bytes: 5 * 1024 * 1024 + 3 }])
    expect(egress.files.has('outputs/big.html')).toBe(false)
  })

  // The cap held only for the file as written, so one at the cap went out past it once stamped
  // (and the Worker's 413 came back as a failed save); an SVG of `&` grows five times when escaped again.
  it('an HTML or SVG file under the cap that making it safe takes past the cap is refused as too large, never sent', async () => {
    const atCap = `<p>${'x'.repeat(5 * 1024 * 1024 - 3)}`
    const amps = `<svg>${'&'.repeat(1_100_000)}</svg>`
    out('edge.html', atCap)
    out('amps.svg', amps)
    const events = await saveAll(caps({ maxFileBytes: 20_971_520, allowedTypes: ['text/html', 'image/svg+xml'] }))
    expect(events).toEqual([
      { type: 'file_refused', path: 'outputs/amps.svg', reason: 'too_large', bytes: amps.length },
      { type: 'file_refused', path: 'outputs/edge.html', reason: 'too_large', bytes: atCap.length },
    ])
    expect(egress.files.size).toBe(0)
  })

  // The merge of the two rules: markup is read whole (past the 1 MiB sniffed prefix too), hashed as the safe text, and
  // counts toward the answer's total at that size; a byte after the prefix that isn't text refuses it.
  it('S-20 with S-16: an HTML file past the sniffed prefix is sent whole and stamped; bad UTF-8 after the prefix is refused', async () => {
    const big = `<p>${'x'.repeat(1_200_000)}`
    out('long.html', big)
    writeFileSync(join(cwd, 'outputs', 'bad.html'), Buffer.concat([Buffer.from(`<p>${'x'.repeat(1_100_000)}`), Buffer.from([0xff])]))
    const events = await saveAll(caps({ maxFileBytes: 20_971_520, allowedTypes: ['text/html'] }))
    const page = `${HTML_STAMP}${big}`
    expect(events).toEqual([
      { type: 'file_refused', path: 'outputs/bad.html', reason: 'type_not_allowed', bytes: 1_100_004 },
      { type: 'file_saved', path: 'outputs/long.html', bytes: page.length, contentType: 'text/html', sha256: createHash('sha256').update(page).digest('hex') },
    ])
    expect(new TextDecoder().decode(egress.files.get('outputs/long.html')!.body)).toBe(page)
  })

  it("S-20 with S-16: a markup file counts toward the answer's total at its safe size", async () => {
    // 9 bytes as written fit a 200-byte answer next to a 150-byte file; stamped, they don't.
    out('a.csv', 'x'.repeat(150))
    out('b.html', '<p>hi</p>')
    const events = await saveAll(caps({ maxFileBytes: 1000, maxAnswerBytes: 200, allowedTypes: ['text/csv', 'text/html'] }))
    expect(events.map(e => [e.type, 'path' in e ? e.path : null, 'reason' in e ? e.reason : null])).toEqual([
      ['file_saved', 'outputs/a.csv', null],
      ['file_refused', 'outputs/b.html', 'too_large'],
    ])
  })

  it('S-20 with S-16: an SVG bigger as written than what is left of the answer is saved when its safe copy fits', async () => {
    // 150 bytes saved leave 50; the SVG is over 1 KiB as written, but its comment is dropped in cleaning.
    out('a.csv', 'x'.repeat(150))
    out('b.svg', `<svg xmlns="http://www.w3.org/2000/svg"><!-- ${'n'.repeat(1024)} --></svg>`)
    const events = await saveAll(caps({ maxFileBytes: 2000, maxAnswerBytes: 200, allowedTypes: ['text/csv', 'image/svg+xml'] }))
    expect(events.map(e => [e.type, 'path' in e ? e.path : null, 'reason' in e ? e.reason : null])).toEqual([
      ['file_saved', 'outputs/a.csv', null],
      ['file_saved', 'outputs/b.svg', null],
    ])
    const saved = events.find(e => e.type === 'file_saved' && e.path === 'outputs/b.svg')
    expect(saved && 'bytes' in saved ? saved.bytes : 0).toBeLessThanOrEqual(50)
  })

  it('saves only new or changed files, in subfolders too; never follows a symlink', async () => {
    out('old.pdf', PDF)
    out('same.pdf', PDF)
    const before = await snapshotOutputs(cwd)
    out('old.pdf', Buffer.concat([PDF, Buffer.from('more')]))
    out('deep/er/new.pdf', PDF)
    symlinkSync('/etc/hosts', join(cwd, 'outputs', 'link.pdf'))
    const events = await saveAll(caps(), before)
    expect(events).toEqual([
      { type: 'file_refused', path: 'outputs/link.pdf', reason: 'type_not_allowed' },
      { type: 'file_saved', path: 'outputs/deep/er/new.pdf', bytes: PDF.length, contentType: 'application/pdf', sha256: PDF_SHA },
      { type: 'file_saved', path: 'outputs/old.pdf', bytes: PDF.length + 4, contentType: 'application/pdf', sha256: PDF_MORE_SHA },
    ])
  })

  it('a GIF is saved by its bytes; a .gif that is not one is refused', async () => {
    out('anim.gif', GIF)
    out('fake.gif', 'not a gif')
    const events = await saveAll(caps({ allowedTypes: ['image/gif', 'text/plain'] }))
    expect(events).toEqual([
      { type: 'file_saved', path: 'outputs/anim.gif', bytes: GIF.length, contentType: 'image/gif', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
      { type: 'file_refused', path: 'outputs/fake.gif', reason: 'type_not_allowed', bytes: 9 },
    ])
  })

  it('the count boundary: 50 files are saved, the 51st is too_many', async () => {
    for (let i = 0; i < 51; i++) out(`f${String(i).padStart(2, '0')}.csv`, `a,${i}\n`)
    const events = await saveAll(caps({ maxFilesPerTurn: 50 }))
    expect(events.filter((e) => e.type === 'file_saved')).toHaveLength(50)
    expect(events.filter((e) => e.type === 'file_refused')).toEqual([{ type: 'file_refused', path: 'outputs/f50.csv', reason: 'too_many', bytes: 5 }])
  })

  it("the answer's total: files up to maxAnswerBytes are saved, one past it is refused too_large, a smaller one after it still fits", async () => {
    out('a.csv', 'x'.repeat(100))
    out('b.csv', 'y'.repeat(100))
    out('c.csv', 'z'.repeat(1)) // 201 > 200: past the total with a and b saved? a+b = 200, c = 1 -> refused
    out('d.csv', '') // empty: a file of 0 bytes still fits
    const events = await saveAll(caps({ maxFileBytes: 1000, maxAnswerBytes: 200 }))
    expect(events.map((e) => [e.type, 'path' in e ? e.path : '', 'reason' in e ? e.reason : ''])).toEqual([
      ['file_saved', 'outputs/a.csv', ''],
      ['file_saved', 'outputs/b.csv', ''],
      ['file_refused', 'outputs/c.csv', 'too_large'],
      ['file_saved', 'outputs/d.csv', ''],
    ])
  })

  it('a failed upload is a save_failed refusal, never a throw', async () => {
    out('a.pdf', PDF)
    egress.fail = (m) => (m === 'PUT' ? 500 : null)
    const { f, logs } = files()
    const events: RunEventBody[] = []
    await f.save(new Map(), (e) => void events.push(e))
    expect(events).toEqual([{ type: 'file_refused', path: 'outputs/a.pdf', reason: 'save_failed', bytes: PDF.length }])
    // The log carries the failure's code, never the file's name (chat content).
    expect(logs).toEqual([{ type: 'file_save_failed', code: 'http_500' }])
  })
})

describe("the answer's budget counts what the Worker kept (S-16 round 1)", () => {
  const failing = (path: string, status = 502) => {
    const real = egress.fetch
    egress.fetch = async (url, init) => (init.method === 'PUT' && url.endsWith(path) ? new Response('{"error":"failed"}', { status }) : real(url, init))
  }
  it('a definite failure uses none of the budget: later files that exactly fill it are all saved', async () => {
    out('a.csv', 'x'.repeat(150)) // fails (502)
    out('b.csv', 'y'.repeat(100))
    out('c.csv', 'z'.repeat(100)) // b + c = 200: the whole total, and the whole count of 2
    failing('/files/outputs/a.csv')
    const events = await saveAll(caps({ maxFileBytes: 1000, maxFilesPerTurn: 2, maxAnswerBytes: 200 }))
    expect(events.map((e) => [e.type, 'path' in e ? e.path : '', 'reason' in e ? e.reason : ''])).toEqual([
      ['file_refused', 'outputs/a.csv', 'save_failed'],
      ['file_saved', 'outputs/b.csv', ''],
      ['file_saved', 'outputs/c.csv', ''],
    ])
  })

  it("the Worker's refusals are the person's reasons: 413 too_large, 415 type_not_allowed, 409 too_many; any other status is save_failed", async () => {
    for (const [status, body, reason] of [
      [413, { error: 'answer_too_large' }, 'too_large'],
      [413, { error: 'too_large' }, 'too_large'],
      [415, { error: 'type_not_allowed' }, 'type_not_allowed'],
      [409, { error: 'too_many' }, 'too_many'],
      [409, { error: 'conflict' }, 'save_failed'],
      [502, { error: 'save_failed' }, 'save_failed'],
    ] as const) {
      rmSync(join(cwd, 'outputs'), { recursive: true, force: true })
      egress = fakeEgress()
      out('a.csv', 'a,1\n')
      const real = egress.fetch
      egress.fetch = async (url, init) => (init.method === 'PUT' ? Response.json(body, { status }) : real(url, init))
      expect(await saveAll(), `${status} ${JSON.stringify(body)}`).toEqual([{ type: 'file_refused', path: 'outputs/a.csv', reason, bytes: 4 }])
    }
  })

  it('the Worker arbitrates: a 413 for the answer does not stop the next, smaller file from being tried', async () => {
    out('a.csv', 'x'.repeat(100))
    out('b.csv', 'y'.repeat(10))
    failing('/files/outputs/a.csv', 413)
    const events = await saveAll(caps({ maxFileBytes: 1000 }))
    expect(events.map((e) => [e.type, 'path' in e ? e.path : '', 'reason' in e ? e.reason : ''])).toEqual([
      ['file_refused', 'outputs/a.csv', 'too_large'],
      ['file_saved', 'outputs/b.csv', ''],
    ])
  })
})

// A saved deck's preview (src/files/convert.ts makes it; these use a stand-in). Ways it can fail, written first:
//  1. a preview is made or sent for a file that isn't a deck, or when the run's Worker takes none (below v8);
//  2. it's sent somewhere but the deck's own path, without the deck's hash, or before the deck's `file_saved`;
//  3. a refused or failed send still says pages, or nothing is said at all (the chat would wait on it);
//  4. its bytes don't count toward the answer's total, or the maker is offered more room than the answer has left.
describe("a saved deck's preview", () => {
  const DECK = Buffer.from(deck())
  const DECK_SHA = createHash('sha256').update(DECK).digest('hex')
  const PREVIEW_PDF = Buffer.from('%PDF-1.7\n<</Type/Pages/Count 2>>\n')
  const deckCaps = (over: Partial<FileCaps> = {}) => caps({ maxFileBytes: 10_000, allowedTypes: [PPTX_TYPE, 'application/pdf', 'text/csv'], ...over })
  function maker(result: PreviewResult) {
    const calls: { bytes: number; sha256: string; maxBytes: number }[] = []
    const preview: Preview = async (_fh, bytes, sha256, maxBytes) => {
      calls.push({ bytes, sha256, maxBytes })
      return result
    }
    return { calls, preview }
  }
  async function saveWith(preview: Preview | null, c = deckCaps()) {
    const events: RunEventBody[] = []
    await files(c, preview).f.save(new Map(), (e) => void events.push(e))
    return events
  }

  it('offers the maker no more room than the largest PDF the side panel opens, whatever the answer has left', async () => {
    out('q3.pptx', DECK)
    const m = maker({ kind: 'none', reason: 'test' })
    await saveWith(m.preview, deckCaps({ maxFileBytes: 4 * PREVIEW_MAX_BYTES, maxAnswerBytes: 8 * PREVIEW_MAX_BYTES }))
    expect(m.calls.map((c) => c.maxBytes)).toEqual([PREVIEW_MAX_BYTES])
  })

  it("sends the PDF to the deck's own path with the deck's hash, after its file_saved, then says its pages", async () => {
    out('q3.pptx', DECK)
    const m = maker({ kind: 'pdf', pdf: PREVIEW_PDF, pages: 2 })
    const events = await saveWith(m.preview)
    expect(events).toEqual([
      { type: 'file_saved', path: 'outputs/q3.pptx', bytes: DECK.length, contentType: PPTX_TYPE, sha256: DECK_SHA },
      { type: 'file_preview', path: 'outputs/q3.pptx', sha256: DECK_SHA, pages: 2 },
    ])
    expect(events.map((e) => RunEventBody.safeParse(e).success)).toEqual([true, true])
    expect(m.calls).toEqual([{ bytes: DECK.length, sha256: DECK_SHA, maxBytes: 10_000 }])
    expect(egress.previews.get('outputs/q3.pptx')).toEqual({ body: new Uint8Array(PREVIEW_PDF), contentType: 'application/pdf', sha256: createHash('sha256').update(PREVIEW_PDF).digest('hex'), of: DECK_SHA })
    expect(egress.files.get('outputs/q3.pptx')?.body).toEqual(new Uint8Array(DECK))
  })

  it('makes none for a file that is not a deck, and none at all when the Worker takes no previews', async () => {
    out('a.csv', 'a,1\n')
    const m = maker({ kind: 'pdf', pdf: PREVIEW_PDF, pages: 2 })
    expect((await saveWith(m.preview)).map((e) => e.type)).toEqual(['file_saved'])
    rmSync(join(cwd, 'outputs'), { recursive: true, force: true })
    out('q3.pptx', DECK)
    expect((await saveWith(null)).map((e) => e.type)).toEqual(['file_saved'])
    expect(m.calls).toEqual([])
    expect(egress.previews.size).toBe(0)
  })

  it('says null pages when the maker has none or the Worker refuses the PDF, and counts only a kept one', async () => {
    out('q3.pptx', DECK)
    const none = await saveWith(maker({ kind: 'none', reason: 'macros' }).preview)
    expect(none.at(-1)).toEqual({ type: 'file_preview', path: 'outputs/q3.pptx', sha256: DECK_SHA, pages: null })
    expect(egress.previews.size).toBe(0)
    for (const status of [409, 413, 415, 502]) {
      egress = fakeEgress()
      const real = egress.fetch
      egress.fetch = async (url, init) => (init.method === 'PUT' && init.headers?.['x-inhouse-preview-of'] !== undefined ? Response.json({ error: 'x' }, { status }) : real(url, init))
      const events = await saveWith(maker({ kind: 'pdf', pdf: PREVIEW_PDF, pages: 2 }).preview)
      expect(events.at(-1), String(status)).toEqual({ type: 'file_preview', path: 'outputs/q3.pptx', sha256: DECK_SHA, pages: null })
    }
  })

  it("offers the maker what the answer has left, and a kept preview's bytes count toward it", async () => {
    out('a.pptx', DECK)
    out('b.pptx', DECK)
    out('c.csv', 'x'.repeat(100))
    const m = maker({ kind: 'pdf', pdf: PREVIEW_PDF, pages: 2 })
    const total = 2 * DECK.length + PREVIEW_PDF.length + 50
    const events = await saveWith(m.preview, deckCaps({ maxAnswerBytes: total }))
    // a: the deck, then its preview with the room left; b: the deck fits, its preview has 50 bytes left (the stand-in sends
    // anyway, as the Worker is the one that counts); c: the CSV no longer fits.
    expect(m.calls.map((c) => c.maxBytes)).toEqual([total - DECK.length, total - DECK.length - PREVIEW_PDF.length - DECK.length])
    expect(events.map((e) => [e.type, 'path' in e ? e.path : '', 'reason' in e ? e.reason : ''])).toEqual([
      ['file_saved', 'outputs/a.pptx', ''],
      ['file_preview', 'outputs/a.pptx', ''],
      ['file_saved', 'outputs/b.pptx', ''],
      ['file_preview', 'outputs/b.pptx', ''],
      ['file_refused', 'outputs/c.csv', 'too_large'],
    ])
  })
})

describe("a saved file's sheets and pages", () => {
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  const workbookXml = (sheets: string, p = '') => `<?xml version="1.0" encoding="UTF-8"?><${p}workbook><${p}sheets>${sheets}</${p}sheets></${p}workbook>`
  const sheet = (n: number, p = '') => `<${p}sheet name="S${n}" sheetId="${n}" r:id="rId${n}"/>`
  const workbook = (xml: string, over: Partial<ZipEntry> = {}, o: { zip64?: boolean } = {}) =>
    Buffer.from(zip([{ name: '[Content_Types].xml', data: '<Types/>' }, { name: 'xl/workbook.xml', data: xml, ...over }], o))
  const three = workbookXml(sheet(1) + sheet(2) + sheet(3))

  const hidden = (n: number, state = 'hidden', name = `S${n}`) => `<sheet name="${name}" sheetId="${n}" state="${state}" r:id="rId${n}"/>`
  const long = `${'a'.repeat(65)}:`

  async function count(body: Buffer, contentType: string, signal?: AbortSignal) {
    const path = join(elsewhere, 'counted')
    writeFileSync(path, body)
    const fh = await open(path, 'r')
    try {
      return await countParts(fh, body.length, contentType, signal)
    } finally {
      await fh.close()
    }
  }

  it.each<[string, Buffer, string, number]>([
    ['a workbook', workbook(three), XLSX, 3],
    ['a workbook with prefixed names, stored', workbook(workbookXml(sheet(1, 'x:') + sheet(2, 'x:'), 'x:'), { method: 0 }), XLSX, 2],
    ['the shown sheets of a workbook with a hidden one', workbook(workbookXml(sheet(1) + sheet(2) + hidden(3))), XLSX, 2],
    ['the shown sheets of a workbook with a very hidden one', workbook(workbookXml(sheet(1) + hidden(2, 'veryHidden') + hidden(3, 'visible'))), XLSX, 2],
    ['a hidden sheet whose name holds a >', workbook(workbookXml(sheet(1) + hidden(2, 'hidden', 'a>b') + sheet(3))), XLSX, 2],
    ['a PDF with a classic table', tablePdf(tree(12)), 'application/pdf', 12],
    ['a PDF updated since: the newest page tree', updated(tablePdf(tree(12)), 2, '<< /Type /Pages /Kids [] /Count 9 >>'), 'application/pdf', 9],
    ['a PDF whose page tree is in a compressed object stream', streamPdf(7), 'application/pdf', 7],
    ['a PDF whose count is its own object in an object stream', streamPdf(7, 0, String), 'application/pdf', 7],
    ['a PDF whose count is its own object', tablePdf(['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Title (a \\) /Count 99) /Count 3 0 R >>', '4']), 'application/pdf', 4],
  ])('counts %s', async (_what, body, type, parts) => {
    expect(await count(body, type)).toBe(parts)
  })

  it.each<[string, Buffer, string]>([
    ['a truncated workbook', workbook(three).subarray(0, -30), XLSX],
    ['a workbook claiming a huge size', workbook(three, { claimedLength: 0xfffffff0 }), XLSX],
    ['a workbook that inflates past the limit', workbook(workbookXml(sheet(1) + ' '.repeat(5 * 1024 * 1024)), { claimedLength: 200 }), XLSX],
    ['a zip64 workbook', workbook(three, {}, { zip64: true }), XLSX],
    ['a zip with no workbook part', Buffer.from(zip([{ name: 'xl/styles.xml', data: three }])), XLSX],
    ['a sheet list holding a comment', workbook(workbookXml(`${sheet(1)}<!-- ${sheet(2)} -->`)), XLSX],
    ['an empty sheet list', workbook(workbookXml('')), XLSX],
    ['a workbook whose every sheet is hidden', workbook(workbookXml(hidden(1) + hidden(2, 'veryHidden'))), XLSX],
    ['a sheet in a state it does not know', workbook(workbookXml(sheet(1) + hidden(2, 'hid&#100;en'))), XLSX],
    ['a dotted namespace prefix', workbook(workbookXml(sheet(1, 'a.b:') + sheet(2, 'aXb:'), 'a.b:')), XLSX],
    ['a namespace prefix too long to take', workbook(workbookXml(sheet(1, long) + sheet(2, long), long)), XLSX],
    ['a PDF whose object stream unzips past its limit', streamPdf(7, 1024 * 1024), 'application/pdf'],
    ['a PDF whose object stream header gives no number for the count’s offset', streamPdf(7, 0, () => 'x'), 'application/pdf'],
    ['a PDF whose object stream header holds a negative offset', streamPdf(7, 0, () => '-1'), 'application/pdf'],
    ['a PDF whose object stream offsets are out of order', streamPdf(7, 0, () => '50'), 'application/pdf'],
    ['a PDF whose object stream offset is past its end', streamPdf(7, 0, () => '100000'), 'application/pdf'],
    ['a truncated PDF', tablePdf(tree(12)).subarray(0, -40), 'application/pdf'],
    ['a PDF cut off inside an update', updated(tablePdf(tree(12)), 2, '<< /Type /Pages /Count 9 >>').subarray(0, -30), 'application/pdf'],
    ['a PDF whose tables point at each other', Buffer.from('%PDF-1.7\nxref\n0 1\n0000000000 65535 f \ntrailer\n<< /Root 1 0 R /Prev 9 >>\nstartxref\n9\n%%EOF\n'), 'application/pdf'],
    ['a PDF claiming no pages', tablePdf(tree(0)), 'application/pdf'],
    ['a PDF claiming too many pages', tablePdf(tree(100_001)), 'application/pdf'],
    ['a PDF nested past the limit', tablePdf([`<< /A ${'['.repeat(10_000)}`]), 'application/pdf'],
  ])('gives no count for %s', async (_what, body, type) => {
    await expect(count(body, type)).rejects.toThrow()
  })

  it('ends a count the run has stopped', async () => {
    await expect(count(tablePdf(tree(12)), 'application/pdf', AbortSignal.abort())).rejects.toThrow()
  })

  it('says the count on file_saved; a file it cannot read is saved all the same, with none', async () => {
    out('book.xlsx', workbook(three))
    out('scan.pdf', PDF)
    const events: RunEventBody[] = []
    const { f, logs } = files(caps({ maxFileBytes: 100_000, allowedTypes: [XLSX, 'application/pdf'] }))
    await f.save(new Map(), (e) => void events.push(e))
    expect(events.map((e) => (e.type === 'file_saved' ? [e.path, e.parts] : e.type))).toEqual([['outputs/book.xlsx', 3], ['outputs/scan.pdf', undefined]])
    expect(events[1]).not.toHaveProperty('parts')
    expect(logs).toEqual([{ type: 'file_parts_unread', code: 'Unread' }])
  })
})

describe('a big file is never held whole (S-16 round 1)', () => {
  it('a 3 MiB file is typed from its first 1 MiB (no JSON.parse of the whole), hashed and sent in pieces, with its length declared', async () => {
    const size = 3 * 1024 * 1024
    const big = Buffer.alloc(size, 0x20)
    big.write('[1,2,3,', 0) // valid JSON would need the closing bracket: only the prefix is looked at, and then only by name
    out('big.json', big)
    const parsed: number[] = []
    const parse = JSON.parse
    const spy = vi.spyOn(JSON, 'parse').mockImplementation((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => {
      parsed.push(text.length)
      return parse(text, reviver)
    })
    const seen: { headers: Record<string, string>; bytes: number }[] = []
    egress.fetch = async (_url, init) => {
      if (init.method !== 'PUT') return Response.json({ files: [] })
      seen.push({ headers: init.headers ?? {}, bytes: init.body instanceof ReadableStream ? (await new Response(init.body).arrayBuffer()).byteLength : -1 })
      return Response.json({ ok: true })
    }
    try {
      const events = await saveAll(caps({ maxFileBytes: size, allowedTypes: ['application/json', 'text/plain'] }))
      expect(events).toEqual([{ type: 'file_saved', path: 'outputs/big.json', bytes: size, contentType: 'application/json', sha256: createHash('sha256').update(big).digest('hex') }])
    } finally {
      spy.mockRestore()
    }
    expect(Math.max(0, ...parsed), 'nothing parsed more than the prefix').toBeLessThanOrEqual(1024 * 1024)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.bytes, 'the body came as a stream of the whole file').toBe(size)
    expect(seen[0]!.headers['content-length']).toBe(String(size))
    expect(seen[0]!.headers['content-type']).toBe('application/json')
  })

  it('over real HTTP the declared length and every byte arrive (the proxy and the Worker need the length)', async () => {
    const size = 2 * 1024 * 1024 + 7
    const body = Buffer.alloc(size)
    for (let i = 0; i < size; i++) body[i] = 0x61 + ((i * 7) % 26)
    out('big.csv', body)
    const got: { length: string | undefined; chunked: boolean; hash: string; bytes: number }[] = []
    const server = createServer((req, res) => {
      const h = createHash('sha256')
      let bytes = 0
      req.on('data', (c: Buffer) => { h.update(c); bytes += c.length })
      req.on('end', () => {
        got.push({ length: req.headers['content-length'], chunked: req.headers['transfer-encoding'] === 'chunked', hash: h.digest('hex'), bytes })
        res.writeHead(201, { 'content-type': 'application/json' }).end('{"ok":true}')
      })
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      const { port } = server.address() as { port: number }
      const events: RunEventBody[] = []
      await createFiles({ fetch: globalThis.fetch as never, proxyUrl: `http://127.0.0.1:${port}`, cwd, caps: caps({ maxFileBytes: size }), log: () => {} }).save(new Map(), (e) => void events.push(e))
      expect(events).toEqual([{ type: 'file_saved', path: 'outputs/big.csv', bytes: size, contentType: 'text/csv', sha256: createHash('sha256').update(body).digest('hex') }])
      expect(got).toEqual([{ length: String(size), chunked: false, hash: createHash('sha256').update(body).digest('hex'), bytes: size }])
    } finally {
      await new Promise((r) => server.close(r))
    }
  })

  it('a file that grows between the hash and the upload fails the upload: the body stream errors "grew while being read", and nothing is saved', async () => {
    out('a.csv', 'a'.repeat(300_000))
    const events: RunEventBody[] = []
    const outcome: string[] = []
    egress.fetch = async (_url, init) => {
      if (!(init.body instanceof ReadableStream)) return Response.json({ files: [] })
      appendFileSync(join(cwd, 'outputs', 'a.csv'), 'more')
      // What the Worker would do with this body: read it to its end; it only answers 201 when that went clean.
      const r = await new Response(init.body).arrayBuffer().then(() => 'read', (e: unknown) => String(e))
      outcome.push(r)
      return r === 'read' ? Response.json({ ok: true }, { status: 201 }) : new Response('{"error":"length_mismatch"}', { status: 400 })
    }
    await createFiles({ fetch: egress.fetch, proxyUrl: PROXY_URL, cwd, caps: caps({ maxFileBytes: 1_000_000 }), log: () => {} }).save(new Map(), (e) => void events.push(e))
    expect(outcome).toHaveLength(1)
    expect(outcome[0]).toMatch(/grew while being read/)
    expect(events).toEqual([{ type: 'file_refused', path: 'outputs/a.csv', reason: 'save_failed', bytes: 300_000 }])
  })

  it('an early 413 from the Worker, sent with Connection: close before the body is read, reaches the person as too_large through the real proxy', async () => {
    const size = 4 * 1024 * 1024
    out('big.csv', Buffer.alloc(size, 0x61))
    const upstream = createServer((req, res) => {
      // As the Worker's egress refuses an answer that has no room: its 413 goes out at once, before any of the body is
      // read. The body is then drained before the connection closes: a socket closed on unread bytes is reset, and a
      // reset can drop the 413 before the proxy reads it, an ordering no proxy can recover from.
      res.writeHead(413, { 'content-type': 'application/json', connection: 'close' })
      res.flushHeaders()
      req.on('error', () => undefined)
      req.resume().on('end', () => res.end('{"error":"answer_too_large"}'))
    })
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r))
    const proxy = createProxy({
      upstream: new URL(`http://127.0.0.1:${(upstream.address() as AddressInfo).port}`),
      lookupUid: async () => 1001,
      tokenForUid: () => 'tok_live_run_1001_aaaaaaaa',
      log: () => {},
    })
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
    try {
      const events: RunEventBody[] = []
      const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
      await createFiles({ fetch: globalThis.fetch as never, proxyUrl, cwd, caps: caps({ maxFileBytes: size }), log: () => {} }).save(new Map(), (e) => void events.push(e))
      expect(events).toEqual([{ type: 'file_refused', path: 'outputs/big.csv', reason: 'too_large', bytes: size }])
    } finally {
      proxy.closeAllConnections()
      upstream.closeAllConnections()
      await new Promise((r) => proxy.close(r))
      await new Promise((r) => upstream.close(r))
    }
  })
})

describe('what a failure logs', () => {
  it('a missing outputs/ logs the error code and syscall, never the path', async () => {
    const { f, logs } = files()
    expect(await f.save(new Map(), () => {})).toBe(true)
    expect(logs).toEqual([{ type: 'outputs_not_a_folder', code: 'ENOENT', syscall: 'open' }])
  })
})

describe('symlinks and links the agent planted (saving)', () => {
  it('a symlinked outputs/ saves nothing from where it points', async () => {
    writeFileSync(join(elsewhere, 'secret.pdf'), PDF)
    symlinkSync(elsewhere, join(cwd, 'outputs'))
    const { f, logs } = files()
    const events: RunEventBody[] = []
    expect(await f.save(new Map(), (e) => void events.push(e))).toBe(true)
    expect(events).toEqual([])
    expect(egress.calls.filter((c) => c.startsWith('PUT'))).toEqual([])
    const folderLog = logs.find((l) => l.type === 'outputs_not_a_folder')
    // A code only: the error's message names the path.
    expect(folderLog).toEqual({ type: 'outputs_not_a_folder', code: 'not_followed' })
    expect(JSON.stringify(logs)).not.toContain(cwd)
    expect(await snapshotOutputs(cwd)).toEqual(new Map())
  })

  it('a symlinked folder under outputs/ is refused, never walked', async () => {
    writeFileSync(join(elsewhere, 'secret.pdf'), PDF)
    out('real.pdf', PDF)
    symlinkSync(elsewhere, join(cwd, 'outputs', 'sub'))
    const events = await saveAll()
    expect(events).toEqual([
      { type: 'file_refused', path: 'outputs/sub', reason: 'type_not_allowed' },
      { type: 'file_saved', path: 'outputs/real.pdf', bytes: PDF.length, contentType: 'application/pdf', sha256: PDF_SHA },
    ])
    expect(egress.files.has('outputs/sub/secret.pdf')).toBe(false)
  })

  it('a folder under outputs/ swapped for a symlink after the walk is refused, not followed', async () => {
    out('a.pdf', PDF)
    out('sub/secret.pdf', PDF)
    writeFileSync(join(elsewhere, 'secret.pdf'), Buffer.concat([PDF, Buffer.from('elsewhere')]))
    const events: RunEventBody[] = []
    // The files are saved in order: while a.pdf's event is out, the agent swaps sub/ for a symlink to elsewhere.
    await files().f.save(new Map(), (e) => {
      events.push(e)
      if (e.type === 'file_saved' && e.path === 'outputs/a.pdf') {
        renameSync(join(cwd, 'outputs', 'sub'), join(cwd, 'outputs', 'sub-moved'))
        symlinkSync(elsewhere, join(cwd, 'outputs', 'sub'))
      }
    })
    expect(events).toEqual([
      { type: 'file_saved', path: 'outputs/a.pdf', bytes: PDF.length, contentType: 'application/pdf', sha256: PDF_SHA },
      { type: 'file_refused', path: 'outputs/sub/secret.pdf', reason: 'save_failed' },
    ])
    expect(egress.files.has('outputs/sub/secret.pdf')).toBe(false)
  })

  it('a hard link to a file elsewhere is refused', async () => {
    writeFileSync(join(elsewhere, 'secret.pdf'), PDF)
    mkdirSync(join(cwd, 'outputs'))
    linkSync(join(elsewhere, 'secret.pdf'), join(cwd, 'outputs', 'linked.pdf'))
    expect(await saveAll()).toEqual([{ type: 'file_refused', path: 'outputs/linked.pdf', reason: 'type_not_allowed', bytes: PDF.length }])
    expect(egress.files.size).toBe(0)
  })

  it('the read is refused when the open file is not the one lstat saw', async () => {
    out('a.pdf', PDF)
    out('b.pdf', PDF)
    const dir = await openDir(join(cwd, 'outputs'))
    try {
      await expect(openFileIn(dir, 'a.pdf', lstatSync(join(cwd, 'outputs', 'b.pdf')))).rejects.toThrow(/not the file/)
      const fh = await openFileIn(dir, 'a.pdf', lstatSync(join(cwd, 'outputs', 'a.pdf')))
      try {
        expect(Buffer.from(await readPrefix(fh, PDF.length))).toEqual(PDF)
      } finally {
        await fh.close()
      }
    } finally {
      await closeDir(dir)
    }
  })

  // As root the chmod doesn't stop the open.
  ;(process.getuid?.() === 0 ? it.skip : it)('a folder under outputs/ that cannot be opened is refused with a notice', async () => {
    out('a.pdf', PDF)
    out('locked/b.pdf', PDF)
    chmodSync(join(cwd, 'outputs', 'locked'), 0o000)
    try {
      expect(await saveAll()).toEqual([
        { type: 'file_refused', path: 'outputs/locked', reason: 'save_failed' },
        { type: 'file_saved', path: 'outputs/a.pdf', bytes: PDF.length, contentType: 'application/pdf', sha256: PDF_SHA },
      ])
    } finally {
      chmodSync(join(cwd, 'outputs', 'locked'), 0o755)
    }
  })

  it('a FIFO swapped in between lstat and the open is refused at once, never waited on', async () => {
    out('a.pdf', PDF)
    const seen = lstatSync(join(cwd, 'outputs', 'a.pdf'))
    rmSync(join(cwd, 'outputs', 'a.pdf'))
    execFileSync('mkfifo', [join(cwd, 'outputs', 'a.pdf')])
    const dir = await openDir(join(cwd, 'outputs'))
    try {
      await expect(openFileIn(dir, 'a.pdf', seen)).rejects.toThrow(/not the file/)
    } finally {
      await closeDir(dir)
    }
  })

  it(`past ${REFUSALS_MAX} refusals, the rest are counted in one file_refused_more`, async () => {
    for (let i = 0; i < REFUSALS_MAX + 10; i++) out(`x-${String(i).padStart(3, '0')}.exe`, Buffer.from([0x4d, 0x5a, 0, 0]))
    const events = await saveAll()
    expect(events).toHaveLength(REFUSALS_MAX + 1)
    expect(events.at(-1)).toEqual({ type: 'file_refused_more', count: 10 })
    for (const e of events) expect(RunEventBody.safeParse(e).success).toBe(true)
  })
})

describe("a stop's deadline", () => {
  it('cuts a save inside the walk, and between a read and its upload; a later save sends what it did not', async () => {
    out('a.pdf', PDF)
    symlinkSync(elsewhere, join(cwd, 'outputs', 'link'))
    const { f } = files()
    const events: RunEventBody[] = []
    const emit = (e: RunEventBody) => void events.push(e)
    // Cut before the walk: nothing is looked at, nothing said.
    expect(await f.save(new Map(), emit, AbortSignal.abort())).toBe(false)
    expect(events).toEqual([])
    // Cut once a.pdf has been read: it's never sent.
    const mid = new AbortController()
    afterRead.fn = () => mid.abort()
    expect(await f.save(new Map(), emit, mid.signal)).toBe(false)
    afterRead.fn = null
    expect(egress.calls.filter((c) => c.startsWith('PUT'))).toEqual([])
    expect(await f.save(new Map(), emit)).toBe(true)
    expect(events).toEqual([
      { type: 'file_refused', path: 'outputs/link', reason: 'type_not_allowed' },
      { type: 'file_saved', path: 'outputs/a.pdf', bytes: PDF.length, contentType: 'application/pdf', sha256: PDF_SHA },
    ])
  })

  it('cuts a restore mid-write, and leaves no temp file behind', async () => {
    const big = new Uint8Array(8 * 1024 * 1024).fill(0x61)
    egress.files.set('inputs/big.txt', { body: big })
    const cut = new AbortController()
    const real = egress.fetch
    egress.fetch = async (url, init) => {
      const res = await real(url, init)
      if (!url.endsWith('/files/inputs/big.txt')) return res
      const body = await res.arrayBuffer()
      // The cut lands on the next turn of the event loop, once the write has begun.
      return { ok: true, status: 200, arrayBuffer: async () => (setImmediate(() => cut.abort()), body) } as unknown as Response
    }
    await expect(files(caps({ maxRestoreBytes: big.length })).f.restore(cut.signal)).rejects.toThrow()
    expect(readdirSync(join(cwd, 'inputs'))).toEqual([])
  })
})

describe('restoring the chat files', () => {
  it('brings in what is missing, in listing order, up to the cap; names the rest; skips what is already here', async () => {
    egress.files.set('inputs/brief one.pdf', { body: new Uint8Array(PDF), contentType: 'application/pdf' })
    egress.files.set('outputs/table.csv', { body: new TextEncoder().encode('a,b\n'), contentType: 'text/csv' })
    egress.files.set('outputs/big.pdf', { body: new Uint8Array(900), contentType: 'application/pdf' })
    egress.files.set('inputs/later.pdf', { body: new Uint8Array(PDF), contentType: 'application/pdf' })
    const r = await files(caps({ maxRestoreBytes: PDF.length * 2 + 4 })).f.restore()
    expect(r.leftOut).toEqual(['outputs/big.pdf'])
    expect(r.event).toEqual({ type: 'files_restored', restored: 3, bytes: PDF.length * 2 + 4, leftOut: ['outputs/big.pdf'] })
    expect(readFileSync(join(cwd, 'inputs', 'brief one.pdf'))).toEqual(PDF)
    // A second run on the same work folder (a warm runner): the binary files here stay on the listing's word (their
    // hashes match), and only the text one is read again.
    egress.calls.length = 0
    expect((await files(caps({ maxRestoreBytes: PDF.length * 2 + 4 })).f.restore()).event).toMatchObject({ restored: 1, bytes: 4 })
    expect(egress.calls).toEqual(['GET /files/', 'GET /files/outputs/table.csv'])
  })

  // library_get's bring-ins mid-run, any number of them at once (each hook call is its own). The run's restore and
  // bring-ins share one budget, even when they overlap; each file is here or said to be left out, never both.
  it.prop([fc.array(fc.array(fc.integer({ min: 1, max: 400 }), { maxLength: 4 }), { minLength: 1, maxLength: 5 }), fc.integer({ min: 0, max: 1200 })], { numRuns: 60 })(
    "a run's restore and overlapping bring-ins stay within one budget, and say truly what's here",
    async (rounds, cap) => {
      rmSync(join(cwd, 'inputs'), { recursive: true, force: true })
      egress.files.clear()
      const { f } = files(caps({ maxRestoreBytes: cap }))
      const leftOut = new Set<string>()
      for (const [r, sizes] of rounds.entries()) {
        const paths = sizes.map((size, i) => {
          egress.files.set(`inputs/r${r}-${i}.pdf`, { body: new Uint8Array(size) })
          return `inputs/r${r}-${i}.pdf`
        })
        if (r === 0) for (const p of (await f.restore()).leftOut) leftOut.add(p)
        else {
          const got = await Promise.all(paths.map((p) => f.bringIn(p)))
          for (const [i, o] of got.entries()) {
            expect(['here', 'over_budget']).toContain(o)
            expect(existsSync(join(cwd, paths[i]!)), paths[i]).toBe(o === 'here')
            if (o !== 'here') leftOut.add(paths[i]!)
          }
        }
      }
      const here = existsSync(join(cwd, 'inputs')) ? readdirSync(join(cwd, 'inputs')).map((n) => `inputs/${n}`) : []
      expect(here.reduce((s, p) => s + egress.files.get(p)!.body.length, 0)).toBeLessThanOrEqual(cap)
      expect(new Set([...here, ...leftOut])).toEqual(new Set(egress.files.keys()))
      expect(here.some((p) => leftOut.has(p))).toBe(false)
    },
  )

  it("a warm runner's text copy is read again (its leak-check capture may have expired), even one that starts like a GIF; one that can't be is removed", async () => {
    // An earlier run left all three here, at their listed sizes, days ago: the egress's capture of the text ones is gone.
    // The second CSV's first sku is GIF800: its first bytes look like a GIF, but the Worker stores it as text.
    mkdirSync(join(cwd, 'inputs'))
    const sheet = Buffer.from('sku,contact\nMUG,orders@kestrel-supply-example.net\n')
    const gifSku = Buffer.from('GIF800,Blue mug,orders@kestrel-supply-example.net\n')
    writeFileSync(join(cwd, 'inputs', 'sheet.csv'), sheet)
    writeFileSync(join(cwd, 'inputs', 'gif-sku.csv'), gifSku)
    writeFileSync(join(cwd, 'inputs', 'a.pdf'), PDF)
    egress.files.set('inputs/sheet.csv', { body: new Uint8Array(sheet), contentType: 'text/csv' })
    egress.files.set('inputs/gif-sku.csv', { body: new Uint8Array(gifSku), contentType: 'text/csv' })
    egress.files.set('inputs/a.pdf', { body: new Uint8Array(PDF), contentType: 'application/pdf' })
    await files().f.restore()
    // Both CSVs read through the files route again (that GET is what the egress captures); the PDF isn't asked for.
    expect(egress.calls.filter((c) => c.startsWith('GET /files/inputs/')).sort()).toEqual(['GET /files/inputs/gif-sku.csv', 'GET /files/inputs/sheet.csv'])
    // The capture now fails (too many tokens, then any other failure): the old copies must not stay readable.
    const real = egress.fetch
    let refused = (url: string) => url.endsWith('.csv')
    let refusal: () => Response = () => Response.json({ error: 'too_many_tokens' }, { status: 422 })
    egress.fetch = async (url, init) => (refused(url) ? refusal() : real(url, init))
    expect((await files().f.restore()).leftOut.sort()).toEqual(['inputs/gif-sku.csv', 'inputs/sheet.csv'])
    expect(existsSync(join(cwd, 'inputs', 'sheet.csv'))).toBe(false)
    expect(existsSync(join(cwd, 'inputs', 'gif-sku.csv'))).toBe(false)
    writeFileSync(join(cwd, 'inputs', 'gif-sku.csv'), gifSku)
    refused = (url) => url.endsWith('/gif-sku.csv')
    refusal = () => Response.json({ error: 'internal' }, { status: 500 })
    await expect(files().f.restore()).rejects.toThrow(/file download: 500/)
    expect(existsSync(join(cwd, 'inputs', 'gif-sku.csv'))).toBe(false)
    // Over the budget, an old text copy goes too; the PDF stays (the listing names its hash: binary, the same bytes).
    writeFileSync(join(cwd, 'inputs', 'sheet.csv'), sheet)
    egress.fetch = real
    egress.files.delete('inputs/gif-sku.csv')
    expect((await files(caps({ maxRestoreBytes: 10 })).f.restore()).leftOut).toEqual(['inputs/sheet.csv'])
    expect(existsSync(join(cwd, 'inputs', 'sheet.csv'))).toBe(false)
    expect(readFileSync(join(cwd, 'inputs', 'a.pdf'))).toEqual(PDF)
    // The over-budget text copy was only probed (answered 204, nothing read or captured).
    expect(egress.probed).toEqual(['inputs/sheet.csv'])
  })

  it('a warm text copy the run already gave up on is dropped without hashing it or asking again', async () => {
    mkdirSync(join(cwd, 'inputs'))
    const sheet = Buffer.from('sku,contact\nMUG,orders@kestrel-supply-example.net\n')
    writeFileSync(join(cwd, 'inputs', 'sheet.csv'), sheet)
    egress.files.set('inputs/sheet.csv', { body: new Uint8Array(sheet), contentType: 'text/csv' })
    const real = egress.fetch
    egress.fetch = async (url, init) => (url.endsWith('/sheet.csv') ? Response.json({ error: 'too_many_tokens' }, { status: 422 }) : real(url, init))
    const { f } = files()
    expect((await f.restore()).leftOut).toEqual(['inputs/sheet.csv'])
    writeFileSync(join(cwd, 'inputs', 'sheet.csv'), sheet)
    const opened = afterRead.opened
    expect(await f.bringIn('inputs/sheet.csv')).toBe('too_many_tokens')
    expect(afterRead.opened).toBe(opened)
    expect(existsSync(join(cwd, 'inputs', 'sheet.csv'))).toBe(false)
  })

  it('a warm copy of a binary file whose bytes differ from the stored ones is replaced, not kept', async () => {
    mkdirSync(join(cwd, 'inputs'))
    const other = Buffer.from(PDF.map((b, i) => (i === PDF.length - 2 ? b ^ 1 : b)))
    writeFileSync(join(cwd, 'inputs', 'a.pdf'), other)
    egress.files.set('inputs/a.pdf', { body: new Uint8Array(PDF), contentType: 'application/pdf' })
    expect((await files().f.restore()).event).toMatchObject({ restored: 1 })
    expect(egress.notModified).toEqual([])
    expect(readFileSync(join(cwd, 'inputs', 'a.pdf'))).toEqual(PDF)
  })

  // How each file already on a kept container's disk is treated, on a listing that names hashes and on one that doesn't
  // (a Worker from before it): the same files end up here, and only the requests differ.
  describe.each([
    { worker: 'a Worker that lists hashes', listsHashes: true },
    { worker: 'a Worker from before it', listsHashes: false },
  ])('unchanged files on $worker', ({ listsHashes }) => {
    const GETS = (n: string) => `GET /files/inputs/${n}`
    const pdf = (i: number) => new Uint8Array(Buffer.concat([PDF, Buffer.from(`${i}`.padStart(3, '0'))]))
    const asked = async (f = files().f) => {
      egress.calls.length = 0
      const r = await f.restore()
      return { ...r, gets: egress.calls.filter((c) => c !== 'GET /files/') }
    }
    beforeEach(() => {
      egress.listsHashes = listsHashes
    })

    it('ten PDFs cost one request with their hashes listed, and a text file and an image are still asked for', async () => {
      for (let i = 0; i < 10; i++) egress.files.set(`inputs/${i}.pdf`, { body: pdf(i), contentType: 'application/pdf' })
      egress.files.set('inputs/t.csv', { body: new Uint8Array(Buffer.from('a,b\n')), contentType: 'text/csv' })
      egress.files.set('inputs/p.png', { body: new Uint8Array(PNG), contentType: 'image/png' })
      await files().f.restore()
      const again = await asked()
      expect(again.gets).toEqual([...(listsHashes ? [] : Array.from({ length: 10 }, (_, i) => GETS(`${i}.pdf`))), GETS('t.csv'), GETS('p.png')])
      expect(again.event).toMatchObject({ restored: 1, bytes: 4, leftOut: [] })
      for (const [p, f] of egress.files) expect(new Uint8Array(readFileSync(join(cwd, p)))).toEqual(f.body)
      expect(readdirSync(join(cwd, 'inputs')).sort()).toEqual([...egress.files.keys()].map((p) => p.slice('inputs/'.length)).sort())
    })

    it('a copy edited to the same size, resized, deleted or swapped for a symlink since is brought in again', async () => {
      const names = ['edited', 'resized', 'deleted', 'linked', 'kept']
      for (const [i, n] of names.entries()) egress.files.set(`inputs/${n}.pdf`, { body: pdf(i), contentType: 'application/pdf' })
      await files().f.restore()
      const at = (n: string) => join(cwd, 'inputs', `${n}.pdf`)
      writeFileSync(at('edited'), Buffer.from(pdf(9)))
      appendFileSync(at('resized'), 'x')
      rmSync(at('deleted'))
      // The link's target holds exactly the stored bytes: it is still not a copy in its place.
      const target = join(elsewhere, 'same.pdf')
      writeFileSync(target, pdf(3))
      rmSync(at('linked'))
      symlinkSync(target, at('linked'))
      const again = await asked()
      expect(again.gets).toEqual(names.slice(0, listsHashes ? 4 : 5).map((n) => GETS(`${n}.pdf`)))
      expect(again.event.restored).toBe(4)
      for (const [i, n] of names.entries()) {
        expect(lstatSync(at(n)).isFile(), n).toBe(true)
        expect(new Uint8Array(readFileSync(at(n))), n).toEqual(pdf(i))
      }
      expect(new Uint8Array(readFileSync(target))).toEqual(pdf(3))
    })

    it('a file replaced in the chat (the same size) is brought in, one deleted from it goes', async () => {
      egress.files.set('inputs/a.pdf', { body: pdf(1), contentType: 'application/pdf' })
      egress.files.set('inputs/b.pdf', { body: pdf(2), contentType: 'application/pdf' })
      await files().f.restore()
      egress.files.set('inputs/a.pdf', { body: pdf(3), contentType: 'application/pdf' })
      egress.files.delete('inputs/b.pdf')
      const again = await asked()
      expect(again.gets).toEqual([GETS('a.pdf')])
      expect(new Uint8Array(readFileSync(join(cwd, 'inputs', 'a.pdf')))).toEqual(pdf(3))
      expect(readdirSync(join(cwd, 'inputs'))).toEqual(['a.pdf'])
    })

    it('kept copies use none of the budget: they stay past it, and a bring-in finds one here', async () => {
      for (let i = 0; i < 3; i++) egress.files.set(`inputs/${i}.pdf`, { body: pdf(i), contentType: 'application/pdf' })
      await files().f.restore()
      egress.files.set('inputs/new.pdf', { body: pdf(5), contentType: 'application/pdf' })
      const { f } = files(caps({ maxRestoreBytes: pdf(5).length }))
      expect(await f.bringIn('inputs/2.pdf')).toBe('here')
      expect(await asked(f)).toMatchObject({ leftOut: [], event: { restored: 1, bytes: pdf(5).length } })
      egress.files.set('inputs/newer.pdf', { body: pdf(6), contentType: 'application/pdf' })
      expect((await asked(f)).leftOut).toEqual(['inputs/newer.pdf'])
    })
  })

  it("a listed sha256 that isn't one costs that file's request, never the restore; any other unexpected field still fails it", async () => {
    for (const n of ['bad', 'good']) egress.files.set(`inputs/${n}.pdf`, { body: new Uint8Array(PDF), contentType: 'application/pdf' })
    await files().f.restore()
    const real = egress.fetch
    let bad: Record<string, unknown> = {}
    egress.fetch = async (url, init) =>
      url.endsWith('/files/')
        ? (egress.calls.push('GET /files/'), Response.json({ files: [{ path: 'inputs/bad.pdf', bytes: PDF.length, ...bad }, { path: 'inputs/good.pdf', bytes: PDF.length, sha256: PDF_SHA }] }))
        : real(url, init)
    for (const sha256 of ['', 'abc123', PDF_SHA.toUpperCase(), null, 7, {}]) {
      bad = { sha256 }
      egress.calls.length = 0
      expect((await files().f.restore()).event, JSON.stringify(sha256)).toMatchObject({ restored: 0, leftOut: [] })
      expect(egress.calls, JSON.stringify(sha256)).toEqual(['GET /files/', 'GET /files/inputs/bad.pdf'])
    }
    for (const other of [{ bytes: '9' }, { path: 7 }, { hash: PDF_SHA }]) {
      bad = other
      await expect(files().f.restore(), JSON.stringify(other)).rejects.toThrow()
    }
  })

  it('a stop while a kept copy is hashed cuts the restore, with nothing more asked', async () => {
    egress.files.set('inputs/a.pdf', { body: new Uint8Array(PDF), contentType: 'application/pdf' })
    await files().f.restore()
    egress.calls.length = 0
    const stop = new AbortController()
    afterRead.onOpen = () => stop.abort()
    await expect(files().f.restore(stop.signal)).rejects.toThrow()
    expect(egress.calls).toEqual(['GET /files/'])
    expect(readFileSync(join(cwd, 'inputs', 'a.pdf'))).toEqual(PDF)
  })

  it('a bring-in says truly whether the path is here: left out at the start, refused for the leak check (asked once), or gone', async () => {
    egress.files.set('inputs/big.pdf', { body: new Uint8Array(PDF.length * 3).fill(0x25) })
    egress.files.set('inputs/many.csv', { body: new Uint8Array(Buffer.from('email\na@example.com\n')) })
    egress.files.set('inputs/huge.csv', { body: new Uint8Array(Buffer.from('a,b\n')) })
    // The files route's refusals by path (the session holds the fetch it was given, so it's routed here from the start).
    const refusing: Record<string, string> = { 'inputs/many.csv': 'too_many_tokens', 'inputs/huge.csv': 'too_big_to_check' }
    const asked: string[] = []
    const real = egress.fetch
    egress.fetch = async (url, init) => {
      const hit = Object.keys(refusing).find((p) => url.endsWith(`/files/${p}`))
      if (hit === undefined) return real(url, init)
      asked.push(hit)
      return Response.json({ error: refusing[hit] }, { status: 422 })
    }
    const { f, logs } = files(caps({ maxRestoreBytes: PDF.length * 2 }))
    expect((await f.restore()).leftOut.sort()).toEqual(['inputs/big.pdf', 'inputs/huge.csv', 'inputs/many.csv'])
    // A later library_get answers a path the start's listing held but didn't bring in (a dedup hit): not "here".
    expect(await f.bringIn('inputs/big.pdf')).toBe('over_budget')
    expect(existsSync(join(cwd, 'inputs', 'big.pdf'))).toBe(false)
    // Refused for the leak check at the start: said again, never asked for again.
    expect(await f.bringIn('inputs/many.csv')).toBe('too_many_tokens')
    expect(await f.bringIn('inputs/many.csv')).toBe('too_many_tokens')
    expect(await f.bringIn('inputs/huge.csv')).toBe('too_big_to_check')
    expect(asked.sort()).toEqual(['inputs/huge.csv', 'inputs/many.csv'])
    expect(logs.filter((l) => l.type === 'file_restore_skipped')).toHaveLength(2)
    expect(await f.bringIn('inputs/not-listed.csv')).toBe('missing')
  })

  // Ways lending can fail, written first: a file outside outputs/, a symlink or a second link to one is sent; a type the
  // models don't take goes out; an unchanged file is sent twice, or a changed one not again; a working file is saved as one
  // of the answer's; the answer's own file isn't, for having been a working file before; a send that fails passes as sent.
  it('lends a picture from outputs/ once, and saves it at the end only if it changed after', async () => {
    mkdirSync(join(cwd, 'outputs', 'masks'), { recursive: true })
    writeFileSync(join(cwd, 'outputs', 'crop.png'), PNG)
    writeFileSync(join(cwd, 'outputs', 'masks', 'm.png'), PNG)
    const { f } = files()
    const lend = lendOf(f)
    const events: RunEventBody[] = []
    expect([await lend('outputs/crop.png'), await lend('outputs/crop.png'), await lend('outputs/masks/m.png')]).toEqual(['sent', 'sent', 'sent'])
    expect(egress.calls).toEqual(['PUT /files/outputs/crop.png', 'PUT /files/outputs/masks/m.png'])
    writeFileSync(join(cwd, 'outputs', 'crop.png'), Buffer.concat([PNG, PNG]))
    expect(await lend('outputs/crop.png')).toBe('sent')
    expect(egress.files.get('outputs/crop.png')!.body).toHaveLength(PNG.length * 2)
    // The agent then made its answer under the same name.
    writeFileSync(join(cwd, 'outputs', 'crop.png'), Buffer.concat([PNG, PNG, PNG]))
    await f.save(new Map(), (e) => events.push(e))
    expect(events).toEqual([expect.objectContaining({ type: 'file_saved', path: 'outputs/crop.png' })])
  })
  it('lends nothing it may not read or the models cannot take, and a failed send throws', async () => {
    mkdirSync(join(cwd, 'outputs'), { recursive: true })
    mkdirSync(join(cwd, 'inputs'), { recursive: true })
    const secret = join(elsewhere, 'secret.png')
    for (const at of [secret, join(cwd, 'inputs', 'a.png')]) writeFileSync(at, PNG)
    symlinkSync(secret, join(cwd, 'outputs', 'link.png'))
    symlinkSync(elsewhere, join(cwd, 'outputs', 'dir'))
    linkSync(secret, join(cwd, 'outputs', 'hard.png'))
    writeFileSync(join(cwd, 'outputs', 'a.gif'), GIF)
    writeFileSync(join(cwd, 'outputs', 'a.png'), PDF)
    writeFileSync(join(cwd, 'outputs', 'huge.png'), Buffer.concat([PNG, Buffer.alloc(LEND_MAX_BYTES)]))
    const lend = lendOf(files().f)
    for (const path of ['outputs/link.png', 'outputs/dir/secret.png', 'outputs/hard.png', 'outputs/gone.png', 'outputs/', 'outputs/../inputs/a.png', 'inputs/a.png']) expect(await lend(path), path).toBe('missing')
    expect([await lend('outputs/a.gif'), await lend('outputs/a.png'), await lend('outputs/huge.png')]).toEqual(['not_a_picture', 'not_a_picture', 'too_large'])
    expect(egress.calls).toEqual([])
    writeFileSync(join(cwd, 'outputs', 'ok.png'), PNG)
    egress.fail = () => 503
    await expect(lend('outputs/ok.png')).rejects.toThrow('503')
  })

  it('a restored file is not saved again at the run end', async () => {
    egress.files.set('outputs/x.pdf', { body: new Uint8Array(PDF) })
    await files().f.restore()
    expect(await saveAll(caps(), await snapshotOutputs(cwd))).toEqual([])
  })

  it.each(['../escape.pdf', 'outputs/../../escape.pdf', '/etc/passwd', 'other/x.pdf', 'inputs/a\\b.pdf', 'inputs'])('never writes a listed path outside inputs/ and outputs/: %s', async (bad) => {
    egress.files.set(bad, { body: new Uint8Array(PDF) })
    const { f, logs } = files()
    expect((await f.restore()).event).toMatchObject({ restored: 0 })
    expect(logs).toContainEqual(expect.objectContaining({ type: 'file_restore_skipped' }))
    expect(localPath(cwd, bad)).toBeNull()
  })

  it('a symlinked inputs/ fails the restore; nothing is written where it points', async () => {
    symlinkSync(elsewhere, join(cwd, 'inputs'))
    egress.files.set('inputs/a.pdf', { body: new Uint8Array(PDF) })
    await expect(files().f.restore()).rejects.toThrow(/not followed/)
    expect(existsSync(join(elsewhere, 'a.pdf'))).toBe(false)
  })

  it('a symlinked folder under inputs/ is skipped; nothing is written where it points', async () => {
    mkdirSync(join(cwd, 'inputs'))
    symlinkSync(elsewhere, join(cwd, 'inputs', 'sub'))
    egress.files.set('inputs/sub/a.pdf', { body: new Uint8Array(PDF) })
    const { f, logs } = files()
    expect((await f.restore()).event).toMatchObject({ restored: 0 })
    expect(existsSync(join(elsewhere, 'a.pdf'))).toBe(false)
    expect(logs).toContainEqual(expect.objectContaining({ type: 'file_restore_skipped', reason: 'symlink on the way' }))
  })

  it('a symlink planted at the old temp name or at the target is never written through', async () => {
    mkdirSync(join(cwd, 'outputs'))
    writeFileSync(join(elsewhere, 'victim'), 'untouched')
    // The temp name the restore used to use, and the target itself, both pointing elsewhere; the target's link points
    // at a file of the listed size, which a following stat would take as "already here".
    symlinkSync(join(elsewhere, 'victim'), join(cwd, 'outputs', 'a.pdf.restoring'))
    writeFileSync(join(elsewhere, 'same-size'), Buffer.alloc(PDF.length))
    symlinkSync(join(elsewhere, 'same-size'), join(cwd, 'outputs', 'a.pdf'))
    egress.files.set('outputs/a.pdf', { body: new Uint8Array(PDF) })
    expect((await files().f.restore()).event).toMatchObject({ restored: 1 })
    expect(readFileSync(join(elsewhere, 'victim'), 'utf8')).toBe('untouched')
    expect(readFileSync(join(elsewhere, 'same-size'))).toEqual(Buffer.alloc(PDF.length))
    expect(lstatSync(join(cwd, 'outputs', 'a.pdf')).isFile()).toBe(true)
    expect(readFileSync(join(cwd, 'outputs', 'a.pdf'))).toEqual(PDF)
    expect(readlinkSync(join(cwd, 'outputs', 'a.pdf.restoring'))).toBe(join(elsewhere, 'victim'))
    expect(statSync(join(elsewhere, 'victim')).size).toBe('untouched'.length)
  })

  it(`left-out names are capped at ${LEFT_OUT_MAX}, the last saying how many more`, () => {
    const names = Array.from({ length: 1200 }, (_, i) => `inputs/f-${i}.pdf`)
    const capped = capLeftOut(names)
    expect(capped).toHaveLength(LEFT_OUT_MAX)
    expect(capped.at(-1)).toBe('and 201 more')
    expect(RunEventBody.safeParse({ type: 'files_restored', restored: 0, bytes: 0, leftOut: capped }).success).toBe(true)
    expect(capLeftOut(names.slice(0, 3))).toEqual(names.slice(0, 3))
  })

  it("leaves out a file the egress won't serve for too many tokens, restores the rest; any other refusal still fails", async () => {
    egress.files.set('inputs/a.pdf', { body: new Uint8Array(PDF) })
    egress.files.set('outputs/customers.csv', { body: new Uint8Array(Buffer.from('email\na@example.com\n')) })
    const real = egress.fetch
    let refusal: Response = Response.json({ error: 'too_many_tokens' }, { status: 422 })
    egress.fetch = async (url, init) => (url.endsWith('/files/outputs/customers.csv') ? refusal : real(url, init))
    const { f, logs } = files()
    const r = await f.restore()
    expect(r.leftOut).toEqual(['outputs/customers.csv'])
    expect(r.event).toEqual({ type: 'files_restored', restored: 1, bytes: PDF.length, leftOut: ['outputs/customers.csv'] })
    expect(existsSync(join(cwd, 'outputs', 'customers.csv'))).toBe(false)
    expect(readFileSync(join(cwd, 'inputs', 'a.pdf'))).toEqual(PDF)
    expect(logs).toContainEqual({ type: 'file_restore_skipped', reason: 'too many tokens', bytes: 20 })
    // Another 422, a non-JSON 422 and a 500 still fail the restore (and the run, as `files`).
    for (const other of [Response.json({ error: 'type_not_allowed' }, { status: 422 }), new Response('nope', { status: 422 }), Response.json({ error: 'internal' }, { status: 500 })]) {
      rmSync(join(cwd, 'inputs', 'a.pdf'))
      refusal = other
      await expect(files().f.restore()).rejects.toThrow(/file download: (422|500)/)
    }
  })

  it("leaves out a text file the egress won't read whole to leak-check (too_big_to_check), restores the rest", async () => {
    egress.files.set('inputs/a.pdf', { body: new Uint8Array(PDF) })
    egress.files.set('outputs/huge.csv', { body: new Uint8Array(Buffer.from('a,b\n')) })
    const real = egress.fetch
    egress.fetch = async (url, init) => (url.endsWith('/files/outputs/huge.csv') ? Response.json({ error: 'too_big_to_check' }, { status: 422 }) : real(url, init))
    const { f, logs } = files()
    const r = await f.restore()
    expect(r.leftOut).toEqual(['outputs/huge.csv'])
    expect(readFileSync(join(cwd, 'inputs', 'a.pdf'))).toEqual(PDF)
    expect(logs).toContainEqual({ type: 'file_restore_skipped', reason: "can't be checked", bytes: 4 })
  })

  it('a write that takes only part of its chunk is carried on from where it stopped: the restored file matches byte for byte', async () => {
    const body = Buffer.alloc(100_000)
    for (let i = 0; i < body.length; i++) body[i] = (i * 31) % 251
    egress.files.set('inputs/a.pdf', { body: new Uint8Array(body) })
    writes.mode = 'short'
    const r = await files(caps({ maxRestoreBytes: 200_000 })).f.restore()
    expect(r.event).toMatchObject({ restored: 1, bytes: body.length })
    expect(readFileSync(join(cwd, 'inputs', 'a.pdf')).equals(body)).toBe(true)
    expect(readdirSync(join(cwd, 'inputs'))).toEqual(['a.pdf'])
  })

  it('a write that takes nothing fails the restore (no endless loop), and leaves no temp file', async () => {
    egress.files.set('inputs/a.pdf', { body: new Uint8Array(PDF) })
    writes.mode = 'zero'
    await expect(files().f.restore()).rejects.toThrow(/took no bytes/)
    expect(readdirSync(join(cwd, 'inputs'))).toEqual([])
  })

  it('a body longer or shorter than its listing fails the restore, stops reading at the listed size, and leaves no temp file', async () => {
    for (const [served, listed] of [['0123456789', 4], ['01', 4]] as const) {
      rmSync(join(cwd, 'inputs'), { recursive: true, force: true })
      egress = fakeEgress()
      let read = 0
      const real = egress.fetch
      egress.fetch = async (url, init) => {
        if (url.endsWith('/files/')) return Response.json({ files: [{ path: 'inputs/a.txt', bytes: listed }] })
        if (!url.endsWith('/files/inputs/a.txt')) return real(url, init)
        const piece = new TextEncoder().encode(served)
        return new Response(new ReadableStream({ pull(c) { if (read < piece.length) c.enqueue(piece.subarray(read, ++read)); else c.close() } }, { highWaterMark: 0 }))
      }
      await expect(files().f.restore(), served).rejects.toThrow(new RegExp(`listed as ${listed}`))
      expect(readdirSync(join(cwd, 'inputs')), 'no half-written file').toEqual([])
      if (served.length > listed) expect(read, 'stopped at the first byte past the listing').toBe(listed + 1)
    }
  })
})

describe('sniffType', () => {
  it('reads types from bytes', () => {
    expect(sniffType(PDF, 'x.png')).toBe('application/pdf')
    expect(sniffType(PNG, 'x.pdf')).toBe('image/png')
    expect(sniffType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'page.html')).toBe('image/svg+xml')
    expect(sniffType(Buffer.from('<!DOCTYPE html><p>'), 'page.html')).toBe('text/html')
    expect(sniffType(Buffer.from('{"a":1}'), 'x.json')).toBe('application/json')
    expect(sniffType(Buffer.from([0xff, 0xfe, 0x00]), 'x.txt')).toBe('application/octet-stream')
  })

  it('a .md or .txt file that opens with a tag stays text (served with nosniff and the sandbox CSP)', () => {
    expect(sniffType(Buffer.from('<div align="center">\n\n# Title\n'), 'README.md')).toBe('text/markdown')
    expect(sniffType(Buffer.from('<p>notes</p>'), 'notes.txt')).toBe('text/plain')
    expect(sniffType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'X.TXT')).toBe('text/plain')
    expect(sniffType(Buffer.from('<p>notes</p>'), 'notes.html')).toBe('text/html')
    expect(sniffType(Buffer.from([0xff, 0xfe, 0x00]), 'x.md')).toBe('application/octet-stream')
  })

  it('a .csv whose first cell opens with a tag stays a CSV, never HTML or SVG', () => {
    expect(sniffType(Buffer.from('<p>Soft linen shirt</p>,12\n<b>Mug</b>,3\n'), 'products.csv')).toBe('text/csv')
    expect(sniffType(Buffer.from('<svg/>,1\n'), 'icons.CSV')).toBe('text/csv')
    expect(sniffType(Buffer.from('<p>Soft linen shirt</p>,12\n'), 'products.html')).toBe('text/html')
  })

  it('a text that opens with <meta> is HTML (a saved HTML file without a doctype opens with its CSP tag)', () => {
    expect(sniffType(Buffer.from('<meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><p>x'), 'page.html')).toBe('text/html')
    expect(sniffType(Buffer.from('<metadata/>'), 'x')).toBe('text/plain')
  })

  it.each([
    ['<!-- a note --><html><body>x</body></html>', 'text/html'],
    ['<script>alert(1)</script>', 'text/html'],
    ['  \n<body onload="x()">', 'text/html'],
    ['\ufeff<!DOCTYPE html>', 'text/html'],
    ['<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x"><svg/>', 'image/svg+xml'],
    ['<!-- one --> <!-- two --><svg xmlns="http://www.w3.org/2000/svg"/>', 'image/svg+xml'],
    ['<!-- never closed <svg', 'text/html'],
    ['<p>', 'text/html'],
    ['<pre>not a marker</pre>', 'text/plain'],
    ['a < b and <b> later', 'text/plain'],
  ])('sniffs markup behind comments, instructions and other tags: %s', (text, type) => {
    expect(sniffType(Buffer.from(text), 'page.html')).toBe(type)
  })

  it('tells an xlsx from a plain zip by its parts', () => {
    const entry = (name: string) => {
      const n = Buffer.from(name)
      const h = Buffer.alloc(30)
      h.writeUInt32LE(0x04034b50, 0)
      h.writeUInt16LE(n.length, 26)
      return Buffer.concat([h, n])
    }
    expect(sniffType(Buffer.concat([entry('[Content_Types].xml'), entry('xl/workbook.xml')]), 'a.zip')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(sniffType(Buffer.concat([entry('xl/workbook.xml')]), 'a.xlsx')).toBe('application/zip')
  })

  it.prop([fc.uint8Array({ maxLength: 64 }), fc.string()])('never throws', (bytes, name) => {
    expect(typeof sniffType(bytes, name)).toBe('string')
  })
})
