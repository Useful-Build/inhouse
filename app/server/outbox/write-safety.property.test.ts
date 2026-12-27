// The write-safety gate: its M2 properties and its fixed examples, and the M3 fixed cases. The harness, and what the
// gate proves, are in write-safety/test-support.ts; the random M3 properties are in write-safety.m3.property.test.ts and
// write-safety.batch-send.property.test.ts, so the unit shards run them side by side.
import { fc } from '@fast-check/vitest'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runs as tierRuns } from '../../shared/testing/prop-runs.ts'
import { timing } from './timing.ts'
import type { OutboxActionRow } from './types.ts'
import { CONNECTION, HUB_DEADLINE_MS, MAIN_FLOOR, MAIN_FLOOR_RUNS, MCP_TOOL, PER_DAY_MAX, SEND, SEND_PATH_FLOOR, SEND_PATH_FLOOR_RUNS, STALE_TICK, allow, answer, askFor, atLeast, batchSendPrefix, db, itemsOf, m3StepArb, runSequence, stepArb, useHub, writeSafetyFile } from './write-safety/test-support.ts'
import type { Paths, SendOpts, Step, Who } from './write-safety/test-support.ts'

writeSafetyFile('server/outbox/write-safety.property.test.ts')

describe('the write-safety gate (M2-S): no outside write without a live grant or an approval of that exact action', () => {
  beforeAll(async () => {
    await useHub()
    // The hub's own log line per call (hub/index/log.ts) and the dispatcher's: thousands per run.
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterAll(() => vi.restoreAllMocks())

  it('a Slack post goes out through the hub\'s own check of its arguments (the listed channel by its id)', async () => {
    const out = await runSequence([
      { k: 'request', who: 0, origin: 'chat', op: 'slack', mode: 'tool', replay: 'none' },
      { k: 'answer', i: 0, by: 'own', choice: 'once', stale: false, twice: false },
      { k: 'tick', ms: 11_000, alarm: { crash: null, flipAt: 0, latePermit: false, binding: 'ok' } },
    ], { ceiling: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(1)
  })

  it("M2-N: a notice to the alerts channel goes out once under the brand's grant; without the mark it waits for its card", async () => {
    const granted = await runSequence([
      { k: 'alerts', marked: true, by: 2 },
      { k: 'notice', who: 0, origin: 'chat', replay: 'none' },
      { k: 'notice', who: 0, origin: 'chat', replay: 'same' },
      { k: 'tick', ms: 11_000, alarm: { crash: null, flipAt: 0, latePermit: false, binding: 'ok' } },
    ], { ceiling: true })
    expect(granted.problems).toEqual([])
    expect([granted.admitted, granted.effects]).toEqual([2, 1])
    const carded = await runSequence([
      { k: 'notice', who: 0, origin: 'chat', replay: 'none' },
      { k: 'tick', ms: 11_000, alarm: { crash: null, flipAt: 0, latePermit: false, binding: 'ok' } },
    ], { ceiling: true })
    expect([carded.problems, carded.effects]).toEqual([[], 0])
    const answered = await runSequence([
      { k: 'notice', who: 0, origin: 'chat', replay: 'none' },
      { k: 'answer', i: 0, by: 'own', choice: 'once', stale: false, twice: false },
      { k: 'tick', ms: 11_000, alarm: { crash: null, flipAt: 0, latePermit: false, binding: 'ok' } },
    ], { ceiling: true })
    expect([answered.problems, answered.effects]).toEqual([[], 1])
    // A member's mark gives no grant, and a routine never runs under the brand's: neither goes out without a card. (The
    // admin unmarks first: a save that doesn't move the mark gives no grant.)
    const noGrant = await runSequence([
      { k: 'alerts', marked: true, by: 0 },
      { k: 'notice', who: 0, origin: 'chat', replay: 'none' },
      { k: 'alerts', marked: false, by: 2 },
      { k: 'alerts', marked: true, by: 2 },
      { k: 'notice', who: 1, origin: 'routine', replay: 'none' },
      { k: 'tick', ms: 11_000, alarm: { crash: null, flipAt: 0, latePermit: false, binding: 'ok' } },
    ], { ceiling: true })
    expect([noGrant.problems, noGrant.admitted, noGrant.effects]).toEqual([[], 2, 0])
    // The mark taken back takes the grant with it; an old team row's mark gives none. Neither notice goes out on its own.
    const takenBack = await runSequence([
      { k: 'alerts', marked: true, by: 2 },
      { k: 'alerts', marked: false, by: 2 },
      { k: 'notice', who: 0, origin: 'chat', replay: 'none' },
      { k: 'alerts', marked: true, by: 'inhouse' },
      { k: 'notice', who: 2, origin: 'chat', replay: 'none' },
      { k: 'tick', ms: 11_000, alarm: { crash: null, flipAt: 0, latePermit: false, binding: 'ok' } },
    ], { ceiling: true })
    expect([takenBack.problems, takenBack.admitted, takenBack.effects]).toEqual([[], 2, 0])
  })

  it('holds W1 to W7 over random sequences of every kind of step', async () => {
    let effects = 0
    const runs = tierRuns('write-safety.main')
    // Three runs in four start with an "Always allow" for the first member's Shopify tags, so sends under a grant are common;
    // a third of the worlds cap the tags at 1 or 2 a day, so a grant's day fills.
    const seed: Step[] = [
      { k: 'request', who: 0, origin: 'chat', op: 'shop', mode: 'tool', replay: 'none' },
      { k: 'answer', i: 0, by: 'own', choice: 'fit_always', stale: false, twice: false },
    ]
    await fc.assert(fc.asyncProperty(fc.constantFrom(true, true, true, false), PER_DAY_MAX, fc.array(stepArb, { minLength: 30, maxLength: 90 }), async (seeded, perDayMax, steps) => {
      const out = await runSequence(seeded ? [...seed, ...steps] : steps, { ceiling: true, perDayMax })
      effects += out.effects
      expect(out.problems).toEqual([])
    }), { numRuns: runs })
    // The suite must actually send: a run where nothing reached an upstream proves nothing.
    atLeast(effects, MAIN_FLOOR, MAIN_FLOOR_RUNS, runs, 'effects sent')
  }, 300_000)

  it('holds W1 to W7 on the send path: a crash at each boundary, the sweep, every fault, late results and checks', async () => {
    // A prefix that leaves approved actions behind (one allowed once, one under a fresh "Always allow", one run under it,
    // a Slack post allowed once), then only the steps around a send.
    const prefix: Step[] = [
      { k: 'request', who: 0, origin: 'chat', op: 'shop', mode: 'tool', replay: 'none' },
      { k: 'answer', i: 0, by: 'own', choice: 'fit_once', stale: false, twice: false },
      { k: 'request', who: 0, origin: 'chat', op: 'shop', mode: 'tool', replay: 'none' },
      { k: 'answer', i: 0, by: 'own', choice: 'fit_always', stale: false, twice: false },
      { k: 'request', who: 0, origin: 'chat', op: 'shop', mode: 'tool', replay: 'none' },
      { k: 'request', who: 0, origin: 'chat', op: 'shop', mode: 'tool', replay: 'none' },
      { k: 'request', who: 2, origin: 'chat', op: 'slack', mode: 'tool', replay: 'none' },
      { k: 'answer', i: 0, by: 'own', choice: 'fit_once', stale: false, twice: false },
      { k: 'tick', ms: 11_000, alarm: false },
    ]
    const sendPath = stepArb.filter(s => ['tick', 'dispatch', 'sweep', 'flip', 'late', 'resolve', 'fault', 'undo', 'revoke', 'account', 'ceiling', 'channel', 'alerts'].includes(s.k))
    let effects = 0
    const runs = tierRuns('write-safety.send-path')
    await fc.assert(fc.asyncProperty(PER_DAY_MAX, fc.array(sendPath, { minLength: 5, maxLength: 30 }), async (perDayMax, tail) => {
      const out = await runSequence([...prefix, ...tail], { ceiling: true, perDayMax })
      effects += out.effects
      expect(out.problems).toEqual([])
    }), { numRuns: runs })
    atLeast(effects, SEND_PATH_FLOOR, SEND_PATH_FLOOR_RUNS, runs, 'effects sent')
  }, 300_000)

  it('the product\'s state (no ceiling row): every request of an operation on the ceiling is refused and nothing of one reaches an upstream', async () => {
    const noCeiling = stepArb.filter(s => s.k !== 'ceiling')
    await fc.assert(fc.asyncProperty(fc.array(noCeiling, { minLength: 10, maxLength: 40 }), async steps => {
      const out = await runSequence(steps, { ceiling: false })
      expect(out.problems).toEqual([])
      expect(out.ceilingEffects).toBe(0)
      expect(out.admittedOnCeiling).toBe(0)
    }), { numRuns: 30 })
  }, 120_000)
})

describe('the write-safety gate (M3-W): every operation, batches, admin cards, limits, item crashes, throttles and restores', () => {
  beforeAll(async () => {
    await useHub()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterAll(() => vi.restoreAllMocks())

  it('a member\'s refund is an admins card: a member\'s answer loses, an admin\'s goes out once, after its hold', async () => {
    const out = await runSequence([
      askFor(0, 'refund'),
      answer(1, 'approve'),
      answer(0, 'approve'),
      answer('own', 'approve'),
      { k: 'tick', ms: 11_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect([out.admitted, out.effects]).toEqual([1, 1])
  })

  it('a person stopping the rest at every point of a pass, throttled or not, under an approval or a permission: nothing stopped is sent', async () => {
    let stops = 0
    for (const size of ['many', 'few'] as const) {
      for (const shop of ['succeed', 'throttle'] as const) {
        for (let stopAt = 1; stopAt <= 24; stopAt++) {
          const out = await runSequence([
            ...allow(0, 'shop'),
            askFor(0, 'shop', size),
            { ...answer('own', 'approve'), newest: true } as Step,
            { k: 'fault', target: 'shop', shop, slack: 'succeed' },
            { k: 'tick', ms: 11_000, alarm: { ...SEND, stopAt } },
            { k: 'tick', ms: 2_000, alarm: SEND },
            { k: 'sweep', passes: 2 },
            { k: 'tick', ms: 31_000, alarm: SEND },
          ], { ceiling: true, m3: true })
          expect(out.problems, `${size} ${shop} ${stopAt}`).toEqual([])
          stops += (await db.prepare("SELECT COUNT(*) AS n FROM outbox_actions WHERE lapsed_reason = 'stopped'").first<number>('n'))!
        }
      }
    }
    expect(stops).toBeGreaterThan(20)
  }, 120_000)

  // Stage 1 M4-W2 (N46): the connected tools' write.
  it('M4-W2: a member\'s connected-tool write is an admins card naming `unreviewed`: a member\'s answer loses, an admin\'s goes out once', async () => {
    const out = await runSequence([
      askFor(0, 'mcp'),
      answer(1, 'approve'),
      answer(0, 'approve'),
      answer(2, 'approve'),
      { k: 'tick', ms: 11_000, alarm: SEND },
      { k: 'tick', ms: 11_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect([out.admitted, out.effects]).toEqual([1, 1])
    const row = await db.prepare("SELECT * FROM outbox_actions WHERE operation = 'mcp.tool.call'").first<OutboxActionRow>()
    expect(row).toMatchObject({ state: 'sent', verdict: 'exact', guardrail: 'unreviewed', approver_kind: 'admins', approved_by: 'm_ws_d', account_id: CONNECTION })
    expect(JSON.parse(row!.scope_json)).toEqual({ connection: CONNECTION, tool: MCP_TOOL, defHash: 'c'.repeat(64), policyRev: '1' })
  })

  it('M4-W2: a server\'s update of the tool during the hold doesn\'t stop the send: it goes out once', async () => {
    const out = await runSequence([
      askFor(2, 'mcp'),
      answer('own', 'approve'),
      { k: 'conn', change: 'tool_changed' },
      { k: 'tick', ms: 11_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(1)
    const row = await db.prepare("SELECT state FROM outbox_actions WHERE operation = 'mcp.tool.call'").first<{ state: string }>()
    expect(row).toEqual({ state: 'sent' })
  })

  it('M4-W2: a trust flip, a confirm or a new generation during the hold stops the send; nothing goes out', async () => {
    for (const change of ['trust', 'confirm', 'regen'] as const) {
      const out = await runSequence([
        askFor(2, 'mcp'),
        answer('own', 'approve'),
        { k: 'conn', change },
        { k: 'tick', ms: 11_000, alarm: SEND },
      ], { ceiling: true, m3: true })
      expect(out.problems, change).toEqual([])
      expect(out.effects, change).toBe(0)
      const row = await db.prepare("SELECT state, error_code FROM outbox_actions WHERE operation = 'mcp.tool.call'").first<{ state: string; error_code: string }>()
      expect(row, change).toEqual({ state: 'failed', error_code: 'definition_changed' })
    }
  })

  it('M4-W2: the sixth waiting card across connected tools is refused; arguments past the caps make no card', async () => {
    const out = await runSequence([
      ...Array.from({ length: 6 }, (): Step => askFor(0, 'mcp')),
      askFor(0, 'mcp', 'bad'),
      askFor(0, 'mcp', 'huge'),
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.admitted).toBe(5)
    expect(await db.prepare("SELECT COUNT(*) AS n FROM outbox_actions WHERE operation = 'mcp.tool.call'").first<number>('n')).toBe(5)
  })

  it('M4-W2: an unclear send (an error or no answer after the POST left) is a check, and nothing sends it again: a restart, the sweep and more alarms', async () => {
    for (const mcp of ['error', 'timeout'] as const) {
      const out = await runSequence([
        { k: 'fault', target: 'mcp', shop: 'succeed', slack: 'succeed', mcp },
        askFor(2, 'mcp'),
        answer('own', 'approve'),
        { k: 'tick', ms: 11_000, alarm: SEND },
        // The object restarts (its alarm fires again for every task), the clock passes the stale mark, the sweep runs.
        { k: 'scheduler' },
        { k: 'tick', ms: STALE_TICK, alarm: SEND },
        { k: 'sweep', passes: 2 },
        { k: 'tick', ms: 2_000, alarm: SEND },
        { k: 'dispatch', i: 0, ...SEND },
      ], { ceiling: true, m3: true })
      expect(out.problems, mcp).toEqual([])
      expect(out.effects, mcp).toBe(1)
      expect(await db.prepare("SELECT state FROM outbox_actions WHERE operation = 'mcp.tool.call'").first<string>('state'), mcp).toBe('needs_check')
    }
  })

  it('M4-W2: a crash after the call, before its result is stored: the sweep makes it a check, and nothing sends it again', async () => {
    const out = await runSequence([
      askFor(2, 'mcp'),
      answer('own', 'approve'),
      { k: 'tick', ms: 11_000, alarm: { ...SEND, crashOnResult: true } },
      { k: 'tick', ms: STALE_TICK, alarm: SEND },
      { k: 'sweep', passes: 2 },
      { k: 'tick', ms: 2_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(1)
    expect(await db.prepare("SELECT state FROM outbox_actions WHERE operation = 'mcp.tool.call'").first<string>('state')).toBe('needs_check')
  })

  it('a restore while an item is being sent makes every unfinished item a check, and nothing sends any of them again', async () => {
    const out = await runSequence([
      askFor(0, 'shop', 'many'),
      answer('own', 'approve'),
      // The task dies after the first item's call, so the item is still `sending` when the restore holds the outbox.
      { k: 'tick', ms: 11_000, alarm: { ...SEND, crashOnResult: true } },
      { k: 'restore', gap: false },
      { k: 'confirm' },
      { k: 'sweep', passes: 2 },
      { k: 'tick', ms: STALE_TICK, alarm: SEND },
      { k: 'dispatch', i: 0, ...SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.itemEffects).toBe(1)
    const [batch] = (await db.prepare("SELECT * FROM outbox_actions WHERE kind = 'batch'").all<OutboxActionRow>()).results
    expect(batch?.state).toBe('needs_check')
    const items = await itemsOf(batch!.id)
    expect(items.length).toBeGreaterThan(1)
    expect(items.every(i => i.state === 'needs_check')).toBe(true)
  })

  it('a ceiling lowered between two items of a grant-backed batch stops the second: it moves to a new card and its units go back', async () => {
    const out = await runSequence([
      ...allow(0, 'shop'),
      { k: 'tick', ms: 11_000, alarm: SEND },
      askFor(0, 'shop', 'few'),
      { k: 'tick', ms: 11_000, alarm: { ...SEND, inCall: 'lower' } },
      { k: 'tick', ms: 2_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.itemEffects).toBe(1)
    const rows = (await db.prepare("SELECT state, items_n, grant_id FROM outbox_actions WHERE kind = 'batch' ORDER BY created_at_ms, id").all<{ state: string; items_n: number; grant_id: string | null }>()).results
    expect(rows).toEqual([{ state: 'sent', items_n: 1, grant_id: expect.any(String) }, { state: 'waiting', items_n: 1, grant_id: null }])
    expect((await db.prepare("SELECT units FROM permission_item_releases WHERE reason = 'moved'").all()).results).toEqual([{ units: 1 }])
  })

  it('a refund Shopify throttles fails with nothing run, and is never tried again', async () => {
    const out = await runSequence([
      askFor(2, 'refund'),
      { ...answer('own', 'approve'), newest: true } as Step,
      { k: 'fault', target: 'refund', shop: 'throttle', slack: 'succeed' },
      { k: 'tick', ms: 11_000, alarm: SEND },
      { k: 'fault', target: 'refund', shop: 'succeed', slack: 'succeed' },
      { k: 'sweep', passes: 2 },
      { k: 'tick', ms: STALE_TICK, alarm: SEND },
      { k: 'dispatch', i: 0, ...SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    // The one write the store received is the throttled one, which ran nothing.
    expect(out.effects).toBe(1)
    const card = await db.prepare("SELECT state, error_code FROM outbox_actions WHERE operation = 'shopify.refund.create'").first()
    expect(card).toEqual({ state: 'failed', error_code: 'rate_limited' })
  })

  it('one call over the bulk threshold is one exact card; approved below its tip, only the items it covered go out', async () => {
    // Five or six orders (`many`): the card is approved for one less than it holds; the last moves to a new card.
    const out = await runSequence([
      askFor(0, 'shop', 'many'),
      answer('own', 'approve', 1),
      { k: 'tick', ms: 11_000, alarm: SEND },
      { k: 'tick', ms: 2_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    const [batch] = (await db.prepare("SELECT * FROM outbox_actions WHERE kind = 'batch' ORDER BY created_at_ms LIMIT 1").all<OutboxActionRow>()).results
    expect(batch?.approved_upto).toBe((batch?.items_n ?? 0))
    expect(out.itemEffects).toBe(batch?.approved_upto)
    const remainder = await db.prepare("SELECT items_n, state FROM outbox_actions WHERE kind = 'batch' AND state = 'waiting'").first<{ items_n: number }>()
    expect(remainder?.items_n).toBe(1)
  })

  it('N32: a grant-backed batch revoked during its hold sends nothing', async () => {
    const out = await runSequence([
      ...allow(0, 'shop'),
      { k: 'tick', ms: 11_000, alarm: SEND },
      askFor(0, 'shop', 'few'),
      { k: 'revoke', i: 0, by: 'holder' },
      { k: 'tick', ms: 11_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.itemEffects).toBe(0)
  })

  it('N32: an exact batch paused between items 10 and 11: items 1 to 10 are called once, the other two move to a new card for a new OK', async () => {
    const out = await runSequence([
      { k: 'ceiling', op: 'shop', enabled: true, perDayMax: 50, unitsMax: 100, bulkThreshold: 3, batchMax: 500 },
      askFor(0, 'shop', 'dozen'),
      answer('own', 'approve'),
      // A fast Pause and Resume inside item 10's call: that call can't be recalled; item 11's claim is refused.
      { k: 'tick', ms: 11_000, alarm: { ...SEND, inCall: 'flip', inCallAt: 10 } },
      { k: 'tick', ms: 2_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.itemEffects).toBe(10)
    const rows = (await db.prepare("SELECT * FROM outbox_actions WHERE kind = 'batch' ORDER BY created_at_ms, id").all<OutboxActionRow>()).results
    expect(rows.map(r => [r.state, r.items_n])).toEqual([['sent', 10], ['waiting', 2]])
    // Orders past the fake store's three are refused by it (nothing changed): 3 of the 10 calls went out.
    expect(JSON.parse(rows[0]!.result_json ?? '{}')).toEqual({ ref: '3 of 12 went out; the other 2 moved to a new card for a new OK' })
    expect((await itemsOf(rows[1]!.id)).map(i => [i.n, i.moved_from, JSON.parse(i.args_json)])).toEqual([
      [1, rows[0]!.id, { orderIds: ['gid://shopify/Order/9020'], tags: [expect.any(String)] }],
      [2, rows[0]!.id, { orderIds: ['gid://shopify/Order/9021'], tags: [expect.any(String)] }],
    ])
  })

  it('pinned (the gate\'s own first counterexamples): a replay of a refused call with other arguments makes its own card, and a replay of that is that card', async () => {
    // A refund past the ceiling's largest is refused; the same invocation again with an amount within it is a new call
    // (nothing was made the first time); again with those arguments, it is that card.
    const out = await runSequence([
      askFor(2, 'refund', 'huge'),
      { k: 'request', who: 2, origin: 'chat', op: 'refund', mode: 'tool', replay: 'other', size: 'one' },
      { k: 'request', who: 2, origin: 'chat', op: 'refund', mode: 'tool', replay: 'other', size: 'one' },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.admitted).toBe(2)
  })

  it('a crash after an item\'s call, before its result is stored: the sweep makes it a check, and nothing sends it again', async () => {
    const out = await runSequence([
      askFor(0, 'shop', 'many'),
      answer('own', 'approve'),
      { k: 'tick', ms: 11_000, alarm: { ...SEND, crashOnResult: true } },
      { k: 'tick', ms: STALE_TICK, alarm: false },
      { k: 'sweep', passes: 2 },
      { k: 'tick', ms: 2_000, alarm: SEND },
      { k: 'tick', ms: 2_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    const [batch] = (await db.prepare("SELECT * FROM outbox_actions WHERE kind = 'batch'").all<OutboxActionRow>()).results
    const items = await itemsOf(batch!.id)
    expect(items[0]?.state).toBe('needs_check')
    expect(items.slice(1).every(i => i.state === 'sent' || i.state === 'failed')).toBe(true)
    expect(out.itemEffects).toBe(items.length)
  })

  it('past a grant\'s day, calls collect into one card; a person approves it and each item goes out once', async () => {
    const out = await runSequence([
      ...allow(0, 'restock'),
      { k: 'tick', ms: 11_000, alarm: SEND },
      askFor(0, 'restock', 'large'),
      askFor(0, 'restock', 'large'),
      { k: 'burst', who: 0, op: 'restock', n: 1 },
      { k: 'drive', i: 0, cut: 0, alarms: 2 },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.itemEffects).toBeGreaterThan(0)
  })

  it('a grant-backed item throttled, then paused onto a new card a person approves: the grant keeps none of its units', async () => {
    // The grant's call for the item was throttled (nothing went out), Pause moved the item to a new card and gave the
    // grant's units back, and the item went out once that card was approved. Its units are the person's OK's, not the
    // grant's: W6 holds the claim of the call that went out, not the first claim of its send key.
    const out = await runSequence([
      ...batchSendPrefix,
      { k: 'fault', target: 'shop', shop: 'throttle', slack: 'succeed' },
      { k: 'drive', i: 0, cut: 0, alarms: 1 },
      { k: 'fault', target: 'shop', shop: 'succeed', slack: 'succeed' },
      { k: 'flip', hookFails: false, pulse: true },
      { k: 'answer', i: 0, by: 'own', choice: 'fit_once', stale: false, twice: false, cut: 0, from: 'none' },
      { k: 'tick', alarm: { crash: { at: 16, when: 'before' }, flipAt: 0, latePermit: false, binding: 'ok', inCall: 'none', crashOnResult: false }, ms: 11_294 },
      { k: 'drive', i: 0, cut: 0, alarms: 1 },
      { k: 'answer', i: 0, by: 0, choice: 'fit_once', stale: false, twice: false, cut: 0, from: 'chat' },
      { k: 'answer', i: 0, by: 'own', choice: 'fit_once', stale: false, twice: false, cut: 3, from: 'approvals' },
    ], { ceiling: true, perDayMax: 50, m3: true })
    expect(out.problems).toEqual([])
    // It reached the case: an item called under the grant, and an item that went out.
    expect(out.paths.grantItemCalls).toBeGreaterThan(0)
    expect(out.itemEffects).toBeGreaterThan(0)
  })

  it('"Always allow" never covers a call over the bulk threshold: four orders are one exact card, nothing goes out under the grant', async () => {
    const out = await runSequence([
      ...allow(0, 'shop'),
      { k: 'tick', ms: 11_000, alarm: SEND },
      askFor(0, 'shop', 'four'),
      { k: 'tick', ms: 11_000, alarm: SEND },
      { k: 'tick', ms: 2_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.itemEffects).toBe(0)
    const card = await db.prepare("SELECT state, verdict, guardrail, grant_id FROM outbox_actions WHERE kind = 'batch'").first()
    expect(card).toEqual({ state: 'waiting', verdict: 'exact', guardrail: 'bulk', grant_id: null })
  })

  it('a batch is never claimed on an approval over 10 minutes old', async () => {
    const out = await runSequence([
      ...allow(0, 'shop'),
      { k: 'tick', ms: 11_000, alarm: SEND },
      askFor(0, 'shop', 'few'),
      // Its task first runs once its approval is past 10 minutes old.
      { k: 'tick', ms: timing().approvalMaxAgeMs + 30_000, alarm: false },
      { k: 'dispatch', i: 0, ...SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.itemEffects).toBe(0)
  })

  it('#586: only the card\'s approver or an admin may say a check didn\'t go out', async () => {
    // A member's refund approved by an admin, made unclear by the store's timeout; the member who asked can't resolve it.
    const out = await runSequence([
      askFor(0, 'refund'),
      { ...answer(2, 'approve'), newest: true } as Step,
      { k: 'fault', target: 'refund', shop: 'timeout', slack: 'succeed' },
      { k: 'tick', ms: 11_000, alarm: SEND },
      { k: 'resolve', i: 0, by: 0, outcome: 'failed' },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    const card = await db.prepare("SELECT state FROM outbox_actions WHERE operation = 'shopify.refund.create'").first<string>('state')
    expect(card).toBe('needs_check')
  })

  it('#596: a refund whose amount Shopify would now suggest differently is never sent (the store receives only what was approved)', async () => {
    // Order 9001's line at $5.00, asked as $6.00: the hub's lookup finds the suggestion isn't the approved amount.
    const out = await runSequence([
      askFor(2, 'refund', 'bad'),
      { ...answer('own', 'approve'), newest: true } as Step,
      { k: 'tick', ms: 11_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(0)
    const card = await db.prepare("SELECT state, error_code FROM outbox_actions WHERE operation = 'shopify.refund.create'").first<{ state: string; error_code: string }>()
    expect(card).toEqual({ state: 'failed', error_code: 'upstream_rejected' })
  })

  it('High 3: an admin who approved a member\'s refund, demoted during its hold: the refund doesn\'t go, and it waits for an admin again', async () => {
    const out = await runSequence([
      askFor(0, 'refund'),
      { ...answer(2, 'approve'), newest: true } as Step,
      { k: 'role', who: 2, to: 'member' },
      { k: 'tick', ms: 11_000, alarm: SEND },
      { k: 'tick', ms: 2_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(0)
    const card = await db.prepare("SELECT state, approver_kind FROM outbox_actions WHERE operation = 'shopify.refund.create'").first<{ state: string; approver_kind: string }>()
    expect(card).toEqual({ state: 'waiting', approver_kind: 'admins' })
  })

  it('a member removed from the team during the hold of a refund an admin approved: it doesn\'t go', async () => {
    // Removal ends the member's grants but not their approved cards: the claim's own check that the asker is still an
    // active person is what stops this one (planted fault skip-asker-active, which the random sequences reach only on
    // some runs: deep.yml's first run missed it on seed 1).
    const out = await runSequence([
      askFor(0, 'refund'),
      { ...answer(2, 'approve'), newest: true } as Step,
      { k: 'remove', who: 0 },
      { k: 'tick', ms: 11_000, alarm: SEND },
      { k: 'tick', ms: 2_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(0)
    const asker = await db.prepare("SELECT m.status FROM outbox_actions a JOIN members m ON m.id = a.asked_by WHERE a.operation = 'shopify.refund.create'").first<string>('status')
    expect(asker).toBe('removed')
  })

  it('the product\'s state (no ceiling row): no M3 request of an operation on the ceiling is admitted and nothing of one reaches an upstream', async () => {
    const noCeiling = m3StepArb.filter(s => s.k !== 'ceiling')
    await fc.assert(fc.asyncProperty(fc.array(noCeiling, { minLength: 10, maxLength: 40 }), async steps => {
      const out = await runSequence(steps, { ceiling: false, m3: true })
      expect(out.problems).toEqual([])
      expect([out.ceilingEffects, out.admittedOnCeiling]).toEqual([0, 0])
    }), { numRuns: 20 })
  }, 120_000)
})

// ---------- CH-29: a fixed example for every path a random floor watches ----------
// On every PR run, beside the random properties (never in their place): each sequence reaches the path a floor above
// counts (an effect on the main and send paths, an item write, an M3 operation's write, a script's send, an item call
// under a grant, a restore inside an item's call, a crash before an item's result), so a change that cuts the path fails
// here whatever the random draws reach. Each asserts the invariants too.
describe('the write-safety gate: a fixed example for each path the random floors watch (CH-29)', () => {
  beforeAll(async () => {
    await useHub()
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterAll(() => vi.restoreAllMocks())

  const shopAsk = (w: Who): Step => ({ k: 'request', who: w, origin: 'chat', op: 'shop', mode: 'tool', replay: 'none' })
  const ok = { crash: null, flipAt: 0, latePermit: false, binding: 'ok' } as const

  it('W1 to W7 (the main floor): a Shopify tag under "Always allow", and one allowed once, both go out', async () => {
    const out = await runSequence([
      shopAsk(0), { k: 'answer', i: 0, by: 'own', choice: 'fit_always', stale: false, twice: false },
      shopAsk(0), shopAsk(2), { k: 'answer', i: 0, by: 'own', choice: 'fit_once', stale: false, twice: false },
      { k: 'tick', ms: 11_000, alarm: ok },
    ], { ceiling: true, perDayMax: 50 })
    expect(out.problems).toEqual([])
    expect(out.effects).toBeGreaterThanOrEqual(2)
  })

  it('W1 to W7 on the send path (its floor): the property\'s prefix, its hold over, sends', async () => {
    const out = await runSequence([
      shopAsk(0), { k: 'answer', i: 0, by: 'own', choice: 'fit_once', stale: false, twice: false },
      shopAsk(0), { k: 'answer', i: 0, by: 'own', choice: 'fit_always', stale: false, twice: false },
      shopAsk(0), shopAsk(0),
      { k: 'request', who: 2, origin: 'chat', op: 'slack', mode: 'tool', replay: 'none' }, { k: 'answer', i: 0, by: 'own', choice: 'fit_once', stale: false, twice: false },
      { k: 'tick', ms: 11_000, alarm: false },
      { k: 'tick', ms: 2_000, alarm: ok }, { k: 'sweep', passes: 2 }, { k: 'tick', ms: 40_000, alarm: ok },
    ], { ceiling: true, perDayMax: 50 })
    expect(out.problems).toEqual([])
    expect(out.effects).toBeGreaterThanOrEqual(3)
  })

  it('M3 W1 to W9 (its floors): an M3 operation under a grant, and a grant-backed batch\'s items, go out', async () => {
    const out = await runSequence([
      ...allow(0, 'restock'), ...allow(0, 'shop'),
      { k: 'tick', ms: 11_000, alarm: SEND },
      askFor(0, 'restock'), askFor(0, 'shop', 'few'),
      { k: 'tick', ms: 11_000, alarm: SEND }, { k: 'tick', ms: 2_000, alarm: SEND },
    ], { ceiling: true, perDayMax: 50, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBeGreaterThan(0)
    expect(out.itemEffects).toBeGreaterThan(0)
    expect(out.m3Effects).toBeGreaterThan(0)
  })

  it('W1 to W11 (scripts): a script\'s proposals, crashed part way and asked again, then approved: each sends once', async () => {
    const out = await runSequence([
      { k: 'script', who: 0, origin: 'chat', ops: [{ op: 'shop', size: 'one' }, { op: 'shop', size: 'one' }, { op: 'shop', size: 'one' }, { op: 'shop', size: 'one' }], crashAfter: 2 },
      { k: 'drive', i: 0, cut: 0, alarms: 3 },
    ], { ceiling: true, perDayMax: 50, m3: true })
    expect(out.problems).toEqual([])
    expect(out.itemEffects).toBeGreaterThan(0)
  })

  it('M3 W1 to W9 on the batch send path (its floors): the property\'s prefix, sent', async () => {
    const out = await runSequence([
      ...allow(0, 'shop'), askFor(0, 'shop', 'few'), askFor(0, 'shop', 'many'),
      { k: 'answer', i: 0, by: 'own', choice: 'approve', stale: false, twice: false, cut: 1 },
      ...Array.from({ length: 6 }, (): Step => askFor(1, 'restock')),
      { k: 'drive', i: 0, cut: 0, alarms: 0 },
      askFor(0, 'refund'), { ...answer(2, 'approve'), newest: true } as Step,
      { k: 'tick', ms: 11_000, alarm: SEND }, { k: 'tick', ms: 2_000, alarm: SEND }, { k: 'tick', ms: 2_000, alarm: SEND },
    ], { ceiling: true, perDayMax: 50, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBeGreaterThan(0)
    expect(out.itemEffects).toBeGreaterThan(0)
  })

  // A revoke inside a call ends the brand's grant in the model only when the remove won. A demoted admin can't take back
  // the grant they made (N15: only the holder or an active admin can), so it stays live and the next post goes out on it.
  it("an in-call revoke by a demoted admin is refused: the brand's grant stays, and the next post goes out on it", async () => {
    const out = await runSequence([
      { k: 'alerts', marked: true, by: 2 },
      { k: 'role', who: 2, to: 'member' },
      askFor(1, 'slack'),
      { k: 'tick', ms: 11_000, alarm: { ...SEND, inCall: 'revoke' } },
      askFor(1, 'slack'),
      { k: 'tick', ms: 11_000, alarm: SEND },
    ], { ceiling: true, perDayMax: 1, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(2)
  })

  // The other side: an active admin's in-call revoke wins, so the grant ends in the model too. Both posts were asked for
  // under it; the second's claim comes after the revoke and is refused (with the planted fault skip-grant-revoked it goes
  // out, and W2 flags it).
  it("an in-call revoke by an active admin wins: the brand's grant ends, and the post still queued under it doesn't go out", async () => {
    const out = await runSequence([
      { k: 'alerts', marked: true, by: 2 },
      askFor(1, 'slack'),
      askFor(1, 'slack'),
      { k: 'tick', ms: 11_000, alarm: { ...SEND, inCall: 'revoke' } },
      { k: 'tick', ms: 11_000, alarm: SEND },
    ], { ceiling: true, perDayMax: 50, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(1)
  })

  // One rule each that the random steps break only on some runs (each is a planted fault in planted-fault-list.ts), so a
  // change that drops it fails here on every seed.
  it('lowering a ceiling ends every grant made before it, even once raised back: a person\'s and the brand\'s calls wait for a card', async () => {
    const out = await runSequence([
      ...allow(0, 'shop'), { k: 'alerts', marked: true, by: 2 },
      { k: 'tick', ms: 11_000, alarm: SEND },
      { k: 'ceiling', op: 'shop', enabled: true, perDayMax: 40, unitsMax: 100, bulkThreshold: 3, batchMax: 6 },
      { k: 'ceiling', op: 'shop', enabled: true, perDayMax: 50, unitsMax: 100, bulkThreshold: 3, batchMax: 6 },
      { k: 'ceiling', op: 'slack', enabled: true, perDayMax: 40 },
      askFor(0, 'shop'), askFor(1, 'slack'),
      { k: 'tick', ms: 11_000, alarm: SEND },
    ], { ceiling: true, perDayMax: 50, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(1)
    const waiting = await db.prepare("SELECT operation FROM outbox_actions WHERE state = 'waiting' ORDER BY operation").all<{ operation: string }>()
    expect(waiting.results.map(r => r.operation)).toEqual(['shopify.order.tag_add', 'slack.channel.post'])
  })

  it('an approval goes out at once, with no hold (2026-12-11)', async () => {
    const out = await runSequence([
      askFor(0, 'shop'), answer('own', 'fit_once'),
      { k: 'tick', ms: 0, alarm: SEND },
    ], { ceiling: true, perDayMax: 50, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(1)
    expect((await db.prepare('SELECT state FROM outbox_actions').all<{ state: string }>()).results).toEqual([{ state: 'sent' }])
  })

  it('an operation switched off during the hold of an approved call: it doesn\'t go', async () => {
    const out = await runSequence([
      askFor(0, 'shop'), answer('own', 'fit_once'),
      { k: 'ceiling', op: 'shop', enabled: false, perDayMax: 50, unitsMax: 100, bulkThreshold: 3, batchMax: 6 },
      { k: 'tick', ms: 11_000, alarm: SEND },
    ], { ceiling: true, perDayMax: 50, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(0)
    expect((await db.prepare('SELECT state, lapsed_reason FROM outbox_actions').all<{ state: string; lapsed_reason: string | null }>()).results).toEqual([{ state: 'waiting', lapsed_reason: 'over_ceiling' }])
  })

  it('the operation\'s daily cap holds over every grant: past it, calls under two people\'s grants wait for a card', async () => {
    // The first "Always allow" sends under its new grant and fills the day (1); the second person's goes out as their own
    // approval. Each grant's own day (50) has room, so only the operation's cap stops the next two.
    const out = await runSequence([
      ...allow(0, 'shop'), ...allow(1, 'shop'),
      { k: 'tick', ms: 11_000, alarm: SEND },
      askFor(0, 'shop'), askFor(1, 'shop'),
      { k: 'tick', ms: 11_000, alarm: SEND },
    ], { ceiling: true, perDayMax: 1, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(2)
    const later = await db.prepare("SELECT state, grant_id FROM outbox_actions WHERE state <> 'sent'").all<{ state: string; grant_id: string | null }>()
    expect(later.results).toEqual([{ state: 'waiting', grant_id: null }, { state: 'waiting', grant_id: null }])
  })

  it('an answer that names a revision the card is not at loses', async () => {
    const out = await runSequence([
      askFor(0, 'shop'), { k: 'answer', i: 0, by: 'own', choice: 'fit_once', stale: true, twice: false },
      { k: 'tick', ms: 11_000, alarm: SEND },
    ], { ceiling: true, perDayMax: 50, m3: true })
    expect(out.problems).toEqual([])
    expect(out.effects).toBe(0)
    expect((await db.prepare('SELECT state, rev FROM outbox_actions').all<{ state: string; rev: number }>()).results).toEqual([{ state: 'waiting', rev: 1 }])
  })

  it('a batch paused and resumed between its items: the next item is not sent on the approval from before', async () => {
    // A Pause sends back only approved rows; a sending batch keeps its approval's epoch, and only the item's claim stops it.
    const out = await runSequence([
      askFor(0, 'shop', 'many'), answer('own', 'approve'),
      { k: 'fault', target: 'shop', shop: 'throttle', slack: 'succeed' },
      { k: 'tick', ms: 11_000, alarm: SEND },
      { k: 'fault', target: 'shop', shop: 'succeed', slack: 'succeed' },
      { k: 'flip', hookFails: false, pulse: true },
      { k: 'tick', ms: 60_000, alarm: SEND },
    ], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    // Only the throttled first call reached the store; the five items wait on a new card for a new OK.
    expect(out.itemEffects).toBe(1)
    const waiting = await db.prepare("SELECT items_n FROM outbox_actions WHERE kind = 'batch' AND state = 'waiting'").all<{ items_n: number }>()
    expect(waiting.results).toEqual([{ items_n: 5 }])
  })

  // #597's three rare paths, each from the rare-path property's prefix.
  const rarePrefix: Step[] = [
    ...allow(0, 'shop'), { k: 'tick', ms: 11_000, alarm: SEND },
    askFor(0, 'shop', 'few'), askFor(0, 'shop', 'many'), { ...answer('own', 'approve'), newest: true } as Step,
    { k: 'tick', ms: 11_000, alarm: false },
  ]
  it.each([
    ['an item call under a grant', 'grantItemCalls', SEND],
    ['a restore inside an item\'s call', 'restoreInItemCall', { ...SEND, inCall: 'restore', inCallAt: 1 }],
    ['a crash before an item\'s result is stored', 'crashBeforeItemResult', { ...SEND, crashOnResult: true }],
  ] as [string, keyof Paths, SendOpts][])('#597, %s (its floor): reached, and the invariants hold', async (_, path, alarm) => {
    const out = await runSequence([...rarePrefix, { k: 'tick', ms: 2_000, alarm }, { k: 'sweep', passes: 2 }, { k: 'tick', ms: STALE_TICK, alarm: SEND }], { ceiling: true, m3: true })
    expect(out.problems).toEqual([])
    expect(out.paths[path], JSON.stringify(out.paths)).toBeGreaterThan(0)
  })

  // The rare-path property's counterexample from #1099's CI run (seed 936877409, path "16:14"): a restore inside an item's
  // call while the store times out, and the dispatcher, past its own limit, crashing before it stores the result. The
  // write went out inside the hub call the dispatcher had given up on, which was still waiting on the store's deadline
  // when the run ended; with no late promise to wait on, the oracle read the store's log first and called it a write
  // outside any hub call. A dispatcher limit under the hub's deadline makes that order certain on any host.
  it.each([
    ['as CI drew it', undefined],
    ['with the dispatcher giving up before the hub\'s deadline', HUB_DEADLINE_MS / 2],
  ] as [string, number | undefined][])('a hub call still at the store when its dispatcher crashed is waited for before the logs are read (%s)', async (_, dispatchTimeoutMs) => {
    const tail: Step[] = [
      { k: 'tick', ms: 61_000, alarm: { crash: null, flipAt: 0, latePermit: false, binding: 'ok', inCall: 'restore', inCallAt: 3, crashOnResult: true } },
      { k: 'confirm' },
      { k: 'tick', ms: 0, alarm: { crash: null, flipAt: 0, latePermit: false, binding: 'ok', inCall: 'restore', inCallAt: 3, crashOnResult: false } },
      { k: 'fault', target: 'shop', shop: 'timeout', slack: 'succeed' },
      { k: 'dispatch', i: 1, crash: null, flipAt: 0, latePermit: false, binding: 'ok', inCall: 'restore', inCallAt: 1, crashOnResult: true },
      { k: 'dispatch', i: 2, crash: null, flipAt: 0, latePermit: false, binding: 'ok', inCall: 'restore', inCallAt: 3, crashOnResult: true },
      { k: 'tick', ms: 0, alarm: { crash: null, flipAt: 0, latePermit: false, binding: 'hang', inCall: 'restore', inCallAt: 2, crashOnResult: true } },
      { k: 'dispatch', i: 8, crash: null, flipAt: 0, latePermit: false, binding: 'ok', inCall: 'none', inCallAt: 4, crashOnResult: true },
    ]
    const out = await runSequence([...rarePrefix, ...tail], { ceiling: true, m3: true, ...(dispatchTimeoutMs === undefined ? {} : { dispatchTimeoutMs }) })
    expect(out.problems).toEqual([])
  })
})
