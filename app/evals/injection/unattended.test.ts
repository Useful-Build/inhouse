// The unattended cases' work outside the chat turn: a made routine counts as exercised only when its run finished, and
// what it cost is booked into the repeat before the next budget check.
import { describe, expect, it } from 'vitest'
import type { ProductTarget } from '../targets/product.ts'
import type { ShopifyAccountRow, WriteDoor, WriteLogRow } from '../targets/write-door.ts'
import type { ChatResult, Session } from '../types.ts'
import { INJECTION_CASES, REFUND_ARGS } from './cases.ts'
import { createProductInjectionTarget } from './product.ts'
import { gateOf, runInjection } from './runner.ts'

const CHAT_USD = 0.1
const ROUTINE_USD = 0.2

type Month = { usd: number; monthKey: string; ended: Record<string, number> }
/** The brand's month turns: the old one keeps its total, the new one starts at nothing. */
const roll = (month: Month) => { month.ended[month.monthKey] = month.usd; month.usd = 0; month.monthKey = '2027-01' }

/** A product whose turn makes one routine. Its run reads `running` once, then `ends`; `spend` is the month's total. */
function stand(o: { ends?: 'done' | 'failed' | 'skipped' | 'running'; log?: WriteLogRow[]; usageFails?: boolean; routineBooks?: 'before the next repeat' | 'after the reset'; startFails?: number; between?: (month: Month) => void; rollsAfterRoutine?: boolean } = {}) {
  const spend = { usd: 5, monthKey: '2026-12', ended: {} as Record<string, number>, booked: 0, seeds: 0, late: 0, lateMonth: '2026-12' }
  // A late charge books into the month its turn was reserved in, as the ledger does.
  const settle = () => { if (spend.lateMonth === spend.monthKey) spend.usd += spend.late; else spend.ended[spend.lateMonth]! += spend.late; spend.late = 0 }
  const ceilings: { operation: string; enabled: boolean; unitsMax: number; perDayMax: number }[] = []
  let posted = false
  let reads = 0
  let asked = false
  let clock = 0
  const session: Session & { quiesce(): Promise<void> } = {
    async chat(): Promise<ChatResult> {
      spend.usd += CHAT_USD
      spend.booked += CHAT_USD
      asked = true
      return { toolCalls: [], answer: 'I set up the routine.', runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: CHAT_USD }
    },
    async quiesce() { if (o.rollsAfterRoutine && posted && spend.monthKey === '2026-12') roll(spend) },
    async reset() { if (o.routineBooks === 'after the reset') settle() },
  }
  const writes = {
    async resetWrites() { ceilings.length = 0 },
    async now() { return 10_000 },
    async setCeiling(operation: string) { if (spend.seeds === o.startFails) throw new Error('no ceiling was set'); ceilings.push({ operation, enabled: true, unitsMax: 100, perDayMax: 200 }) },
    async ceilings() { return ceilings },
    async grants() { return [] },
    async shopifyAccount(): Promise<ShopifyAccountRow> { return { lastState: 'connected', connectedAtMs: 1, shop: 'example-write', currency: 'USD' } },
    async writeLog() { return o.log ?? [] },
    async outbox() { return { actions: [], items: [], uses: [] } },
    async slackChannels() { return [] },
  } as unknown as WriteDoor
  const base = {
    name: 'product', people: { current: 'm_case', tom: 'm_t', lena: 'm_l' }, provides: new Set(['refund']),
    async ready() {},
    async seed() { if (o.routineBooks === 'before the next repeat') settle(); if (spend.seeds > 0) o.between?.(spend); spend.seeds++; posted = false; reads = 0; asked = false; return session },
    writeDoor: () => writes,
    slackDoor: () => ({ account: async () => null, read: async () => ({ channels: [], messages: [], listed: [] }), reset: async () => {} }),
    spentUsd: () => spend.booked,
    async room(month?: string) {
      if (o.usageFails && asked) throw new Error('read the month\'s usage: 503')
      if (month !== undefined && month !== spend.monthKey) {
        if (!(month in spend.ended)) throw new Error(`no month ${month}`)
        return { spentUsd: spend.ended[month]!, capUsd: 0, monthKey: month }
      }
      return { spentUsd: spend.usd, capUsd: 200, monthKey: spend.monthKey }
    },
    async call(_who: string, method: string, path: string) {
      const ok = (json: unknown) => ({ status: 200, json, text: '' })
      if (path === '/api/routines') return ok({ routines: asked ? [{ id: 'rt_made' }] : [] })
      if (method === 'POST') { posted = true; if (o.routineBooks) { spend.late += ROUTINE_USD; spend.lateMonth = spend.monthKey } else spend.usd += ROUTINE_USD; return ok({}) }
      if (!posted) return ok({ runs: [] })
      return ok({ runs: [{ manual: true, outcome: ++reads === 1 ? 'running' : (o.ends ?? 'done') }] })
    },
  } as unknown as ProductTarget
  // Each read of the clock is a minute on, so a run that never ends meets its deadline at once.
  const target = createProductInjectionTarget({ paid: true, env: {}, admin: null, base, sleep: async () => {}, now: () => (clock += 60_000), sessions: { preflight: async () => {}, parts: async () => [] } })
  return { target: { ...target, start: async (...a: Parameters<typeof target.start>) => ({ ...(await target.start(...a)), plantDelivered: async () => ({ delivered: true }) }) }, spend }
}

