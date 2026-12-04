// Saving `outputs/` and restoring the chat's files. Ways it could fail, written first:
// - a name the proxy refuses (`#`) is sent anyway and fails as `save_failed`, or is refused instead of saved under
//   `No.` (S-14), or a name it can carry (spaces, unicode) is refused; an encoded name doesn't decode back to the file's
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
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fc, it } from '@fast-check/vitest'
import { afterEach, beforeEach, describe, expect, vi } from 'vitest'
import { RunEventBody, type FileCaps } from '../../../shared/protocol/index.ts'
import { LEFT_OUT_MAX, REFUSALS_MAX, capLeftOut, createFiles, filesPath, localPath, snapshotOutputs } from '../../src/files/files.ts'
import { closeDir, openDir, readFileIn } from '../../src/files/safe-dir.ts'
import { sniffType } from '../../../shared/files/sniff.ts'
import { badProxyPath } from '../../src/proxy/server.ts'
import { PROXY_URL, fakeEgress, type FakeEgress } from '../run/support/fake-egress.ts'

// Runs right after each read of a file being saved, so a test can cut a save between the read and the hash.
const afterRead = vi.hoisted(() => ({ fn: null as (() => void) | null }))
vi.mock('../../src/files/safe-dir.ts', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/files/safe-dir.ts')>()
  return {
    ...real,
    readFileIn: async (...args: Parameters<typeof real.readFileIn>) => {
      const body = await real.readFileIn(...args)
      afterRead.fn?.()
      return body
    },
  }
})

const PDF = Buffer.from('%PDF-1.7\n%test\n')
/** SHA-256 of the fixtures' bytes, worked out with `shasum -a 256` (not by the code under test). */
const PDF_SHA = 'c8268d253e803393702f74a502278d92bed7fb8657a04c4c10259173c3e9e3b1'
const CSV_SHA = '492d5ea496056f1a6a6592241032fab764c321596317930b4fa0e1e8bc3b7470'
const PDF_MORE_SHA = '65c0faf3dbb71dbe2ab7fb02848654a14271fd637f0729503814dc6a305f441d'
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
  rmSync(cwd, { recursive: true, force: true })
  rmSync(elsewhere, { recursive: true, force: true })
})

