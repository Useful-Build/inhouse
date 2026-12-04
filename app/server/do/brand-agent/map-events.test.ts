// The outcome map and the SDK mapping (p3-design 2 and 4.5) against literal fixtures: SDK result shapes as the runner
// forwards them (`finished` from the SDK's `result` message) and assistant messages. Ways it can fail:
//  1. an error result reads as done, or a success after our interrupt as done;
//  2. `interrupted` is reported when we never asked for it;
//  3. a subagent's text becomes part of the answer; a tool call isn't a step; a truncated message is mapped.
import { describe, expect, it } from 'vitest'
import { mapSdkMessage, outcomeOf } from './map-events.ts'
import { CODE_RUN_TOOL } from './invocations.ts'
import { CODE_RUN_TOOL_NAME } from '../../../shared/step-label.ts'

const finished = (subtype: string, isError: boolean) => ({ type: 'finished' as const, subtype, isError, numTurns: 2, costUsd: 0.05, usage: { input_tokens: 10 } })

describe('outcomeOf (failures 1, 2)', () => {
  it.each([
    ['success', false, false, { outcome: 'done' }],
    ['success', false, true, { outcome: 'interrupted' }],
    ['error_max_turns', true, false, { outcome: 'failed', reason: 'max_turns' }],
    ['error_max_budget_usd', true, false, { outcome: 'failed', reason: 'turn_budget' }],
    ['error_during_execution', true, false, { outcome: 'failed', reason: 'sdk_error' }],
    ['error_during_execution', true, true, { outcome: 'interrupted' }],
    // PR 5 (ask C): the SDK's structured-output give-up is the `structured_output` failure, not a generic one.
    ['error_max_structured_output_retries', true, false, { outcome: 'failed', reason: 'structured_output' }],
    ['success', true, false, { outcome: 'failed', reason: 'sdk_error' }],
  ] as const)('finished %s (isError %s, asked %s)', (subtype, isError, asked, want) => {
    expect(outcomeOf(finished(subtype, isError), asked)).toEqual(want)
  })
  it.each([
    ['interrupted', true, { outcome: 'interrupted' }],
    ['interrupted', false, { outcome: 'failed', reason: 'unknown' }],
    ['stopped', false, { outcome: 'stopped' }],
    ['timeout', false, { outcome: 'failed', reason: 'timeout' }],
    ['store', false, { outcome: 'failed', reason: 'store' }],
    ['session_crashed', false, { outcome: 'failed', reason: 'session_crashed' }],
    // PR 5 (ask C): TurnFailure has `structured_output` now (it read sdk_error until then).
    ['structured_output', false, { outcome: 'failed', reason: 'structured_output' }],
  ] as const)('failed %s (asked %s)', (reason, asked, want) => {
    expect(outcomeOf({ type: 'failed', reason, message: 'm' }, asked)).toEqual(want)
  })
})

