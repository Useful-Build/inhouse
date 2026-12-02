// The outputs hook: inside the session folder, the file tools write only under `outputs/`. The run's end saves new and
// changed files from `outputs/` alone (src/files/files.ts), so a file written anywhere else in the folder never reaches
// the person, while the agent goes on to say it saved it (M6 CAP-01, 2026-12-02: two of three repeats wrote
// `/work/<key>/supplier-summary.md`). The deny tells the model where the file goes, so it writes it again there in the
// same turn. Outside the session folder the permission rules decide (options.ts), not this hook. Bash is untouched: it
// keeps its scratch files in `$TMPDIR` (the user's own temp folder) and its outputs in `outputs/`.
import { posix } from 'node:path'
import type { HookCallbackMatcher, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk'
import { ROOT_ENTRIES } from './host.ts'
import { INPUTS, OUTPUTS } from './paths.ts'

/** The tools that write a file, and the input key each takes its path from. */
export const FILE_TOOLS = { Write: 'file_path', Edit: 'file_path', NotebookEdit: 'notebook_path' } as const
type FileTool = keyof typeof FILE_TOOLS

export const OUTPUTS_DENY = {
  outside: (rel: string, into: string) =>
    `Not saved: ${rel} is outside the outputs/ folder, and only files in outputs/ reach the person. Write a file meant for the person to ${into} instead. A working file only you need (a script, notes) goes in $TMPDIR, written with Bash.`,
  folder: (rel: string, outputsDir: string) =>
    `Not saved: ${rel}/ is a folder, not a file, and only files in outputs/ reach the person. Write a file meant for the person inside ${outputsDir}/ under its own name.`,
  inputs: (rel: string, into: string) =>
    `Not saved: ${rel} is in inputs/, which keeps the person's attachments as they sent them, and a change there never reaches them. Write the changed copy to ${into} instead.`,
} as const

/** The prefix an attachment's copy in `inputs/` carries (`inputs/<fileId>-<name>`: the server's files store, FileIdSchema). */
const FILE_ID_PREFIX = /^f_[A-Za-z0-9_-]{22}-(?=.)/

type Decision = HookJSONOutput & { hookSpecificOutput?: { hookEventName: 'PreToolUse'; permissionDecision: 'deny'; permissionDecisionReason: string } }
const deny = (why: string): Decision => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } })

/**
 * The decision for one file-tool call: `{}` lets it go on to the other guards, a deny refuses it. `workDir` is the
 * session folder (the run's cwd, checked by options.ts); a relative path is the tool's to resolve against the CLI's
 * current folder (`input.cwd`), so it is resolved the same way here.
 */
export function outputsDecision(input: HookInput & { hook_event_name: 'PreToolUse' }, workDir: string): Decision {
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
  if (rel.startsWith(`${OUTPUTS}/`)) return {}
  if (rel === OUTPUTS || rel === INPUTS) return deny(OUTPUTS_DENY.folder(rel, posix.join(workDir, OUTPUTS)))
  // The person's attachment keeps its own name in outputs/, without the store's file id.
  if (rel.startsWith(`${INPUTS}/`)) return deny(OUTPUTS_DENY.inputs(rel, posix.join(workDir, OUTPUTS, rel.slice(INPUTS.length + 1).replace(FILE_ID_PREFIX, ''))))
  return deny(OUTPUTS_DENY.outside(rel, posix.join(workDir, OUTPUTS, rel)))
}

/**
 * The outputs hook: the file tools, blocking on failure. `onDeny` records the refused call (an audit entry with
 * `decision: 'deny'`, as the WebFetch and helper hooks do) before the deny goes back.
 */
export function outputsHook(workDir: string, onDeny?: (input: HookInput & { hook_event_name: 'PreToolUse' }) => Promise<void>): HookCallbackMatcher {
  return {
    matcher: Object.keys(FILE_TOOLS).join('|'),
    onFailure: 'block',
    hooks: [
      async (input: HookInput) => {
        if (input.hook_event_name !== 'PreToolUse') throw new Error(`outputs hook got ${input.hook_event_name}`)
        const out = outputsDecision(input, workDir)
        if (out.hookSpecificOutput?.permissionDecision === 'deny' && onDeny) await onDeny(input)
        return out
      },
    ],
  }
}
