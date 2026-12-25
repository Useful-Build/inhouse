// What a stored text file downloads as. Ways it could fail, written first:
// - a data file on the safe list (tsv, ics, sql ...) still downloads as `name.tsv.txt`;
// - a name that can run or render when opened from disk (html, svg, xml, js, py, sh, bat ...) is let through under its own
//   name because the list grew too far, or a safe name in capitals is mistaken for an unsafe one;
// - a name with no extension, a dot file or a name ending in a dot downloads with no extension at all.
// The lists below are written here, apart from caps.ts.
import { fc, test } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { downloadName, FILE_CAPS, MARKUP_MAX_BYTES, servedType, TEXT_READ_MAX_BYTES, TOOL_MEDIA_TYPES, TOOL_VIDEO_TYPES, TYPE_EXTENSIONS, typeAllowed, typeKept } from './caps.ts'

const SAFE = ['txt', 'tsv', 'log', 'yaml', 'yml', 'ini', 'toml', 'ics', 'vcf', 'sql']
const KEPT_TXT = ['html', 'htm', 'svg', 'xml', 'xhtml', 'js', 'mjs', 'cjs', 'py', 'sh', 'bash', 'zsh', 'command', 'bat', 'cmd', 'ps1', 'vbs', 'hta', 'jar', 'css', 'php', 'rb', 'pl', 'lnk', 'exe']

describe('downloadName for text', () => {
  for (const ext of SAFE) {
    it(`.${ext} keeps its own name, in lower or upper case`, () => {
      expect(downloadName(`orders.${ext}`, 'text/plain')).toBe(`orders.${ext}`)
      expect(downloadName(`ORDERS.${ext.toUpperCase()}`, 'text/plain')).toBe(`ORDERS.${ext.toUpperCase()}`)
    })
  }
  for (const ext of KEPT_TXT) {
    it(`.${ext} still downloads as .${ext}.txt`, () => {
      expect(downloadName(`page.${ext}`, 'text/plain')).toBe(`page.${ext}.txt`)
      expect(downloadName(`PAGE.${ext.toUpperCase()}`, 'text/plain')).toBe(`PAGE.${ext.toUpperCase()}.txt`)
    })
  }
  it('the last extension decides', () => {
    expect(downloadName('calendar.html.ics', 'text/plain')).toBe('calendar.html.ics')
    expect(downloadName('orders.tsv.html', 'text/plain')).toBe('orders.tsv.html.txt')
  })
  it('a name with no extension, a dot file and a trailing dot get .txt', () => {
    expect(downloadName('notes', 'text/plain')).toBe('notes.txt')
    expect(downloadName('.tsv', 'text/plain')).toBe('.tsv.txt')
    expect(downloadName('notes.', 'text/plain')).toBe('notes..txt')
  })
  test.prop([fc.string({ minLength: 1, maxLength: 20 }), fc.constantFrom(...KEPT_TXT)])('a stored text file is never handed out under a name that can run or render', (stem, ext) => {
    const out = downloadName(`${stem}.${ext}`, 'text/plain')
    expect(SAFE).toContain(out.slice(out.lastIndexOf('.') + 1).toLowerCase())
  })
})

describe('the file caps (S-16)', () => {
  const MiB = 1_048_576
  it('are 50 files, 50 MiB a file, 200 MiB an answer, 250 MiB restored', () => {
    expect(FILE_CAPS).toMatchObject({ maxFilesPerTurn: 50, maxFileBytes: 50 * MiB, maxAnswerBytes: 200 * MiB, maxRestoreBytes: 250 * MiB })
  })
  it('a file fits the answer total and the total fits the restore', () => {
    expect(FILE_CAPS.maxFileBytes).toBeLessThanOrEqual(FILE_CAPS.maxAnswerBytes)
    expect(FILE_CAPS.maxAnswerBytes).toBeLessThanOrEqual(FILE_CAPS.maxRestoreBytes)
    // 50 maximum files can't all fit: the total is the binding cap, not the count times the file size.
    expect(FILE_CAPS.maxFilesPerTurn * FILE_CAPS.maxFileBytes).toBeGreaterThan(FILE_CAPS.maxAnswerBytes)
  })
  it('GIF is allowed with its own extension (and HTML and SVG since S-20); the old Office formats, zip and xhtml stay out', () => {
    expect(typeAllowed('image/gif')).toBe(true)
    expect(downloadName('anim.gif', 'image/gif')).toBe('anim.gif')
    expect(downloadName('anim', 'image/gif')).toBe('anim.gif')
    for (const t of ['text/html', 'image/svg+xml']) expect(typeAllowed(t), t).toBe(true)
    for (const t of ['application/vnd.ms-excel', 'application/msword', 'application/zip', 'application/xhtml+xml']) expect(typeAllowed(t), t).toBe(false)
  })
  it('an HTML or SVG file (read whole and made safe, S-20) is capped at or under the text cap', () => {
    expect(MARKUP_MAX_BYTES).toBeLessThanOrEqual(TEXT_READ_MAX_BYTES)
    expect(TEXT_READ_MAX_BYTES).toBeLessThanOrEqual(FILE_CAPS.maxFileBytes)
  })
  // Ways it could fail, written first: a video becomes a type a person can upload or the agent can write; a video a
  // tool's save kept isn't served, or downloads under a name that isn't a video's; markup is a type the save keeps.
  it('a video is kept and served but stays off the list a person or the agent is held to; the media save keeps pictures and videos, never markup', () => {
    expect(TOOL_VIDEO_TYPES).toEqual(['video/mp4', 'video/webm'])
    for (const t of TOOL_VIDEO_TYPES) {
      expect(FILE_CAPS.allowedTypes, t).not.toContain(t)
      expect(typeAllowed(t), t).toBe(false)
      expect(typeKept(t), t).toBe(true)
      expect(servedType(t), t).toBe(t)
    }
    expect(downloadName('studio-0a1b2c3d4e.mp4', 'video/mp4')).toBe('studio-0a1b2c3d4e.mp4')
    expect(downloadName('studio-0a1b2c3d4e', 'video/webm')).toBe('studio-0a1b2c3d4e.webm')
    expect(TOOL_MEDIA_TYPES).toEqual(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/webm'])
    for (const t of ['video/quicktime', 'audio/mpeg', 'application/zip']) expect(typeKept(t), t).toBe(false)
    for (const t of FILE_CAPS.allowedTypes) expect(typeKept(t), t).toBe(true)
  })
  it('every allowed type has extensions', () => {
    for (const t of FILE_CAPS.allowedTypes) expect(TYPE_EXTENSIONS[t], t).toBeTruthy()
  })
  it('the Library cap in the shared contract is the same 50 MiB', async () => {
    const { AuditArgsSchema } = await import('../../shared/contract/audit.ts')
    const line = (bytes: number) => AuditArgsSchema.safeParse({ action: 'library.uploaded', fileId: 'f_AAAAAAAAAAAAAAAAAAAAAA', contentType: 'image/gif', bytes }).success
    expect(line(FILE_CAPS.maxFileBytes)).toBe(true)
    expect(line(FILE_CAPS.maxFileBytes + 1)).toBe(false)
  })
})
