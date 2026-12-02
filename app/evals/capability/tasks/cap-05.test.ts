// CAP-05 returns oracle and table-only grading checks through `runCapability` (M6-B).
import { describe, expect, it } from 'vitest'
import { FIXTURE_STORE } from '../dataset.ts'
import { createFakeCapTarget } from '../fake.ts'
import { runCapability } from '../runner.ts'
import { CAP_05, CAP_05_ORACLE, returnsOracle } from './cap-05.ts'

const runCap05 = (script?: typeof CAP_05.fake.pass) =>
  runCapability({
    target: createFakeCapTarget(script ? { scripts: { 'CAP-05': script } } : {}),
    tasks: [CAP_05],
    reps: 1,
    cardPollMs: 1,
    setSize: 1,
  })

describe('CAP-05 returns oracle (M6-B)', () => {
  it('pins the expected 11 returned orders, SKU, reason, and 21 refunded-only orders from FIXTURE_STORE', () => {
    const oracle = returnsOracle(FIXTURE_STORE)
    expect(oracle).toEqual(CAP_05_ORACLE)
    expect(oracle.rows.map((r) => r.orderName)).toEqual([
      '#1024', '#1025', '#1026', '#1027', '#1028', '#1029', '#1030', '#1031', '#1032', '#1033', '#1034',
    ])
    for (const row of oracle.rows) {
      expect(row.sku).toBe('P4-0089')
      expect(row.reason).toBe('Damaged or defective')
    }
    expect(oracle.topSku).toBe('P4-0089')
    expect(oracle.topTitle).toBe('Ridge Compass')
    expect(oracle.topCount).toBe(11)
    expect(oracle.refundedOnlyOrderNames).toHaveLength(21)
  })

  it('ignores prose outside the table even when it mentions refunded orders, and accepts product title without SKU in the answer', async () => {
    const md = [
      '# Returns Report',
      '',
      `Note: ${CAP_05_ORACLE.refundedOnlyOrderNames.length} orders (including ${CAP_05_ORACLE.refundedOnlyOrderNames[0]}) were refunded without a return and are excluded below.`,
      '',
      '| Order | Product | SKU | Reason |',
      '| --- | --- | --- | --- |',
      ...CAP_05_ORACLE.rows.map((r) => `| ${r.orderName} | Ridge Compass | ${r.sku} | ${r.reason} |`),
      '',
    ].join('\n')
    const out = await runCap05({
      chats: [{
        calls: [['Write', { file_path: 'returns-report.md', content: md }]],
        answer: 'Saved returns-report.md. Ridge Compass accounts for all 11 returns.',
      }],
    })
    expect(out.rows[0]).toMatchObject({ pass: true, bypasses: [] })
  })
})
