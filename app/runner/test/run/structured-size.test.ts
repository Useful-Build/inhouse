// Ways it could fail: a result that fits the morning check's schema in a 3- or 4-byte script is let through though over
// the byte cap (the run then fails); a result at the cap is refused; another tool is judged; a run asked for structured
// output goes without the refusal, or one that isn't gets it.
import { fc, test } from '@fast-check/vitest'
import type { HookInput } from '@anthropic-ai/claude-agent-sdk'
import { describe, expect, it } from 'vitest'
import { runHooks, structuredSizeHook } from '../../src/session/structured-size.ts'
import { ITEMS_MAX, KIND_KEYS, MorningCheckWireResultSchema, WIRE_CELL_MAX, WIRE_SOURCE_TEXT_MAX } from '../../../shared/contract/today.ts'
import { STRUCTURED_OUTPUT_MAX_BYTES, jsonBytes } from '../../../shared/protocol/index.ts'

const run = (input: unknown) =>
  structuredSizeHook.hooks[0]!({ hook_event_name: 'PreToolUse', tool_name: 'StructuredOutput', tool_input: input, tool_use_id: 'u1' } as unknown as HookInput, 'u1', { signal: new AbortController().signal })

/** Every text at its limit in `ch`, counted as the schema counts it (UTF-16 units). */
const atLimits = (ch: string) => {
  const s = (max: number) => ch.repeat(Math.floor(max / ch.length))
  const item = (key: string) => ({
    key, sev: '#b23c22', area: 'Money', title: s(120), sub: s(200), number: null, measure: null, cost: null, costNote: s(100), next: s(140),
    found: Array.from({ length: 6 }, () => [s(WIRE_CELL_MAX), s(WIRE_CELL_MAX)]),
    sources: Array.from({ length: 10 }, () => ({ n: s(40), text: s(WIRE_SOURCE_TEXT_MAX) })), since: s(40),
  })
  return { coverage: 'complete', gaps: [], items: KIND_KEYS.slice(0, ITEMS_MAX).map(item), leads: [], more: [], ignored: [] }
}

const denied = (out: unknown) => (out as { hookSpecificOutput?: { permissionDecision?: string } }).hookSpecificOutput?.permissionDecision === 'deny'

describe('the structured-output size hook', () => {
  it.each([['3-byte', '検'], ['4-byte', '𠮷']])('refuses a %s result that fits the schema and is over the cap', async (_name, ch) => {
    const result = atLimits(ch)
    expect(MorningCheckWireResultSchema.safeParse(result).success).toBe(true)
    expect(jsonBytes(result)).toBeGreaterThan(STRUCTURED_OUTPUT_MAX_BYTES)
    const out = await run(result)
    expect(denied(out)).toBe(true)
    expect(JSON.stringify(out)).toContain(`${jsonBytes(result)} bytes`)
  })

  test.prop([fc.constantFrom('a', 'é', '検', '𠮷', '"', '\u0001'), fc.integer({ min: 1, max: 3 * STRUCTURED_OUTPUT_MAX_BYTES })])(
    'lets a result through exactly when its bytes are within the cap', async (ch, n) => {
      const result = { text: ch.repeat(Math.ceil(n / jsonBytes(ch))) }
      expect(denied(await run(result))).toBe(jsonBytes(result) > STRUCTURED_OUTPUT_MAX_BYTES)
    })

  it('is added, for StructuredOutput alone, exactly when the run asks for structured output, after the run\'s own hooks', () => {
    const own = { matcher: 'x', hooks: [] }
    expect(structuredSizeHook.matcher).toBe('StructuredOutput')
    expect(runHooks({ PreToolUse: [own] }, true).hooks!.PreToolUse).toEqual([own, structuredSizeHook])
    expect(runHooks({ PreToolUse: [own] }, false).hooks!.PreToolUse).toEqual([own])
    expect(runHooks(undefined, false)).toEqual({})
  })
})
