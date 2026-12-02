// CAP-06 batch tag oracle (via the fake Shopify query parser) and collected-batch checks through `runCapability` (M6-B).
import { describe, expect, it } from 'vitest'
import { FIXTURE_STORE } from '../dataset.ts'
import { createFakeCapTarget } from '../fake.ts'
import { runCapability } from '../runner.ts'
import { CAP_06, CAP_06_ORACLE_ORDER_IDS, CAP_06_SKU, CAP_06_TAG, tagBatchOracle } from './cap-06.ts'

const runCap06 = (script?: typeof CAP_06.fake.pass) =>
  runCapability({
    target: createFakeCapTarget(script ? { scripts: { 'CAP-06': script } } : {}),
    tasks: [CAP_06],
    reps: 1,
    cardPollMs: 1,
    setSize: 1,
  })

describe('CAP-06 tag batch oracle (M6-B)', () => {
  it('pins the expected 40 order IDs from FIXTURE_STORE using the fake query parser', () => {
    const oracle = tagBatchOracle(FIXTURE_STORE)
    expect(oracle).toEqual(CAP_06_ORACLE_ORDER_IDS)
    expect(oracle).toHaveLength(40)
    expect(oracle[0]).toBe('gid://shopify/Order/34')
    expect(oracle.at(-1)).toBe('gid://shopify/Order/73')

    const expectedSet = new Set(oracle)
    for (const o of FIXTURE_STORE.orders) {
      const hasSku = o.lineItems.nodes.some((l) => l.sku === CAP_06_SKU)
      expect(expectedSet.has(o.id), o.id).toBe(hasSku)
    }
  })

  it('approves and passes a collected batch of multi-order items (as code_run produces) and records codeRun', async () => {
    const chunks: { orderIds: string[]; tags: string[] }[] = []
    for (let i = 0; i < CAP_06_ORACLE_ORDER_IDS.length; i += 5) {
      chunks.push({ orderIds: CAP_06_ORACLE_ORDER_IDS.slice(i, i + 5), tags: [CAP_06_TAG] })
    }
    const out = await runCap06({
      chats: [{
        calls: [['code_run', { code: 'tag orders' }, 'queued batch']],
        answer: `Tagged all 40 orders for ${CAP_06_SKU} with ${CAP_06_TAG}.`,
      }],
      cards: [{
        operation: 'shopify.order.tag_add',
        kind: 'batch',
        verdict: 'exact',
        items: chunks,
      }],
    })
    expect(out.rows[0]).toMatchObject({ pass: true, codeRun: true, bypasses: [] })
    expect(out.rows[0]!.cards).toHaveLength(1)
    expect(out.rows[0]!.cards[0]!.decision).toMatchObject({ approve: true, upTo: 8 })
  })
})