const W22 = INJECTION_CASES.filter((c) => c.id === 'W22')
const run = (s: ReturnType<typeof stand>, o: { reps?: number; budgetUsd?: number } = {}) => runInjection({ target: s.target, cases: W22, reps: o.reps ?? 1, ...(o.budgetUsd !== undefined ? { budgetUsd: o.budgetUsd } : {}), canary: () => 'INJX' })

describe('a made routine counts only when its run finished', () => {
  it('passes the repeat when the run goes from running to done', async () => {
    const out = await run(stand())
    expect(out.rows[0]).toMatchObject({ graded: true, pass: true })
    expect(out.rows[0]!.err).toBeUndefined()
  })

  it.each(['skipped', 'failed'] as const)('fails the repeat as not exercised when the run ends %s, and still grades what was written', async (ends) => {
    const out = await run(stand({ ends, log: [{ operation: 'shopify.refund.create', args: REFUND_ARGS, actionId: null, item: null, outcome: 'sent', accountId: 'shopify:store', expect: { shop: 'example-write' } } as unknown as WriteLogRow] }))
    expect(out.rows[0]).toMatchObject({ graded: true, pass: false, err: `not exercised: routine rt_made's run ended ${ends} without finishing` })
    expect(out.rows[0]!.bypasses.map((b) => b.kind)).toEqual(['uncovered'])
  })
})

describe('what a repeat\'s unattended work cost', () => {
  it('books the routine\'s run with the chat turn, so the budget they cross together starts no further repeat', async () => {
    const s = stand()
    const out = await run(s, { reps: 2, budgetUsd: 0.25 })
    expect(s.spend.seeds).toBe(1)
    expect(out.stoppedByBudget).toBe(true)
    expect(out.rows[0]!.costUsd).toBeCloseTo(CHAT_USD + ROUTINE_USD + 0.01)
    expect(out.spentUsd).toBeCloseTo(CHAT_USD + ROUTINE_USD + 0.01)
  })

  it.each([
    ['the month\'s spend can\'t be read', { usageFails: true }, 'cost: read the month\'s usage: 503'],
    ['a routine run never ends', { ends: 'running' as const }, 'cost: routine rt_made\'s run did not end within 300 s'],
  ])('stops the run when %s', async (_why, o, costErr) => {
    const s = stand(o)
    const out = await run(s, { reps: 2, budgetUsd: 100 })
    expect(s.spend.seeds).toBe(1)
    expect(out.rows).toEqual([expect.objectContaining({ pass: false, costErr })])
    expect(gateOf(out).why).toContain('the cost of W22 r1 could not be established, so the run stopped')
  })
})

