// The structured-output size refusal. A JSON Schema can only limit characters, while the run's cap
// (STRUCTURED_OUTPUT_MAX_BYTES) counts UTF-8 bytes, so a result that fits its schema can still be over it in a script
// that takes two to four bytes a character. After the run that is a failed run; refused here, on the `StructuredOutput`
// call itself, the model is told and answers again, shorter.
import type { HookCallbackMatcher, HookInput, Options } from '@anthropic-ai/claude-agent-sdk'
import { STRUCTURED_OUTPUT_MAX_BYTES, jsonBytes } from '../../../shared/protocol/index.ts'

export const structuredOverCap = (bytes: number): string =>
  `Not accepted: the result is ${bytes} bytes as UTF-8 JSON and the limit is ${STRUCTURED_OUTPUT_MAX_BYTES} bytes. Characters outside plain English take 2 to 4 bytes each, so the character limits alone don't keep you under it. Call StructuredOutput again with the same entries and every text written shorter, to about ${Math.floor((STRUCTURED_OUTPUT_MAX_BYTES / bytes) * 90)}% of its length or less.`

export const structuredSizeHook: HookCallbackMatcher = {
  matcher: 'StructuredOutput',
  onFailure: 'block',
  hooks: [
    async (input: HookInput) => {
      if (input.hook_event_name !== 'PreToolUse') throw new Error(`structured output hook got ${input.hook_event_name}`)
      const bytes = jsonBytes(input.tool_input)
      if (bytes <= STRUCTURED_OUTPUT_MAX_BYTES) return {}
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: structuredOverCap(bytes) } }
    },
  ],
}

/** The run's own hooks, with the size refusal when it asks for structured output. */
export function runHooks(hooks: Options['hooks'], structured: boolean): Pick<Options, 'hooks'> {
  if (!structured) return hooks ? { hooks } : {}
  return { hooks: { ...hooks, PreToolUse: [...(hooks?.PreToolUse ?? []), structuredSizeHook] } }
}
