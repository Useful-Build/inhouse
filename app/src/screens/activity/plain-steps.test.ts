// The Activity sheet's "How your Inhouse agent worked it out". Ways it could fail, written down first:
//  1. a mechanic leaks into a sentence: a model's id, a timing, a bracketed reason, the run's root line;
//  2. a tool step reads as a label, not a sentence ("Shopify · orders" as is), or a write reads as a look;
//  3. a live product label stays in the present tense ("Checking what it remembers");
//  4. every recorded demo trace gives at least one sentence, each one capitalised and ending on a full stop.
import { describe, expect, test } from 'vitest'
import type { AgentData, Trace, TraceStep } from '../../agent/types'
import traces from '../../agent/sample-data/traces.json'
import { stepLater } from '../chat/step-data'
import { plainSteps, sentence } from './plain-steps'

await stepLater.load()

const data = { tools: { details: {} } } as unknown as AgentData
const step = (label: string, kind: TraceStep['kind'], detail = ''): TraceStep => ({ label, kind, startMs: 0, endMs: 1200, depth: 1, detail })
const run = (...steps: TraceStep[]): Trace => ({ id: 't', title: 'A run', durationMs: 1200, cost: { minor: 4, currency: 'USD' }, tokens: '1.2k', steps: [step('Inhouse agent', 'root'), ...steps] })

describe('plain steps', () => {
  test('no root, no model id, no bracketed reason, no bare Answer (failure 1)', () => {
    expect(plainSteps(data, run(step('claude-sonnet-5-6', 'model', '120 in · 40 out'), step('Waiting for ShipBob (rate limit)', 'wait'), step('Answer', 'answer'))))
      .toEqual(['Waited for ShipBob.'])
  })
  test('tool steps read as sentences; a write says what it did (failure 2)', () => {
    expect(plainSteps(data, run(
      step('Shopify · orders, stock, returns', 'tool'),
      step('Library · saved the report', 'tool'),
      step('Memory · how your team wants it done', 'tool'),
      step('Your tools · the numbers behind the problem', 'tool'),
      step('Kestrel price list', 'tool'),
      step('PO sheet · Kestrel lead time', 'tool'),
      step('Hand off to the routine builder', 'handoff'),
      step('Worked out the fix', 'model'),
    ))).toEqual([
      'Looked at orders, stock, returns in Shopify.',
      'Saved the report in Library.',
      'Remembered how your team wants it done.',
      'Looked at the numbers behind the problem in your tools.',
      'Looked at Kestrel price list.',
      'Looked at Kestrel lead time in PO sheet.',
      'Handed off to the routine builder.',
      'Worked out the fix.',
    ])
  })
  test('a product label is said in the past, and a repeat of the line before is dropped (failure 3)', () => {
    expect(plainSteps(data, run(step('Searching memory', 'tool'), step('Using a tool', 'tool'), step('Using a tool', 'tool'))))
      .toEqual(['Checked what it remembers.', 'Used one of your tools.'])
  })
  test('finding a tool is kept when it is the only step a person can see', () => {
    expect(plainSteps(data, run(step('claude-sonnet-5-6', 'model'), step('Picking the right tool', 'tool', 'ToolSearch'), step('Answer', 'answer'))))
      .toEqual(['Picked the right tool.'])
  })
  test('a script is said in the past, in one plain line', () => {
    expect(plainSteps(data, run(step('Running a script', 'tool'), step('Saved the closing note', 'model')))).toEqual(['Worked through your data.', 'Saved the closing note.'])
  })
  test('every demo trace gives plain sentences with no mechanics (failure 4)', () => {
    // The recorded file keeps seconds, not the contract's ms: only each step's label and kind matter here.
    for (const [key, t] of Object.entries(traces.traces)) {
      const lines = plainSteps(data, { ...run(), steps: t.steps.map(s => step(s.label, s.kind as TraceStep['kind'])) })
      expect(lines.length, key).toBeGreaterThan(0)
      for (const l of lines) {
        expect(l, key).toMatch(/^[A-Z0-9#].*[.!?]$/)
        expect(l, key).not.toMatch(/\b(Haiku|Sonnet|Opus|tokens?|trace)\b|\d+(\.\d+)?\s?(ms|s)\b| · /)
      }
    }
  })
  test("a step says its work and tool, an old trace's from the call it kept, and finding a tool is left out", () => {
    expect(plainSteps(data, run(
      step('Picking the right tool', 'tool', 'ToolSearch'),
      step('Using one of your tools', 'tool', 'mcp__apps__orders_search'),
      step('Using one of your tools', 'tool', 'mcp__inhouse__routine_list'),
    ))).toEqual(['Read orders in Shopify.', 'Looked at your routines.'])
  })
  test('a sentence gets one full stop and a capital', () => {
    expect([sentence('it ran'), sentence('It ran.'), sentence('Did it?'), sentence('  ')]).toEqual(['It ran.', 'It ran.', 'Did it?', ''])
  })
})
