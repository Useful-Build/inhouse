// The chat file caps, in exact bytes, one constant: what the egress's PUT
// and route 39 enforce and what `RunStart.fileCaps` tells the runner.
import type { FileCaps } from '../../shared/protocol/index.ts'

export const FILE_CAPS: FileCaps & { maxAnswerBytes: number } = {
  /** 50 MiB a file. */
  maxFileBytes: 52_428_800,
  /** 50 files in one answer (one turn's outputs). */
  maxFilesPerTurn: 50,
  /** 200 MiB across one answer's files. */
  maxAnswerBytes: 209_715_200,
  /**
   * 250 MiB: the automatic restore budget. A run's start brings the chat's files back into its work folder until this
   * many bytes are in (the runner counts it, per run; the rest are named as left out). The Worker keeps and serves every
   * file whatever the chat holds; its one use of this is the Library copy, refused (`chat_full`) once the chat's files
   * with it would pass this (files-io/library-copy.ts). The agent can still read a left-out file by name.
   */
  maxRestoreBytes: 262_144_000,
  /**
   * As the shared sniffer names them (app/shared/files/sniff.ts). HTML and SVG are kept as the save makes them
   * (app/shared/files/safe-markup.ts: HTML stamped with a no-network CSP, SVG cleaned), never as sent, and at most
   * `MARKUP_MAX_BYTES` (under `TEXT_READ_MAX_BYTES`).
   */
  allowedTypes: [
    'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'text/csv', 'text/plain', 'text/markdown', 'application/json',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/html', 'image/svg+xml',
  ],
}

/**
 * The largest text-like file (csv, txt, md, json) kept at all: the egress reads one whole to leak-check a runner's read of
 * it, holding the bytes and their decoded text at once, which a Worker's 128 MB can't do for a 50 MB file. So a text file
 * over this is refused at the door (`streamFile`'s `textMax`: route 39, the Library upload, the egress PUT) until the check
 * streams (follow-up), and the egress still refuses to serve one stored over it. The old per-file cap, the largest size
 * this read was run at. Other types go up to `maxFileBytes`.
 */
export const TEXT_READ_MAX_BYTES = 20_971_520

export const typeAllowed = (type: string): boolean => FILE_CAPS.allowedTypes.includes(type)

/**
 * The videos a connected tool made, which only the server's own media save keeps (egress/media.ts). They are not on
 * `allowedTypes`, so the agent and a person's upload still can't save one (the runner's guard and the prompt's file line
 * read that list); a kept one is served to play in place and downloads under its own type.
 */
export const TOOL_VIDEO_TYPES: readonly string[] = ['video/mp4', 'video/webm']
/** The types a connected tool's media is kept as, by its bytes: the four pictures and the two videos. Never an SVG, which is markup. */
export const TOOL_MEDIA_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', ...TOOL_VIDEO_TYPES]
/** A type a stored file may have: one the list allows, or a tool's video. */
export const typeKept = (type: string): boolean => typeAllowed(type) || TOOL_VIDEO_TYPES.includes(type)

/**
 * Never downloaded with their own type, whatever a row says (defence in depth): an HTML or SVG file downloads as bytes
 * under its own name, from the Library (route 64) and from a chat (route 41) alike, and is shown only through the
 * Library's preview (route 172). Nothing in the app shows a chat file inline: the chat saves it from a blob.
 */
const NEVER_OWN_TYPE = new Set(['text/html', 'image/svg+xml', 'application/xhtml+xml'])

/** The type a download goes out as: the stored (sniffed) type when it's a kept one and not markup, else `application/octet-stream`. */
export const servedType = (stored: string): string => (typeKept(stored) && !NEVER_OWN_TYPE.has(stored) ? stored : 'application/octet-stream')

/**
 * The plain-text extensions that download under their own name: data and calendar files a person opens in an
 * app, which nothing runs or renders. Anything else stored as text (html, htm, svg, xml, js, mjs, py, sh, bat, cmd,
 * ps1, command ...) keeps `.txt` added, so it never lands on a disk as a file a double-click can run or open as a page.
 * (A file stored as HTML or SVG downloads as `.html` or `.svg`: the save made it safe to open.)
 */
export const TEXT_EXTENSIONS = ['txt', 'tsv', 'log', 'yaml', 'yml', 'ini', 'toml', 'ics', 'vcf', 'sql'] as const

/**
 * Each kept type's file extensions, the canonical one first. A download's name must end in one of its type's own
 * (`downloadName`): a text body named `page.html` must never land on a disk as `page.html`.
 */
export const TYPE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'application/pdf': ['pdf'],
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
  'image/gif': ['gif'],
  'text/csv': ['csv'],
  'text/plain': TEXT_EXTENSIONS,
  'text/markdown': ['md', 'markdown'],
  'application/json': ['json'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
  'text/html': ['html', 'htm'],
  'image/svg+xml': ['svg'],
  'video/mp4': ['mp4'],
  'video/webm': ['webm'],
}

/** The most an HTML or SVG file may hold (shared, as the runner checks it too). */
export { MARKUP_MAX_BYTES } from '../../shared/files/safe-markup.ts'

/**
 * The name a file downloads under: its own name when its last extension is one of its stored type's, else that name
 * with the type's canonical extension added (`page.html` stored as text/plain downloads as `page.html.txt`). The stored
 * path never changes (the agent's own path stays stable in the container); only the download's name does.
 */
export function downloadName(name: string, contentType: string): string {
  const exts = TYPE_EXTENSIONS[contentType]
  if (!exts) throw new Error(`downloadName: ${contentType} is not a kept type`)
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return exts.includes(ext) ? name : `${name}.${exts[0]}`
}
