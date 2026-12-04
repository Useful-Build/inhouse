// Stage 2 S-38: a Library file the agent asked for mid-run lands in `inputs/` before the model reads the tool's answer.
// `library_get` (the Worker's `inhouse` server) copies the file into the chat's files as an attachment; this PostToolUse
// hook then brings in what the chat gained since the run's first restore, through the same restore (the same proxy
// route, the egress's leak-check capture, the same path and symlink rules, the run's one restore budget). The hook runs
// before the result goes back to the model, so "read it in inputs/" is true when the agent reads it.
import type { HookCallbackMatcher, HookInput, HookJSONOutput } from '@anthropic-ai/claude-agent-sdk'
import { errnoOf } from '../files/files.ts'
import { INHOUSE_MCP_SERVER } from '../guards/lists.ts'

export const LIBRARY_GET_TOOL = `mcp__${INHOUSE_MCP_SERVER}__library_get`
/** Seconds the hook may take: a 20 MB file through the proxy, with room to spare. */
export const LIBRARY_GET_HOOK_TIMEOUT_S = 120

/** What the agent is told when the copy didn't reach `inputs/` (the tool's own answer says it's there). */
export const NOT_BROUGHT_IN = (names: string): string =>
  `Not brought into inputs/ after all: ${names}. It's over this run's file size budget, or holds more ids, emails or order numbers than the leak check can track. Don't look for it there; tell the person.`
export const BRING_IN_FAILED =
  "The Library file couldn't be brought into inputs/ (the chat's files couldn't be read). Don't look for it there; try library_get once more, and if it fails again, tell the person."

const context = (additionalContext: string): HookJSONOutput => ({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext } })

/**
 * The hook: after each `library_get` call (refused ones too: then there is nothing new to bring in), `bringIn` restores
 * the chat's new files; a file left out, or a restore that failed (logged by code only, never a path), is said to the agent.
 */
export function libraryGetHook(bringIn: () => Promise<{ leftOut: string[] }>, log: (entry: Record<string, unknown>) => void): HookCallbackMatcher {
  return {
    matcher: LIBRARY_GET_TOOL,
    timeout: LIBRARY_GET_HOOK_TIMEOUT_S,
    hooks: [
      async (input: HookInput): Promise<HookJSONOutput> => {
        if (input.hook_event_name !== 'PostToolUse' || input.tool_name !== LIBRARY_GET_TOOL) return {}
        let leftOut: string[]
        try {
          leftOut = (await bringIn()).leftOut
        } catch (e) {
          log({ type: 'library_get_restore_failed', ...errnoOf(e) })
          return context(BRING_IN_FAILED)
        }
        return leftOut.length === 0 ? {} : context(NOT_BROUGHT_IN(leftOut.join(', ')))
      },
    ],
  }
}
