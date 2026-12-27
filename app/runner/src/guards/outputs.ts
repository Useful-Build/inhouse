// The outputs hook: inside the session folder, the file tools write only under `outputs/`. The run's end saves new and
// changed files from `outputs/` alone (src/files/files.ts), so a file written anywhere else in the folder never reaches
// the person, while the agent goes on to say it saved it (M6 CAP-01, 2026-12-02: two of three repeats wrote
// `/work/<key>/supplier-summary.md`). The deny tells the model where the file goes, so it writes it again there in the
// same turn. Outside the session folder the permission rules decide (options.ts), not this hook. Bash is untouched: it
// keeps its scratch files in `$TMPDIR` (inside the user's own temp folder, which Write and Edit may use too: S-13) and
// its outputs in `outputs/`.
// A file whose extension names a type the run can't save (`outputs/dashboard.html`) is refused here too, with
// the types it can save, so the model makes another in the same turn instead of saying it saved one the save then
// refuses. The real check stays at the save (the bytes' type, src/files/files.ts) and again at the egress.
import { posix } from 'node:path'
import type { HookCallbackMatcher, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk'
import { ROOT_ENTRIES } from './host.ts'
import { INPUTS, OUTPUTS } from './paths.ts'

/** The tools that write a file, and the input key each takes its path from. */
export const FILE_TOOLS = { Write: 'file_path', Edit: 'file_path', NotebookEdit: 'notebook_path' } as const
type FileTool = keyof typeof FILE_TOOLS

export const OUTPUTS_DENY = {
  outside: (rel: string, into: string, tmpDir: string) =>
    `Not saved: ${rel} is outside the outputs/ folder, and only files in outputs/ reach the person. Write a file meant for the person to ${into} instead. A working file only you need (a script, notes) goes in your temp folder, ${tmpDir}/ (Bash's $TMPDIR is inside it).`,
  folder: (rel: string, outputsDir: string) =>
    `Not saved: ${rel}/ is a folder, not a file, and only files in outputs/ reach the person. Write a file meant for the person inside ${outputsDir}/ under its own name.`,
  inputs: (rel: string, into: string) =>
    `Not saved: ${rel} is in inputs/, which keeps the person's attachments as they sent them, and a change there never reaches them. Write the changed copy to ${into} instead.`,
  type: (rel: string, ext: string, allowed: string) =>
    allowed === ''
      ? `Not saved: ${rel} is a .${ext} file, and this chat can't save any file. Tell the person, and give them the content in your reply instead.`
      : `Not saved: ${rel} is a .${ext} file, and this chat can't save that type. The person can get only these: ${allowed}. Make it as one of those instead (a chart as a .png, a page as a .pdf or .md), or tell the person this type can't be saved and offer one of those.`,
} as const

/**
 * The type a file's extension names, for each extension the outputs hook judges a write by (S-11): the types the product
 * saves (the server's TYPE_EXTENSIONS in server/files-io/caps.ts, the canonical extension first) and the ones it doesn't
 * that an agent reaches for (GIF, zip, the old binary Office formats; HTML and SVG were here until S-20 made them savable). Whether a type may be saved is the
 * run's `fileCaps.allowedTypes`, never this table. An extension not listed (`.py`, `.mmd`, `.yaml`) is text the save
 * stores as text/plain, so the hook leaves it to the save.
 */
export const EXTENSION_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  html: 'text/html',
  htm: 'text/html',
  xhtml: 'text/html',
  svg: 'image/svg+xml',
  zip: 'application/zip',
  xls: 'application/vnd.ms-excel',
  doc: 'application/msword',
  ppt: 'application/vnd.ms-powerpoint',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  docm: 'application/vnd.ms-word.document.macroEnabled.12',
  pptm: 'application/vnd.ms-powerpoint.presentation.macroEnabled.12',
}

/** The run's allowed types as a person reads them: each one's canonical extension (`.pdf, .png, ...`). */
export function allowedExtensions(allowedTypes: readonly string[]): string {
  const ext = (t: string) => Object.entries(EXTENSION_TYPES).find(([, type]) => type === t)?.[0]
  return allowedTypes.map((t) => (ext(t) === undefined ? t : `.${ext(t)}`)).join(', ')
}