describe('mapSdkMessage (failure 3)', () => {
  it('text and tool_use blocks, in order; labels from the map', () => {
    const msg = { type: 'assistant', message: { content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'tu', name: 'mcp__inhouse__memory_search', input: {} }, { type: 'tool_use', id: 'tu2', name: 'Mystery', input: {} }, { type: 'thinking', thinking: 'x' }] } }
    expect(mapSdkMessage(msg, false)).toEqual([
      { kind: 'text', text: 'Looking.' },
      { kind: 'step', label: 'Searching memory', tool: 'mcp__inhouse__memory_search', toolUseId: 'tu' },
      { kind: 'step', label: 'Using a tool', tool: 'Mystery', toolUseId: 'tu2' },
    ])
  })
  it('a script is its own step ("Running a script"): code_run on the apps server; every other tool, and a lookalike name, stays "Using a tool"', () => {
    const calling = (name: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu', name, input: {} }] } })
    const label = (name: string) => (mapSdkMessage(calling(name), false)[0] as { label: string }).label
    expect(label('mcp__apps__code_run')).toBe('Running a script')
    for (const other of ['mcp__actions__code_run', 'mcp__apps__code_describe', 'mcp__inhouse__code_run', 'mcp__apps__code_run2', 'mcp__apps__toString', 'mcp__actions__kestreldesk_close_ticket']) expect(label(other), other).toBe('Using a tool')
  })
  it('a built-in connector\'s tool names that connector and carries its key (U-13): a read and a proposed change', () => {
    const calling = (name: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tu', name, input: {} }] } })
    expect(mapSdkMessage(calling('mcp__apps__shopify_orders_search'), false)).toEqual([{ kind: 'step', label: 'Reading Shopify', tool: 'mcp__apps__shopify_orders_search', app: 'shopify', toolUseId: 'tu' }])
    expect(mapSdkMessage(calling('mcp__apps__slack_search_public'), false)).toEqual([{ kind: 'step', label: 'Reading Slack', tool: 'mcp__apps__slack_search_public', app: 'slack', toolUseId: 'tu' }])
    expect(mapSdkMessage(calling('mcp__actions__shopify_order_tag_add'), false)).toEqual([{ kind: 'step', label: 'Asking to change Shopify', tool: 'mcp__actions__shopify_order_tag_add', app: 'shopify', toolUseId: 'tu' }])
    // A connection by address, a bare prefix and another server's tool keep the plain words and no key.
    for (const other of ['mcp__apps__kestreldesk_tickets_search', 'mcp__apps__shopify_', 'mcp__apps__shopify', 'mcp__inhouse__shopify_orders_search', 'mcp__apps__mcp_tool_call']) {
      expect(mapSdkMessage(calling(other), false), other).toEqual([{ kind: 'step', label: 'Using a tool', tool: other, toolUseId: 'tu' }])
    }
  })
  it('the shared code_run name is the invocations table\'s', () => {
    expect(CODE_RUN_TOOL_NAME).toBe(CODE_RUN_TOOL)
  })
  it("a subagent's text is not part of the answer; its tool calls are steps", () => {
    const msg = { type: 'assistant', parent_tool_use_id: 'tu_parent', message: { content: [{ type: 'text', text: 'inner' }, { type: 'tool_use', id: 'x', name: 'WebFetch', input: {} }] } }
    expect(mapSdkMessage(msg, false)).toEqual([{ kind: 'step', label: 'Reading a web page', tool: 'WebFetch', toolUseId: 'x' }])
  })
  it('a tool_use block without a string id gives a step without one (the eval trace keys inputs by it)', () => {
    const msg = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: {} }, { type: 'tool_use', id: 7, name: 'Read', input: {} }] } }
    expect(mapSdkMessage(msg, false)).toEqual([{ kind: 'step', label: 'Reading a file', tool: 'Read' }, { kind: 'step', label: 'Reading a file', tool: 'Read' }])
  })
  it('results, user messages, system messages and truncated stubs give nothing', () => {
    expect(mapSdkMessage({ type: 'result', subtype: 'success', result: 'x' }, false)).toEqual([])
    expect(mapSdkMessage({ type: 'user', message: { content: [{ type: 'text', text: 'q' }] } }, false)).toEqual([])
    expect(mapSdkMessage({ type: 'system', subtype: 'init' }, false)).toEqual([])
    expect(mapSdkMessage({ type: 'assistant', subtype: 'x', bytes: 300000 }, true)).toEqual([])
  })
})

describe('mapSdkMessage: the answer check\'s mark (S-26, PR #921 round 1)', () => {
  it('a text block the egress checked maps to a checked text; any other value, or none, maps to an unchecked one', () => {
    const msg = { type: 'assistant', message: { content: [
      { type: 'text', text: 'Checked.', inhouse_links_checked: true },
      { type: 'text', text: 'Forged.', inhouse_links_checked: 'true' },
      { type: 'text', text: 'Old.' },
    ] } }
    expect(mapSdkMessage(msg, false)).toEqual([
      { kind: 'text', text: 'Checked.', linksChecked: true }, { kind: 'text', text: 'Forged.' }, { kind: 'text', text: 'Old.' },
    ])
  })
})
