// How much of a text file the side panel reads and builds. A file is read to a cap in bytes (a Markdown file to a lower
// one: the renderer builds the whole page at once), and a code, JSON or text file shows one row per line, so a file of
// very many short lines is cut at TEXT_LINES_SHOWN with a note, without splitting the rest of it.
import { TEXT_LINES_SHOWN } from './limits'

/** The file's text up to `cap` bytes, and whether it has more. */
export async function readCapped(blob: Blob, cap: number): Promise<{ text: string; cut: boolean }> {
  return { text: await blob.slice(0, cap).text(), cut: blob.size > cap }
}

/** The note under a file read only to `cap` bytes (a whole number of KB or MB). */
export const bytesNote = (cap: number): string =>
  `Showing the first ${cap >= 1024 * 1024 ? `${cap / (1024 * 1024)} MB` : `${cap / 1024} KB`}. Download to see all.`

export const LINES_NOTE = 'Showing the first 5,000 lines. Download to see all.'

/**
 * The file's first `max` lines (CRLF, LF or CR each end one; a final line end starts no empty line), and whether it
 * has more.
 */
export function firstLines(text: string, max: number = TEXT_LINES_SHOWN): { lines: string[]; cut: boolean } {
  const lines: string[] = []
  const ends = /\r\n?|\n/g
  let at = 0
  while (lines.length < max) {
    const end = ends.exec(text)
    if (!end) {
      if (at < text.length || lines.length === 0) lines.push(text.slice(at))
      return { lines, cut: false }
    }
    lines.push(text.slice(at, end.index))
    at = ends.lastIndex
  }
  return { lines, cut: at < text.length }
}
