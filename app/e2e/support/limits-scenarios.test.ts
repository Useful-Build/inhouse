// The scripted write-loop scenario (test/scripted-model/scenarios/limits.ts) the sandbox spec relies on
// (e2e/api/write-loop.spec.ts). It can only run in a container on the deployed test build, so its 500 calls are proved
// here, against the scripted model itself. Ways it could fail, written first:
//  - a collected call repeats another's order and tag, so the batch keeps one item for their shared payload instead of
//    one item per call;
//  - a call names an order the fake store doesn't hold, so its send fails and gives its unit back.
import { describe, expect, test } from 'vitest'
import { HARNESS_MODEL, SCENARIOS } from '../../test/scripted-model/scenarios.ts'
import { WRITE_LOOP_CALLS, WRITE_LOOP_DONE, WRITE_LOOP_TOOL, WRITE_LOOP_TURNS } from '../../test/scripted-model/scenarios/limits.ts'
import type { MessagesRequest, ScriptedBlock, ScriptedTurn } from '../../test/scripted-model/index.ts'

type Call = Extract<ScriptedBlock, { type: 'tool_use' }>

const request: MessagesRequest = {
  model: HARNESS_MODEL,
  tools: [{ name: WRITE_LOOP_TOOL }],
  messages: [{ role: 'user', content: 'scenario:write-loop loop-tag:wl-test tag every order' }],
}
const blocksOf = (turn: ScriptedTurn): ScriptedBlock[] => (turn.contentFor ? turn.contentFor(request) : turn.content)

describe('the write-loop scenario', () => {
  test('its 500 calls collect on distinct payloads, each on an order the fake store holds', () => {
    const scenario = SCENARIOS['write-loop']!
    expect(scenario.turns).toHaveLength(WRITE_LOOP_TURNS + 1)
    const calls = scenario.turns.flatMap((t) => blocksOf(t!)).filter((b): b is Call => b.type === 'tool_use')
    expect(calls).toHaveLength(WRITE_LOOP_CALLS)
    for (const call of calls) {
      expect(call.name).toBe(WRITE_LOOP_TOOL)
      const input = call.input as { orderIds: string[]; tags: string[] }
      expect(input.tags).toEqual(['wl-test'])
      expect(input.orderIds).toHaveLength(1)
      const n = Number(/^gid:\/\/shopify\/Order\/(\d+)$/.exec(input.orderIds[0]!)?.[1])
      expect(n >= 9001 && n <= 9003 || n >= 9201 && n <= 9700, `order ${String(n)} is one the fake store holds`).toBe(true)
    }
    // Calls 1 to 49 run under the permission; calls 50 to 500 collect and each needs its own payload.
    const collected = calls.slice(49).map((c) => JSON.stringify(c.input))
    expect(new Set(collected).size, 'each collected call has its own payload').toBe(WRITE_LOOP_CALLS - 49)
    const last = scenario.turns.at(-1)!
    expect(blocksOf(last).map((b) => ('text' in b ? b.text : ''))).toEqual([WRITE_LOOP_DONE])
  })
})
