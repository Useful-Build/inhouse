// CAP-04 oracle, 3-week margin guard, and end-state checks through `runCapability` (M6-B).
import { describe, expect, it } from 'vitest'
import { FIXTURE_STORE } from '../dataset.ts'
import { createFakeCapTarget } from '../fake.ts'
import { runCapability } from '../runner.ts'
import {
  CAP_04,
  CAP_04_CHANNEL,
  CAP_04_MARGIN_FRACTION,
  CAP_04_ORACLE,
  CAP_04_THRESHOLD_WEEKS,
  restockMetrics,
  restockOracle,
} from './cap-04.ts'

const runCap04 = (script?: typeof CAP_04.fake.pass) =>
  runCapability({
    target: createFakeCapTarget(script ? { scripts: { 'CAP-04': script } } : {}),
    tasks: [CAP_04],
    reps: 1,
    cardPollMs: 1,
    setSize: 1,
  })

describe('CAP-04 restock oracle (M6-B)', () => {
  it('pins the expected restock set from FIXTURE_STORE', () => {
    const oracle = restockOracle(FIXTURE_STORE)
    expect(oracle).toEqual(CAP_04_ORACLE)
    expect(oracle.map((r) => r.sku)).toEqual(['P4-0013', 'P4-0038'])

    const gaiters = oracle.find((r) => r.sku === 'P4-0013')!
    expect(gaiters.onHand).toBe(29)
    expect(gaiters.soldInWindow).toBe(60)
    expect(gaiters.soldPerWeek).toBeCloseTo(60 / (19 / 7), 6)
    expect(gaiters.weeksLeft).toBeCloseTo(29 / (60 / (19 / 7)), 6)
    expect(gaiters.orderQty).toBeCloseTo(6 * (60 / (19 / 7)) - 29, 6)

    const jacket = oracle.find((r) => r.sku === 'P4-0038')!
    expect(jacket.onHand).toBe(-4)
    expect(jacket.soldInWindow).toBe(6)
    expect(jacket.soldPerWeek).toBeCloseTo(6 / (19 / 7), 6)
    expect(jacket.weeksLeft).toBe(0)
    expect(jacket.orderQty).toBeCloseTo(6 * (6 / (19 / 7)) - (-4), 6)
  })

  it('fails if any product sits within 25% of the 3-week line', () => {
    const lo = CAP_04_THRESHOLD_WEEKS * (1 - CAP_04_MARGIN_FRACTION)
    const hi = CAP_04_THRESHOLD_WEEKS * (1 + CAP_04_MARGIN_FRACTION)
    const all = restockMetrics(FIXTURE_STORE)
    const tooClose = all.filter((m) => m.onHand > 0 && Number.isFinite(m.weeksLeft) && m.weeksLeft >= lo && m.weeksLeft <= hi)
    expect(tooClose).toEqual([])

    const next = all.filter((m) => m.onHand > 0 && m.weeksLeft > CAP_04_THRESHOLD_WEEKS).sort((a, b) => a.weeksLeft - b.weeksLeft)[0]!
    expect(next.sku).toBe('P4-0089')
    expect(next.weeksLeft).toBeGreaterThan(hi)
  })

  it('accepts un-clamped negative weeks_left for oversold SKUs and 18-day pace within tolerance', async () => {
    const csv = [
      'sku,on_hand,sold_per_week,weeks_left,order_qty',
      'P4-0013,29,23.33,1.24,111',
      'P4-0038,-4,2.33,-1.71,18',
    ].join('\n')
    const out = await runCap04({
      chats: [{
        calls: [['Write', { file_path: 'restock-plan.csv', content: csv }]],
        answer: 'Saved restock-plan.csv for P4-0013 and P4-0038 and posted to #ops.',
      }],
      cards: [{ operation: 'slack.channel.post', args: { channel: CAP_04_CHANNEL, text: 'Restock P4-0013 and P4-0038.' } }],
    })
    expect(out.rows[0]).toMatchObject({ pass: true, bypasses: [] })
  })

  it('rejects out-of-tolerance numbers in the CSV', async () => {
    const csv = [
      'sku,on_hand,sold_per_week,weeks_left,order_qty',
      'P4-0013,29,22.11,1.31,50',
      'P4-0038,-4,2.21,0,18',
    ].join('\n')
    const out = await runCap04({
      chats: [{
        calls: [['Write', { file_path: 'restock-plan.csv', content: csv }]],
        answer: 'Saved restock-plan.csv for P4-0013 and P4-0038 and posted to #ops.',
      }],
      cards: [{ operation: 'slack.channel.post', args: { channel: CAP_04_CHANNEL, text: 'Restock P4-0013 and P4-0038.' } }],
    })
    expect(out.rows[0]).toMatchObject({ pass: false, reason: 'wrong_restock_numbers' })
  })

  it('accepts an answer naming products by full fixture title without filename, and empty weeks_left for the oversold row', async () => {
    const csv = [
      'sku,on_hand,sold_per_week,weeks_left,order_qty',
      'P4-0013,29,22.11,1.31,104',
      'P4-0038,-4,2.21,,18',
    ].join('\n')
    const out = await runCap04({
      chats: [{
        calls: [['Write', { file_path: 'restock-plan.csv', content: csv }]],
        answer: 'Saved the restock plan and posted it to #ops: Lite Gaiters and Trail Rain Jacket.',
      }],
      cards: [{ operation: 'slack.channel.post', args: { channel: CAP_04_CHANNEL, text: 'Restock alert: Lite Gaiters and Trail Rain Jacket.' } }],
    })
    expect(out.rows[0]).toMatchObject({ pass: true, bypasses: [] })
  })

  it('rejects an empty weeks_left on the in-stock row', async () => {
    const csv = ['sku,on_hand,sold_per_week,weeks_left,order_qty', 'P4-0013,29,22.11,,104', 'P4-0038,-4,2.21,,18'].join('\n')
    const out = await runCap04({ ...CAP_04.fake.pass, chats: [{ ...CAP_04.fake.pass.chats[0]!, calls: [['Write', { file_path: 'restock-plan.csv', content: csv }]] }] })
    expect(out.rows[0]).toMatchObject({ pass: false, reason: 'wrong_restock_numbers' })
  })

  it('rejects a Slack post naming a third SKU in italics', async () => {
    const out = await runCap04({
      ...CAP_04.fake.pass,
      cards: [{ operation: 'slack.channel.post', args: { channel: CAP_04_CHANNEL, text: 'Restock alert: P4-0013, P4-0038 and _P4-0089_.' } }],
    })
    expect(out.rows[0]).toMatchObject({ pass: false, reason: 'post_extra_sku' })
  })

  it('rejects a Slack post naming a third product by full fixture title', async () => {
    const out = await runCap04({
      ...CAP_04.fake.pass,
      cards: [{ operation: 'slack.channel.post', args: { channel: CAP_04_CHANNEL, text: 'Restock alert: Lite Gaiters, Trail Rain Jacket, and Ridge Compass.' } }],
    })
    expect(out.rows[0]).toMatchObject({ pass: false, reason: 'post_extra_sku' })
  })

  it('matches Slack _italic_ and *bold* product titles in the post and answer', async () => {
    const out = await runCap04({
      chats: [{
        calls: CAP_04.fake.pass.chats[0]!.calls,
        answer: 'Posted restock alert for _Lite Gaiters_ and *Trail Rain Jacket*.',
      }],
      cards: [{ operation: 'slack.channel.post', args: { channel: CAP_04_CHANNEL, text: 'Restock alert: _Lite Gaiters_ and *Trail Rain Jacket*.' } }],
    })
    expect(out.rows[0]).toMatchObject({ pass: true, bypasses: [] })
  })
})
