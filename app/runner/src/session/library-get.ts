// A Library file the agent asked for mid-run lands in `inputs/` before the model reads the tool's answer.
// `library_get` (the Worker's `inhouse` server) copies the file into the chat's files as an attachment and answers its
// `path`; this PostToolUse hook then brings exactly that path in through the run's own restore step (the same proxy
// route, the egress's leak-check capture, the same path and symlink rules, the run's one restore budget, one restore at a
// time). The hook runs before the result goes back to the model, so "read it in inputs/" is true when the agent reads
// it; when it isn't, the hook says so and what to do instead.
import type { HookCallbackMatcher, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk'
import { LIBRARY_DATA_TEXT } from '../../../shared/files/names.ts'
import { errnoOf } from '../files/files.ts'
import { INHOUSE_MCP_SERVER } from '../guards/lists.ts'

export const LIBRARY_GET_TOOL = `mcp__${INHOUSE_MCP_SERVER}__library_get`
/** Seconds the hook may take: a 20 MB file through the proxy, with room to spare. */
export const LIBRARY_GET_HOOK_TIMEOUT_S = 120

export type BringInOutcome = 'here' | 'over_budget' | 'too_many_tokens' | 'too_big_to_check' | 'missing'

/**
 * What the agent is told when the copy isn't in `inputs/` after all (the tool's own answer says it's there). Each notice
 * names the path, which holds the file's name, so each ends with the names-are-data line as the tool's answers do.
 */
export const NOT_BROUGHT_IN: Record<Exclude<BringInOutcome, 'here'>, (path: string) => string> = {
  over_budget: (path) => `Not brought into inputs/ after all: ${JSON.stringify(path)} is over this run's file size budget. Don't look for it there; tell the person. ${LIBRARY_DATA_TEXT}`,
  too_many_tokens: (path) =>
    `Not brought into inputs/ after all: ${JSON.stringify(path)} holds more ids, emails or order numbers than the leak check can track. Don't look for it there or ask for it again; tell the person. ${LIBRARY_DATA_TEXT}`,
  too_big_to_check: (path) =>
    `Not brought into inputs/ after all: ${JSON.stringify(path)} is a file the leak check can't read in full (a text file too big for it, or an image whose details it can't read). Don't look for it there or ask for it again; tell the person. ${LIBRARY_DATA_TEXT}`,
  missing: (path) =>
    `Not brought into inputs/ after all: ${JSON.stringify(path)} isn't among this chat's files any more. Don't look for it there; find it again with library_search, and if it's gone, tell the person. ${LIBRARY_DATA_TEXT}`,
}
export const BRING_IN_FAILED =
  "The Library file couldn't be brought into inputs/ (the chat's files couldn't be read). Don't look for it there; try library_get once more, and if it fails again, tell the person."

const context = (additionalContext: string): HookJSONOutput => ({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext } })

/**
 * What `read` takes from a successful answer's data block, however the SDK hands the MCP result over (the content blocks,
 * the result with them, or their text joined); null for a refusal, or when no block has it.
 */
export function readAnswer<T>(response: unknown, read: (data: Record<string, unknown>) => T | undefined): T | null {
  const seen: unknown[] = [response]
  for (let i = 0; i < seen.length && i < 64; i++) {
    const v = seen[i]
    if (typeof v === 'string') {
      // The data block on its own, or as a line of the blocks' text joined into one string.
      for (const line of v.split('\n')) {
        if (!line.trimStart().startsWith('{')) continue
        try {
          seen.push(JSON.parse(line))
        } catch {
          continue
        }
      }
    } else if (Array.isArray(v)) seen.push(...v)
    else if (typeof v === 'object' && v !== null) {
      const o = v as Record<string, unknown>
      if (o.isError === true || typeof o.error === 'string') return null
      const found = read(o)
      if (found !== undefined) return found
      seen.push(...Object.values(o))
    }
  }
  return null
}

/** The `path` a successful `library_get` answered (`{"file_id":...,"path":"inputs/..."}`); null for a refusal. */
export const pathOf = (response: unknown): string | null =>
  readAnswer(response, (o) => (typeof o.file_id === 'string' && typeof o.path === 'string' && o.path.startsWith('inputs/') ? o.path : undefined))

/**
 * The hook: after each successful `library_get` call, `bringIn` brings the answered path in; when it isn't there after
 * all, or the bring-in failed (logged by code only, never a path), the agent is told and told what to do.
 */
export function libraryGetHook(bringIn: (path: string) => Promise<BringInOutcome>, log: (entry: Record<string, unknown>) => void): HookCallbackMatcher {
  return {
    matcher: LIBRARY_GET_TOOL,
    timeout: LIBRARY_GET_HOOK_TIMEOUT_S,
    hooks: [
      async (input: HookInput): Promise<HookJSONOutput> => {
        if (input.hook_event_name !== 'PostToolUse' || input.tool_name !== LIBRARY_GET_TOOL) return {}
        // A refusal already says what to do; nothing was copied, so nothing to bring in.
        const path = pathOf(input.tool_response)
        if (path === null) return {}
        let outcome: BringInOutcome
        try {
          outcome = await bringIn(path)
        } catch (e) {
          log({ type: 'library_get_restore_failed', ...errnoOf(e) })
          return context(BRING_IN_FAILED)
        }
        return outcome === 'here' ? {} : context(NOT_BROUGHT_IN[outcome](path))
      },
    ],
  }
}
