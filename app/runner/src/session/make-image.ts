// The runner's half of the image tools (`make_image`, `remove_background`), whose models run on the server, and of
// `show_images`, the agent's choice of its answer's results.
//
// Before a call: a picture the agent just wrote (a mask, a crop, a finished one) is only on this disk until the run ends, so
// the ones the call names by their `outputs/` path are sent first, through the files route every save takes (files/lend.ts).
// For a model it's a working file, so the run's end leaves it out. A chosen one is a result: it's left out only once the
// server says it saved it, so a choice that was refused or lost never costs the person the file.
//
// After it: the images the call made are in `inputs/` before the model reads the tool's answer, as a `library_get` file is, so a
// deck, a PDF or a page can use one in the same answer. The Worker saved each to the chat's `outputs/`; here it's copied to
// the `inputs/` path the answer names (files.ts `bringIn`), never into `outputs/`, where the run's end would save it twice.
import type { HookCallbackMatcher, HookInput, HookJSONOutput, Options } from '@anthropic-ai/claude-agent-sdk'
import { errnoOf } from '../files/files.ts'
import { createLend, type Lend } from '../files/lend.ts'
import { INHOUSE_MCP_SERVER } from '../guards/lists.ts'
import { LIBRARY_GET_HOOK_TIMEOUT_S, libraryGetHook, readAnswer, type BringInOutcome } from './library-get.ts'

export const MAKE_IMAGE_TOOL = `mcp__${INHOUSE_MCP_SERVER}__make_image`
export const REMOVE_BACKGROUND_TOOL = `mcp__${INHOUSE_MCP_SERVER}__remove_background`
export const SHOW_IMAGES_TOOL = `mcp__${INHOUSE_MCP_SERVER}__show_images`
const IMAGE_TOOLS: readonly string[] = [MAKE_IMAGE_TOOL, REMOVE_BACKGROUND_TOOL]
const LENDING_TOOLS: readonly string[] = [...IMAGE_TOOLS, SHOW_IMAGES_TOOL]

/** Why a call that names a file it can't work from is refused, and what to do. */
export const NOT_SENT = {
  missing: (path: string) => `${JSON.stringify(path)} isn't a file in outputs/. Write it there first, or pass a file_id.`,
  not_a_picture: (path: string) => `${JSON.stringify(path)} isn't a PNG, JPEG or WebP picture. Save it as one of those.`,
  too_large: (path: string) => `${JSON.stringify(path)} is over 12 MB. Make a smaller copy in outputs/ and pass that.`,
  failed: (path: string) => `${JSON.stringify(path)} couldn't be sent. Try the call once more; if it fails again, tell the person.`,
} as const

/** The same for a picture that can't be named as a result. It's saved at the run's end, as any file the agent made. */
export const NOT_SHOWN = {
  earlier: (path: string) => `${JSON.stringify(path)} is from an earlier answer, unchanged, and the person already has it there. Leave it out. If they asked for it again in this answer, save a copy under a new name in outputs/ and name that.`,
  missing: (path: string) => `${JSON.stringify(path)} isn't a file in outputs/. Name a picture that's there, or pass a file_id.`,
  not_a_picture: (path: string) => `${JSON.stringify(path)} isn't a PNG, JPEG or WebP picture. Leave it out: the person sees it after the results.`,
  too_large: (path: string) => `${JSON.stringify(path)} is over 12 MB. Leave it out: the person sees it after the results.`,
  failed: NOT_SENT.failed,
} as const

/** The `outputs/` paths a call names, each once. */
export function pathsToLend(input: unknown): string[] {
  const { references, images, mask } = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  return [...new Set([references, images, mask].flat())].filter((p): p is string => typeof p === 'string' && p.startsWith('outputs/'))
}

