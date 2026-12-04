// The chat file caps (p3-design 8.5, CHOICE kept by both reviews), in exact bytes, one constant: what the egress's PUT
// and route 39 enforce and what `RunStart.fileCaps` tells the runner.
import type { FileCaps } from '../../shared/protocol/index.ts'

export const FILE_CAPS: FileCaps = {
  maxFileBytes: 20_971_520,
  maxFilesPerTurn: 20,
  maxRestoreBytes: 104_857_600,
  /**
   * As the shared sniffer names them (app/shared/files/sniff.ts). HTML and SVG (S-20) are kept as the save makes them
   * (app/shared/files/safe-markup.ts: HTML stamped with a no-network CSP, SVG cleaned), never as sent.
   */
  allowedTypes: [
    'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/csv', 'text/plain', 'text/markdown', 'application/json',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/html', 'image/svg+xml',
  ],
}

export const typeAllowed = (type: string): boolean => FILE_CAPS.allowedTypes.includes(type)

/**
 * Never downloaded with their own type, whatever a row says (defence in depth): an HTML or SVG file downloads as bytes
 * under its own name, from the Library (route 64) and from a chat (route 41) alike, and is shown only through the
 * Library's preview (route 172). Nothing in the app shows a chat file inline: the chat saves it from a blob.
 */
const NEVER_OWN_TYPE = new Set(['text/html', 'image/svg+xml', 'application/xhtml+xml'])

/** The type a download goes out as: the stored (sniffed) type when it's on P3's list and not markup, else `application/octet-stream`. */
export const servedType = (stored: string): string => (typeAllowed(stored) && !NEVER_OWN_TYPE.has(stored) ? stored : 'application/octet-stream')

/**
 * The plain-text extensions that download under their own name (S-15): data and calendar files a person opens in an
 * app, which nothing runs or renders. Anything else stored as text (html, htm, svg, xml, js, mjs, py, sh, bat, cmd,
 * ps1, command ...) keeps `.txt` added, so it never lands on a disk as a file a double-click can run or open as a page.
 * (A file stored as HTML or SVG downloads as `.html` or `.svg`: the save made it safe to open.)
 */
export const TEXT_EXTENSIONS = ['txt', 'tsv', 'log', 'yaml', 'yml', 'ini', 'toml', 'ics', 'vcf', 'sql'] as const

/**
 * Each allowed type's file extensions, the canonical one first. A download's name must end in one of its type's own
 * (`downloadName`): a text body named `page.html` must never land on a disk as `page.html`.
 */
export const TYPE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'application/pdf': ['pdf'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
  'text/csv': ['csv'],
  'text/plain': TEXT_EXTENSIONS,
  'text/markdown': ['md', 'markdown'],
  'application/json': ['json'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
  'text/html': ['html', 'htm'],
  'image/svg+xml': ['svg'],
}

/** The most an HTML or SVG file may hold (S-20; shared, as the runner checks it too). */
export { MARKUP_MAX_BYTES } from '../../shared/files/safe-markup.ts'

/**
 * The name a file downloads under: its own name when its last extension is one of its stored type's, else that name
 * with the type's canonical extension added (`page.html` stored as text/plain downloads as `page.html.txt`). The stored
 * path never changes (the agent's own path stays stable in the container); only the download's name does.
 */
export function downloadName(name: string, contentType: string): string {
  const exts = TYPE_EXTENSIONS[contentType]
  if (!exts) throw new Error(`downloadName: ${contentType} is not an allowed type`)
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return exts.includes(ext) ? name : `${name}.${exts[0]}`
}