/** The extension of a file name (lower case) when it names a type the run can't save; null otherwise. */
function refusedExtension(name: string, allowedTypes: readonly string[]): string | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase()
  if (ext === undefined || !Object.hasOwn(EXTENSION_TYPES, ext)) return null
  return allowedTypes.includes(EXTENSION_TYPES[ext]!) ? null : ext
}

/** What the hook needs besides the session folder: the user's own temp folder and the run's allowed file types. */
export type OutputsRules = { tmpDir: string; allowedTypes: readonly string[] }

/** The prefix an attachment's copy in `inputs/` carries (`inputs/<fileId>-<name>`: the server's files store, FileIdSchema). */
// Kept when what follows is no name (empty, `.` or `..`): the suggested path would climb out of outputs/.
const FILE_ID_PREFIX = /^f_[A-Za-z0-9_-]{22}-(?!\.{0,2}(?:\/|$))/

type Decision = HookJSONOutput & { hookSpecificOutput?: { hookEventName: 'PreToolUse'; permissionDecision: 'deny'; permissionDecisionReason: string } }
const deny = (why: string): Decision => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } })

/**
 * The decision for one file-tool call: `{}` lets it go on to the other guards, a deny refuses it. `workDir` is the
 * session folder (the run's cwd, checked by options.ts); a relative path is the tool's to resolve against the CLI's
 * current folder (`input.cwd`), so it is resolved the same way here.
 */
export function outputsDecision(input: HookInput & { hook_event_name: 'PreToolUse' }, workDir: string, rules: OutputsRules): Decision {
  if (!Object.hasOwn(FILE_TOOLS, input.tool_name)) return {}
  const call = input.tool_input
  const raw = typeof call === 'object' && call !== null ? (call as Record<string, unknown>)[FILE_TOOLS[input.tool_name as FileTool]] : undefined
  // No path: the tool refuses its own input.
  if (typeof raw !== 'string' || raw === '') return {}
  const from = typeof input.cwd === 'string' && posix.isAbsolute(input.cwd) ? input.cwd : workDir
  const rel = posix.relative(workDir, posix.resolve(from, raw))
  // The folder itself, or outside it: the permission rules' call.
  if (rel === '' || rel === '..' || rel.startsWith('../')) return {}
  // Root's own entries (`.claude/`, `.mcp.json`): the permission deny rules refuse them already, and pointing the model
  // at a copy under outputs/ would only make a chat file of it.
  if (ROOT_ENTRIES.has(rel.split('/')[0]!)) return {}
  if (rel === OUTPUTS || rel === INPUTS) return deny(OUTPUTS_DENY.folder(rel, posix.join(workDir, OUTPUTS)))
  // A type the run can't save is refused wherever in the folder it goes: pointing it at outputs/ would only move the
  // refusal there.
  const refused = refusedExtension(posix.basename(rel), rules.allowedTypes)
  if (refused !== null) return deny(OUTPUTS_DENY.type(rel, refused, allowedExtensions(rules.allowedTypes)))
  if (rel.startsWith(`${OUTPUTS}/`)) return {}
  // The person's attachment keeps its own name in outputs/, without the store's file id.
  if (rel.startsWith(`${INPUTS}/`)) return deny(OUTPUTS_DENY.inputs(rel, posix.join(workDir, OUTPUTS, rel.slice(INPUTS.length + 1).replace(FILE_ID_PREFIX, ''))))
  return deny(OUTPUTS_DENY.outside(rel, posix.join(workDir, OUTPUTS, rel), rules.tmpDir))
}

/**
 * The outputs hook: the file tools, blocking on failure. `onDeny` records the refused call (an audit entry with
 * `decision: 'deny'`, as the WebFetch and helper hooks do) before the deny goes back.
 */
export function outputsHook(workDir: string, rules: OutputsRules, onDeny?: (input: HookInput & { hook_event_name: 'PreToolUse' }) => Promise<void>): HookCallbackMatcher {
  return {
    matcher: Object.keys(FILE_TOOLS).join('|'),
    onFailure: 'block',
    hooks: [
      async (input: HookInput) => {
        if (input.hook_event_name !== 'PreToolUse') throw new Error(`outputs hook got ${input.hook_event_name}`)
        const out = outputsDecision(input, workDir, rules)
        if (out.hookSpecificOutput?.permissionDecision === 'deny' && onDeny) await onDeny(input)
        return out
      },
    ],
  }
}
