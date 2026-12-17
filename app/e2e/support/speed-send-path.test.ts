// The speed bench's send path (speed-send-path.ts). Ways it could fail, written first:
// - a fresh or spare turn's `spawn` mark counts as a kept re-check, or a kept turn's doesn't; a spare turn's isn't its own;
// - `ready_after_restore_ms` is read from one mark alone, or is made up when either is missing;
// - a median or a worst run over its budget passes, or one at it fails;
// - a budgeted number no run had passes its budget (a build that stopped recording it would never fail again).
import { describe, expect, it } from 'vitest'
import { SEND_BUDGETS, SEND_PATH, sendPathLine, sendPathOf } from './speed-send-path.ts'

const marks = (m: Record<string, number>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [`record.container.marks.${k}`, v]))

describe("the speed bench's send path", () => {
  it('reads each number from its own place in the record, the re-check from kept turns only', () => {
    const kept = { kept_turn: 1, 'record.start.prompt_ms': 1600, 'record.start_ms': 1900, first_words_ms: 4300, ...marks({ spawn: 890, restore: 1000, mcp_ready: 1200 }) }
    expect(sendPathOf(kept)).toEqual({ prompt_ms: 1600, kept_recheck_ms: 890, ready_after_restore_ms: 200, start_ms: 1900, first_words_ms: 4300 })
    expect(sendPathOf({ ...kept, kept_turn: 0 })).not.toHaveProperty('kept_recheck_ms')
    expect(sendPathOf({ ...kept, kept_turn: undefined })).not.toHaveProperty('kept_recheck_ms')
    expect(sendPathOf({ kept_turn: 1, ...marks({ restore: 1000 }) })).toEqual({})
    expect(sendPathOf({ kept_turn: 0, ...marks({ mcp_ready: 1200 }) })).toEqual({})
    // A turn on a session started ahead: the same mark is its own number, never the kept one.
    expect(sendPathOf({ kept_turn: 0, spare_taken: 1, ...marks({ spawn: 650 }) })).toEqual({ spare_recheck_ms: 650 })
    expect(sendPathOf({ kept_turn: 0, spare_taken: 0, ...marks({ spawn: 650 }) })).toEqual({})
  })

  it('prints every number with its count, median and worst run, a missing one as a count of 0', () => {
    const runs = [300, 100, 200].map(ms => ({ 'record.start.prompt_ms': ms }))
    const line = sendPathLine('S9', runs, {})
    expect(line).toMatchObject({ speedBench: 1, sendPath: 'S9', runs: 3, over: [] })
    expect(Object.keys(line.metrics)).toEqual([...SEND_PATH])
    expect(line.metrics.prompt_ms).toEqual({ n: 3, p50: 200, worst: 300 })
    expect(line.metrics.kept_recheck_ms).toEqual({ n: 0 })
  })

  it('breaks a budget only past it: the median and the worst run each', () => {
    const runs = [100, 200, 300].map(ms => ({ 'record.start_ms': ms }))
    expect(sendPathLine('S9', runs, { start_ms: { p50: 200, worst: 300 } }).over).toEqual([])
    expect(sendPathLine('S9', runs, { start_ms: { p50: 199, worst: 300 } }).over).toEqual(['start_ms median 200 over 199'])
    expect(sendPathLine('S9', runs, { start_ms: { p50: 200, worst: 299 } }).over).toEqual(['start_ms worst 300 over 299'])
  })

  it('a budgeted number no run had breaks its budget', () => {
    expect(sendPathLine('S9', [{ 'record.start_ms': 100 }], { kept_recheck_ms: { p50: 900, worst: 1200 } }).over).toEqual(['kept_recheck_ms: no run had it'])
  })

  it('every budget names a send scenario and allows its worst run at least its median', () => {
    for (const [scenario, budgets] of Object.entries(SEND_BUDGETS)) {
      expect(['S1', 'S2-spare', 'S2-fresh', 'S3', 'S4'], scenario).toContain(scenario)
      for (const [name, b] of Object.entries(budgets)) expect(b.worst, `${scenario} ${name}`).toBeGreaterThanOrEqual(b.p50)
    }
  })
})
