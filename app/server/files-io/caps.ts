// The chat file caps (p3-design 8.5, CHOICE kept by both reviews), in exact bytes, one constant: what the egress's PUT
// and route 39 enforce and what `RunStart.fileCaps` tells the runner.
import type { FileCaps } from '../../shared/protocol/index.ts'

export const FILE_CAPS: FileCaps & { maxAnswerBytes: number } = {
  /** 50 MiB a file. */
  maxFileBytes: 52_428_800,
  /** 50 files in one answer (one turn's outputs). */
  maxFilesPerTurn: 50,
  /** 200 MiB across one answer's files. */
  maxAnswerBytes: 209_715_200,
  /** 250 MiB brought back into a run's work folder. */
  maxRestoreBytes: 262_144_000,
  /** As the shared sniffer names them (app/shared/files/sniff.ts). HTML and SVG are never here. */
  allowedTypes: [
    'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'text/csv', 'text/plain', 'text/markdown', 'application/json',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ],
}

/**
 * The largest text-like file (csv, txt, md, json) the egress reads whole to leak-check a runner's read of it: the
 * check holds the bytes and their decoded text at once, which a Worker's 128 MB can't do for a 50 MB file. A bigger
 * text file stays in the chat (the restore names it as left out) and is never served. The old per-file cap, the
 * largest size this read was run at.
 */
export const TEXT_READ_MAX_BYTES = 20_971_520

export const typeAllowed = (type: string): boolean => FILE_CAPS.allowedTypes.includes(type)

/**
 * The plain-text extensions that download under their own name (S-15): data and calendar files a person opens in an
 * app, which nothing runs or renders. Anything else stored as text (html, htm, svg, xml, js, mjs, py, sh, bat, cmd,
 * ps1, command ...) keeps `.txt` added, so it never lands on a disk as a file a double-click can run or open as a page.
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
  'image/gif': ['gif'],
  'text/csv': ['csv'],
  'text/plain': TEXT_EXTENSIONS,
  'text/markdown': ['md', 'markdown'],
  'application/json': ['json'],
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['xlsx'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': ['pptx'],
}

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
