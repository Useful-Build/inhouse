// A Library file's `kind` and type badge from its stored content type: a literal table. `media` is the videos a connected
// tool made and the Library plays; a type outside the table is `other` with a plain badge.
import type { LibraryKind } from '../../shared/contract/library.ts'

export const KINDS: Readonly<Record<string, { kind: LibraryKind; type: string }>> = {
  'application/pdf': { kind: 'documents', type: 'PDF' },
  'image/png': { kind: 'images', type: 'PNG' },
  'image/jpeg': { kind: 'images', type: 'JPG' },
  'image/webp': { kind: 'images', type: 'WEBP' },
  'image/gif': { kind: 'images', type: 'GIF' },
  'text/csv': { kind: 'documents', type: 'CSV' },
  'text/plain': { kind: 'documents', type: 'TXT' },
  'text/markdown': { kind: 'documents', type: 'MD' },
  'application/json': { kind: 'code', type: 'JSON' },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { kind: 'documents', type: 'XLSX' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { kind: 'documents', type: 'DOCX' },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': { kind: 'documents', type: 'PPTX' },
  // An SVG shows as a picture (from the preview route, never the download); an HTML page in the viewer's sandbox.
  'text/html': { kind: 'documents', type: 'HTML' },
  'image/svg+xml': { kind: 'images', type: 'SVG' },
  'video/mp4': { kind: 'media', type: 'MP4' },
  'video/webm': { kind: 'media', type: 'WEBM' },
}

export const kindOf = (contentType: string): { kind: LibraryKind; type: string } => KINDS[contentType] ?? { kind: 'other', type: 'FILE' }

/** The types whose contents the Library sends as a text preview (the first `TEXT_PREVIEW_MAX` bytes of it). */
export const TEXT_PREVIEW_TYPES: readonly string[] = ['text/plain', 'text/markdown', 'text/csv', 'application/json']
export const TEXT_PREVIEW_MAX = 16 * 1024

/**
 * The start of a UTF-8 text cut at a byte count: when `bytes` ends part-way through a character, that character's bytes
 * go too (at most 3), so a preview never ends in a broken one. A text that ends on a whole character comes back as it is.
 */
export function completeUtf8(bytes: Uint8Array): Uint8Array {
  const end = bytes.length
  // Back to the lead byte of the last character (a continuation byte is 10xxxxxx), at most 3 bytes back.
  let lead = end - 1
  while (lead > end - 4 && lead > 0 && (bytes[lead]! & 0xc0) === 0x80) lead--
  if (lead < 0) return bytes
  const b = bytes[lead]!
  const length = b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 1
  return lead + length > end ? bytes.subarray(0, lead) : bytes
}

/** A size as the screen shows it (`312 B`, `2.4 KB`, `1.3 MB`): what the Size sort reads back. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB'] as const
  let v = bytes / 1024
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u++
  }
  const shown = v < 10 ? Math.round(v * 10) / 10 : Math.round(v)
  // 1023.96 KB rounds to 1024 KB: show it as the next unit.
  if (shown >= 1024 && u < units.length - 1) return `1 ${units[u + 1]}`
  return `${shown} ${units[u]}`
}
