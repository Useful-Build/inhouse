// The CLI's hook matching, stood in for the guard tests.
import type { HookCallbackMatcher, HookInput } from '@anthropic-ai/claude-agent-sdk'

/** Runs every matcher that applies to the tool (no `matcher`: every tool), in order, as the CLI does. */
export async function runHooks(matchers: HookCallbackMatcher[], input: HookInput & { tool_name: string; tool_use_id: string }) {
  const outs: unknown[] = []
  for (const m of matchers) {
    if (m.matcher !== undefined && !new RegExp(`^(?:${m.matcher})$`).test(input.tool_name)) continue
    for (const h of m.hooks) outs.push(await h(input, input.tool_use_id, { signal: new AbortController().signal }))
  }
  return outs
}

export const denied = (outs: unknown[]) =>
  outs.some((o) => (o as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision === 'deny')