/** Sends what a call names before it runs; one it can't send refuses the call, with nothing made or paid. */
function lendHook(lend: Lend, stop: AbortSignal, log: (entry: Record<string, unknown>) => void): HookCallbackMatcher {
  const deny = (why: string): HookJSONOutput => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: why } })
  return {
    matcher: LENDING_TOOLS.join('|'),
    timeout: LIBRARY_GET_HOOK_TIMEOUT_S,
    onFailure: 'block',
    hooks: [
      async (input: HookInput): Promise<HookJSONOutput> => {
        if (input.hook_event_name !== 'PreToolUse' || !LENDING_TOOLS.includes(input.tool_name)) return {}
        const shows = input.tool_name === SHOW_IMAGES_TOOL
        for (const path of pathsToLend(input.tool_input)) {
          let sent: Awaited<ReturnType<Lend['send']>> | 'failed'
          try {
            sent = await lend.send(path, stop, shows)
          } catch (e) {
            log({ type: 'image_lend_failed', ...errnoOf(e) })
            sent = 'failed'
          }
          if (sent !== 'sent') return deny(shows || sent === 'earlier' ? `Nothing was chosen: ${NOT_SHOWN[sent](path)}` : `No picture was made: ${NOT_SENT[sent](path)}`)
          if (!shows) lend.leaveOut(path)
        }
        return {}
      },
    ],
  }
}

/** After a choice that went through: the server saved each picture it names, so the run's end doesn't save it again. */
function shownHook(lend: Lend): HookCallbackMatcher {
  return {
    matcher: SHOW_IMAGES_TOOL,
    hooks: [
      async (input: HookInput): Promise<HookJSONOutput> => {
        if (input.hook_event_name !== 'PostToolUse' || input.tool_name !== SHOW_IMAGES_TOOL) return {}
        if (readAnswer(input.tool_response, (o) => (Array.isArray(o.results) ? true : undefined)) === true) pathsToLend(input.tool_input).forEach((path) => lend.leaveOut(path))
        return {}
      },
    ],
  }
}

/** What the agent is told of images that aren't in `inputs/` after all. Their names are the server's own. */
export const NOT_HERE = (paths: readonly string[]) =>
  `Not in inputs/ after all: ${paths.map((p) => JSON.stringify(p)).join(', ')}. The person has ${paths.length === 1 ? 'it' : 'them'}, but you can't open or use ${paths.length === 1 ? 'it' : 'them'} in this answer. If you needed to, say so, and don't make ${paths.length === 1 ? 'it' : 'them'} again.`

/** The `inputs/` paths a successful call answered; none for a refusal. */
export const imagePathsOf = (response: unknown): string[] =>
  readAnswer(response, (o) => {
    if (!Array.isArray(o.images)) return undefined
    return o.images.flatMap((i: unknown) => {
      const path = typeof i === 'object' && i !== null ? (i as { path?: unknown }).path : undefined
      return typeof path === 'string' && path.startsWith('inputs/') ? [path] : []
    })
  }) ?? []

function makeImageHook(bringIn: (path: string, place: string) => Promise<BringInOutcome>, log: (entry: Record<string, unknown>) => void): HookCallbackMatcher {
  return {
    matcher: IMAGE_TOOLS.join('|'),
    timeout: LIBRARY_GET_HOOK_TIMEOUT_S,
    hooks: [
      async (input: HookInput): Promise<HookJSONOutput> => {
        if (input.hook_event_name !== 'PostToolUse' || !IMAGE_TOOLS.includes(input.tool_name)) return {}
        const missing: string[] = []
        for (const place of imagePathsOf(input.tool_response)) {
          try {
            if ((await bringIn(place.replace(/^inputs\//, 'outputs/'), place)) !== 'here') missing.push(place)
          } catch (e) {
            log({ type: 'make_image_restore_failed', ...errnoOf(e) })
            missing.push(place)
          }
        }
        return missing.length === 0 ? {} : { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: NOT_HERE(missing) } }
      },
    ],
  }
}

/** The session's hooks on the tools that bring files in or work from the agent's own: `files` is the running turn's, `stop` cuts what they fetch. */
export function fileHooks(d: Parameters<typeof createLend>[0] & { stop: AbortSignal }): Options['hooks'] {
  const lend = createLend(d)
  return {
    PreToolUse: [lendHook(lend, d.stop, d.log)],
    PostToolUse: [shownHook(lend), libraryGetHook((path) => d.files().bringIn(path, d.stop), d.log), makeImageHook((path, place) => d.files().bringIn(path, d.stop, place), d.log)],
  }
}