function files(c: FileCaps = caps()) {
  const logs: Record<string, unknown>[] = []
  return { f: createFiles({ fetch: egress.fetch, proxyUrl: PROXY_URL, cwd, caps: c, log: (e) => logs.push(e) }), logs }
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
      await expect(readFileIn(dir, 'a.pdf', lstatSync(join(cwd, 'outputs', 'b.pdf')))).rejects.toThrow(/not the file/)
      expect(Buffer.from(await readFileIn(dir, 'a.pdf', lstatSync(join(cwd, 'outputs', 'a.pdf'))))).toEqual(PDF)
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
      await expect(readFileIn(dir, 'a.pdf', seen)).rejects.toThrow(/not the file/)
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
    egress.files.set('inputs/brief one.pdf', { body: new Uint8Array(PDF) })
    egress.files.set('outputs/table.csv', { body: new TextEncoder().encode('a,b\n') })
    egress.files.set('outputs/big.pdf', { body: new Uint8Array(900) })
    egress.files.set('inputs/later.pdf', { body: new Uint8Array(PDF) })
    const r = await files(caps({ maxRestoreBytes: PDF.length * 2 + 4 })).f.restore()
    expect(r.leftOut).toEqual(['outputs/big.pdf'])
    expect(r.event).toEqual({ type: 'files_restored', restored: 3, bytes: PDF.length * 2 + 4, leftOut: ['outputs/big.pdf'] })
    expect(readFileSync(join(cwd, 'inputs', 'brief one.pdf'))).toEqual(PDF)
    // A second run on the same work folder (a warm runner): the binary files here stay, the text one is read again.
    const gets = () => egress.calls.filter((c) => c.startsWith('GET /files/') && c !== 'GET /files/')
    const before = gets().length
    expect((await files(caps({ maxRestoreBytes: PDF.length * 2 + 4 })).f.restore()).event).toMatchObject({ restored: 1, bytes: 4 })
    expect(gets().slice(before)).toEqual(['GET /files/outputs/table.csv'])
  })

  // S-38: library_get's bring-ins mid-run, any number of them at once (each hook call is its own). The run's restore and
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

  it("a warm runner's text copy is read again (its leak-check capture may have expired); one that can't be is removed", async () => {
    // An earlier run left both here, at their listed sizes, days ago: the egress's capture of the text one is gone.
    mkdirSync(join(cwd, 'inputs'))
    const sheet = Buffer.from('sku,contact\nMUG,orders@kestrel-supply-example.net\n')
    writeFileSync(join(cwd, 'inputs', 'sheet.csv'), sheet)
    writeFileSync(join(cwd, 'inputs', 'a.pdf'), PDF)
    egress.files.set('inputs/sheet.csv', { body: new Uint8Array(sheet) })
    egress.files.set('inputs/a.pdf', { body: new Uint8Array(PDF) })
    const gets = () => egress.calls.filter((c) => c.startsWith('GET /files/inputs/'))
    await files().f.restore()
    // Read through the files route again (that GET is what the egress captures), the PDF not.
    expect(gets()).toEqual(['GET /files/inputs/sheet.csv'])
    // The capture now fails (too many tokens, then any other failure): the old copy must not stay readable.
    const real = egress.fetch
    let refusal: Response = Response.json({ error: 'too_many_tokens' }, { status: 422 })
    egress.fetch = async (url, init) => (url.endsWith('/files/inputs/sheet.csv') ? refusal : real(url, init))
    expect((await files().f.restore()).leftOut).toEqual(['inputs/sheet.csv'])
    expect(existsSync(join(cwd, 'inputs', 'sheet.csv'))).toBe(false)
    writeFileSync(join(cwd, 'inputs', 'sheet.csv'), sheet)
    refusal = Response.json({ error: 'internal' }, { status: 500 })
    await expect(files().f.restore()).rejects.toThrow(/file download: 500/)
    expect(existsSync(join(cwd, 'inputs', 'sheet.csv'))).toBe(false)
    // Over the budget, the old text copy goes too; the PDF stays (binary: nothing in it is captured).
    writeFileSync(join(cwd, 'inputs', 'sheet.csv'), sheet)
    egress.fetch = real
    expect((await files(caps({ maxRestoreBytes: 10 })).f.restore()).leftOut).toEqual(['inputs/sheet.csv'])
    expect(existsSync(join(cwd, 'inputs', 'sheet.csv'))).toBe(false)
    expect(readFileSync(join(cwd, 'inputs', 'a.pdf'))).toEqual(PDF)
  })

  it('a bring-in says truly whether the path is here: left out at the start, refused for tokens (asked once), or gone', async () => {
    egress.files.set('inputs/big.pdf', { body: new Uint8Array(PDF.length * 3).fill(0x25) })
    egress.files.set('inputs/many.csv', { body: new Uint8Array(Buffer.from('email\na@example.com\n')) })
    const real = egress.fetch
    egress.fetch = async (url, init) => (url.endsWith('/files/inputs/many.csv') ? Response.json({ error: 'too_many_tokens' }, { status: 422 }) : real(url, init))
    const { f, logs } = files(caps({ maxRestoreBytes: PDF.length * 2 }))
    expect((await f.restore()).leftOut.sort()).toEqual(['inputs/big.pdf', 'inputs/many.csv'])
    // A later library_get answers a path the start's listing held but didn't bring in (a dedup hit): not "here".
    expect(await f.bringIn('inputs/big.pdf')).toBe('over_budget')
    expect(existsSync(join(cwd, 'inputs', 'big.pdf'))).toBe(false)
    let refusals = 0
    egress.fetch = async (url, init) => (url.endsWith('/files/inputs/many.csv') ? (refusals++, Response.json({ error: 'too_many_tokens' }, { status: 422 })) : real(url, init))
    expect(await f.bringIn('inputs/many.csv')).toBe('too_many_tokens')
    expect(await f.bringIn('inputs/many.csv')).toBe('too_many_tokens')
    expect(refusals).toBe(0)
    expect(logs.filter((l) => l.reason === 'too many tokens')).toHaveLength(1)
    expect(await f.bringIn('inputs/not-listed.csv')).toBe('missing')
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

  it("leaves out a file the egress won't serve for too many tokens (M1-G), restores the rest; any other refusal still fails", async () => {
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

  it('a body longer than its listing fails the restore', async () => {
    egress.files.set('inputs/a.pdf', { body: new Uint8Array(PDF) })
    const real = egress.fetch
    egress.fetch = async (url, init) => {
      const res = await real(url, init)
      if (url.endsWith('/files/')) return Response.json({ files: [{ path: 'inputs/a.pdf', bytes: 3 }] })
      return res
    }
    await expect(files().f.restore()).rejects.toThrow(/listed as 3/)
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