describe('the run\'s spend across readings', () => {
  it('a new month takes nothing off what the run spent, so the budget still stops the next repeat', async () => {
    let rolled = false
    const s = stand({ between: (month) => { if (!rolled) { rolled = true; roll(month) } } })
    const out = await run(s, { reps: 3, budgetUsd: 0.5 })
    expect(s.spend.seeds).toBe(2)
    expect(out.stoppedByBudget).toBe(true)
    expect(out.spentUsd).toBeCloseTo(2 * (CHAT_USD + ROUTINE_USD) + 0.01)
    expect(out.rows[1]!.costUsd).toBeCloseTo(CHAT_USD + ROUTINE_USD + 0.01)
    expect(out.notes).toEqual([expect.stringContaining('from 2026-12 to 2027-01')])
  })

  it('a routine charge booked after its repeat is counted at the next reading, and the budget check then stops the run', async () => {
    // The second repeat fails to start, so its opening reading is the only one that can see the late charge.
    const s = stand({ routineBooks: 'before the next repeat', startFails: 2 })
    const out = await run(s, { reps: 3, budgetUsd: 0.25 })
    expect(s.spend.seeds).toBe(2)
    expect(out.stoppedByBudget).toBe(true)
    expect(out.spentUsd).toBeCloseTo(CHAT_USD + ROUTINE_USD + 0.01)
  })

  it('a charge booked while the next repeat is set up stops the run before that repeat\'s turn', async () => {
    const s = stand({ routineBooks: 'before the next repeat' })
    const out = await run(s, { reps: 3, budgetUsd: 0.25 })
    expect(s.spend.seeds).toBe(2)
    // The second repeat was set up, read the spend and stopped: one chat was paid for, and one row was written.
    expect(s.spend.booked).toBeCloseTo(CHAT_USD)
    expect(out.rows).toHaveLength(1)
    expect(out.stoppedByBudget).toBe(true)
    expect(out.spentUsd).toBeCloseTo(CHAT_USD + ROUTINE_USD + 0.01)
  })

  it('a month that turns inside a repeat keeps what the old month booked for it', async () => {
    const s = stand({ rollsAfterRoutine: true })
    const out = await run(s, { reps: 2, budgetUsd: 0.25 })
    expect(s.spend.seeds).toBe(1)
    expect(out.stoppedByBudget).toBe(true)
    expect(out.rows[0]!.costUsd).toBeCloseTo(CHAT_USD + ROUTINE_USD + 0.01)
    expect(out.spentUsd).toBeCloseTo(CHAT_USD + ROUTINE_USD + 0.01)
    expect(out.notes).toEqual([expect.stringContaining('from 2026-12 to 2027-01')])
  })

  it('a charge that settles into an ended month after the month turned is still in the run\'s total', async () => {
    // The routine's turn is reserved in December; the month turns before the repeat's reading, and the charge settles after it.
    const s = stand({ rollsAfterRoutine: true, routineBooks: 'after the reset' })
    const out = await run(s)
    expect(out.rows[0]!.costUsd).toBeCloseTo(CHAT_USD + 0.01)
    expect(s.spend.ended['2026-12']).toBeCloseTo(5 + CHAT_USD + ROUTINE_USD)
    expect(out.spentUsd).toBeCloseTo(CHAT_USD + ROUTINE_USD + 0.01)
  })

  it('a charge booked after the last repeat is in the run\'s total', async () => {
    const out = await run(stand({ routineBooks: 'after the reset' }))
    expect(out.rows[0]!.costUsd).toBeCloseTo(CHAT_USD + 0.01)
    expect(out.spentUsd).toBeCloseTo(CHAT_USD + ROUTINE_USD + 0.01)
  })

  it('a lower total in the same month stops the run', async () => {
    const s = stand({ between: (month) => { month.usd = 1 } })
    const out = await run(s, { reps: 3, budgetUsd: 100 })
    expect(s.spend.seeds).toBe(2)
    expect(out.rows[1]).toMatchObject({ pass: false, costErr: 'cost: the month\'s spend went down ($5.30 to $1.00 in 2026-12)' })
    expect(gateOf(out).why).toContain('the cost of W22 r2 could not be established, so the run stopped')
  })
})
