// The demo's fix story: press, card, change something, approve, counted result. Ways it can fail, written first:
//  1. a press makes two tasks, or none; the card doesn't show the fix;
//  2. a card inside the fix offers Always allow, or a changed one brings no new version;
//  3. the counted line isn't what was approved, or Today says done with something declined or still open;
//  4. a finished fix leaves its problem to do, or a stopped one can't be started again;
//  5. setting the card aside, a pause, a teammate's fix or Reset demo is ignored;
//  6. a problem with no story of its own promises a change it never makes;
//  7. the demo's fix records drift from the contract's shapes;
//  8. the first card keeps a person waiting, or its heading isn't the product's name;
//  9. steps run past one that failed, or one that never ran reads as done;
//  10. a teammate's stopped fix comes back once the one that took it over has finished, so the card is to do again;
//  11. a problem the agent only answered about reads as stopped, or keeps its button away after the store check ran again.
import { LEFT_LABEL } from '../../shared/contract/today-actions'
import { describe, expect, it, vi } from 'vitest'
import { ActionCardSchema } from '../../shared/contract/actions'
import { coversOf } from '../screens/chat/ask-card'
import { stepCard } from '../screens/chat/fix-steps'
import { cardTitle } from '../screens/chat/item-detail'
import { STEP_SEND_MS } from './mock-group'
import { TodayCanSchema, TodayFixedSchema, TodayFixSchema } from '../../shared/contract/today'
import { MORNING_CHECK } from './mock-data'
import type { ActionCard } from './types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
await Promise.all([(await import('./testing/warm-engine')).warmMockEngine(), import('./mock-fixes'), import('./mock-actions')])
type Agent = InstanceType<typeof MockAgent>

const advance = async (ms: number) => { for (let t = 0; t < ms; t += 100) await vi.advanceTimersByTimeAsync(100) }
/** Runs `story` on a fresh demo with the clock in hand. */
async function told(story: (a: Agent) => Promise<void>) {
  store.clear()
  const a = new MockAgent()
  await a.getChat('stuck')
  vi.useFakeTimers()
  try { await story(a) } finally { vi.useRealTimers() }
}
const fixes = (a: Agent) => a.read().todayFixes
const messages = async (a: Agent, taskId: string) => (await a.getChat(taskId)).messages.toSorted((x, y) => x.pos - y.pos)
const texts = async (a: Agent, taskId: string) => (await messages(a, taskId)).flatMap(m => (m.role === 'agent' && m.part.type === 'text' ? [m.part.text] : []))
async function cards(a: Agent, taskId: string): Promise<ActionCard[]> {
  const ids = (await messages(a, taskId)).flatMap(m => (m.role === 'agent' && m.part.type === 'ask' ? [m.part.actionId] : []))
  return Promise.all(ids.map(id => a.action(id)))
}
const waiting = async (a: Agent, taskId: string) => (await cards(a, taskId)).filter(c => c.state === 'waiting')
const approve = (a: Agent, c: ActionCard) => a.answerAction(c.id, c.rev, c.can.approve ? 'approve' : 'once', coversOf(c))
const TURN = 6_000

describe('the demo fixes a problem from Today', () => {
  it('press, card, change something, approve, counted result', () => told(async a => {
    const { taskId } = await a.startFix('oversell', 'sonnet')
    // On the card already, before the task opens.
    expect(fixes(a).open.oversell).toMatchObject({ state: 'working', taskId })
    // Pressed again while it works: the same task (failure 1).
    expect(await a.startFix('oversell', 'sonnet')).toEqual({ taskId })
    expect(a.read().chat.chats.filter(c => c.id === taskId)).toHaveLength(1)
    // The card is there to answer within three seconds of the press (failure 8).
    await advance(3_000)
    expect(TodayFixSchema.parse(fixes(a).open.oversell)).toMatchObject({ state: 'waiting', waitingFor: 'starter' })
    const [first] = await waiting(a, taskId)
    expect(first).toMatchObject({ title: '2 changes in Shopify', can: { approve: true, deny: true, alwaysAllow: false } })
    expect(first!.steps!.items.map(x => cardTitle(stepCard(first!, x)))).toEqual(['Stop overselling Trail Shell Jacket, M, Olive', 'Tag 5 orders as “Backorder”'])

    await a.answerAction(first!.id, first!.rev, 'deny', coversOf(first!), 'Hold the one with two jackets')
    await advance(TURN)
    const [next] = await waiting(a, taskId)
    ActionCardSchema.parse(next)
    expect(next!.steps!.items.map(x => x.records)).toEqual([1, 5, 1])

    // Every step says where it is while it goes, one at a time, and Today waits for the last (failure 3).
    await approve(a, next!)
    const seen: string[] = []
    for (let t = 0; t < 40; t++) {
      const c = await a.action(next!.id)
      ActionCardSchema.parse(c)
      const now = c.steps!.items.map(x => x.state).join(' ')
      if (seen.at(-1) !== now) seen.push(now)
      await advance(100)
    }
    expect(seen).toEqual(['queued queued queued', 'sending queued queued', 'done sending queued', 'done done sending', 'done done done'].slice(seen[0]!.startsWith('queued') ? 0 : 1))
    await advance(TURN)
    expect(fixes(a).open.oversell).toBeUndefined()
    expect(TodayFixedSchema.parse(fixes(a).closed[0])).toMatchObject({ cardId: 'oversell', taskId, result: { verdict: 'done', line: 'All 7 changes done.' } })
    expect((await texts(a, taskId)).at(-1)).toContain("That's done.")
    // The task is named as its card is.
    expect(a.read().chat.chats.find(c => c.id === taskId)?.title).toBe('Fix: Trail Shell Jacket (M, Olive) is oversold by 5')
  }))

  it('the low stock card orders what it says it needs: a yes makes the order, its file and the message (failure 6)', () => told(async a => {
    a.setDemo({ scenario: 'Busy morning' })
    const first = a.read().problems.find(p => p.id === 'runout')!.reorder!.lines[0]!
    const { taskId } = await a.startFix('runout', 'sonnet')
    await advance(TURN)
    const [order] = await waiting(a, taskId)
    ActionCardSchema.parse(order)
    // Exactly the card's own sum, never a second one.
    expect(order!.purchaseOrder).toEqual({ supplier: first.supplier, currency: 'USD', expectedOn: '2026-11-20', deliveryDays: first.deliveryDays, lines: [{ title: first.title, sku: first.sku, quantity: first.quantity, unitCost: first.unitCost!.minor }] })
    expect(order!.can).toMatchObject({ approve: true, alwaysAllow: false })
    await approve(a, order!)
    await advance(TURN)
    expect(await a.action(order!.id)).toMatchObject({ state: 'sent', result: 'PO-1 is ready, expected Nov 20. Nothing was sent to Fieldhouse Goods.' })
    expect((await texts(a, taskId)).at(-1)).toMatch(/nothing was sent[\s\S]*```message\n[\s\S]*PO-1[\s\S]*\$2,160\.00[\s\S]*```/)
    expect((await a.getChat(taskId)).files).toMatchObject([{ name: 'PO-1 Fieldhouse Goods.xlsx' }])
    expect(fixes(a).closed[0]).toMatchObject({ cardId: 'runout', kind: 'low-stock', result: { verdict: 'done' } })
  }))

  it('a step that stops the fix leaves the rest unrun, says so, and what is left comes back as a new card (failure 9)', () => told(async a => {
    a.setDemo({ scenario: 'Busy morning' })
    // A teammate's own try stopped before this one.
    expect(fixes(a).open.negative).toMatchObject({ state: 'stopped', taskId: null, result: { line: '2 of 3 done. 1 didn’t go out.' } })
    const { taskId } = await a.startFix('negative', 'sonnet')
    await advance(TURN)
    const [first] = await waiting(a, taskId)
    await approve(a, first!)
    await advance(4 * STEP_SEND_MS)
    const stopped = ActionCardSchema.parse(await a.action(first!.id))
    expect(stopped).toMatchObject({ state: 'failed', result: '1 of 3 steps is done. 1 was only partly done. 1 didn’t run.' })
    expect(stopped.steps!.items.map(x => x.state)).toEqual(['done', 'failed', 'not_run'])
    expect(stopped.steps!.items[1]).toMatchObject({ partDone: true, result: 'Sent. 3 of 4 went out', batch: { failedCount: 1 } })
    expect((await a.actionItems(stopped.steps!.items[1]!.id, 0)).items.map(i => i.state)).toEqual(['sent', 'sent', 'sent', 'failed'])
    await advance(TURN)
    // What's left stands for what didn't go, so the count is of the whole fix.
    expect(fixes(a).open.negative).toMatchObject({ state: 'waiting', result: { line: '4 of 6 done. 2 aren’t finished.' } })
    const [left] = await waiting(a, taskId)
    await approve(a, left!)
    await advance(2 * TURN)
    expect(fixes(a).closed[0]).toMatchObject({ cardId: 'negative', result: { verdict: 'done', line: 'All 6 changes done.' } })
    // It replaced the teammate's stopped one, so the card is handled: that one never comes back to put it in To do.
    expect(fixes(a).open).not.toHaveProperty('negative')
    expect(fixes(a).closed.map(f => f.cardId)).toContain('negative')
  }))

  it('a card whose stop was done before offers only what is left', () => told(async a => {
    a.setDemo({ scenario: 'Partly checked' })
    expect(fixes(a).can.negative).toMatchObject({ mode: 'agent', label: LEFT_LABEL, text: expect.stringContaining('already stopped') })
    const { taskId } = await a.startFix('negative', 'sonnet')
    await advance(TURN)
    const [first] = await waiting(a, taskId)
    expect(first!.steps!.items.map(x => cardTitle(stepCard(first!, x)))).toEqual(['Tag 4 orders as “Backorder”', expect.stringMatching(/^Hold order /)])
  }))

  it('a No to what is left keeps what was done and says the rest was declined; an answer that names other steps is refused', () => told(async a => {
    a.setDemo({ scenario: 'Busy morning' })
    const { taskId } = await a.startFix('negative', 'sonnet')
    await advance(TURN)
    const [first] = await waiting(a, taskId)
    for (const covers of [undefined, { steps: 2 }, { upTo: 3, totals: { records: 6, units: 6 } }]) {
      await expect(a.answerAction(first!.id, first!.rev, 'approve', covers)).rejects.toMatchObject({ code: 'invalid' })
    }
    await approve(a, first!)
    await advance(4 * STEP_SEND_MS + TURN)
    const [left] = await waiting(a, taskId)
    await a.answerAction(left!.id, left!.rev, 'deny', coversOf(left!))
    await advance(TURN)
    expect(fixes(a).open.negative).toMatchObject({ state: 'stopped', result: { verdict: 'partly', line: '4 of 6 done. 2 were declined.' } })
  }))

  it('a No stops it with the count, and it starts again in the same task', () => told(async a => {
    const { taskId } = await a.startFix('oversell', 'sonnet')
    await advance(TURN)
    const [card] = await waiting(a, taskId)
    await a.answerAction(card!.id, card!.rev, 'deny', coversOf(card!))
    await advance(TURN)
    expect(fixes(a).open.oversell).toMatchObject({ state: 'stopped', result: { verdict: 'nothing', line: '0 of 6 done. 6 were declined.' } })
    expect(fixes(a).closed).toEqual([])
    expect(await a.startFix('oversell', 'sonnet')).toEqual({ taskId })
    await advance(TURN)
    expect(fixes(a).open.oversell).toMatchObject({ state: 'waiting' })
    expect(await waiting(a, taskId)).toHaveLength(1)
  }))

  it('a problem with no story reads, says its next step and has answered, promising no change; a check that runs again brings its button back (failures 6 and 11)', () => told(async a => {
    const { taskId } = await a.startFix('stock', 'sonnet')
    await advance(TURN)
    expect(TodayFixSchema.parse(fixes(a).open.stock)).toMatchObject({ state: 'answered', taskId })
    expect(fixes(a).open.stock).not.toHaveProperty('result')
    expect(await cards(a, taskId)).toEqual([])
    expect((await texts(a, taskId)).at(-1)).toContain('Nothing has changed.')
    await a.runRoutine(MORNING_CHECK)
    await advance(100)
    expect(fixes(a).open).not.toHaveProperty('stock')
    expect((await a.startFix('stock', 'sonnet')).taskId).not.toBe(taskId)
  }))

  it('setting the card aside ends its fix and an Undo brings the card back with none; Reset demo clears it all', () => told(async a => {
    const { taskId } = await a.startFix('oversell', 'sonnet')
    await advance(TURN)
    await a.setAside('oversell', 'done')
    await a.setAside('oversell', null)
    await advance(TURN)
    expect(fixes(a).open.oversell).toBeUndefined()
    expect((await a.startFix('oversell', 'sonnet')).taskId).not.toBe(taskId)
    a.reset()
    await advance(TURN)
    expect([fixes(a).open, fixes(a).closed]).toEqual([{}, []])
  }))

  it('refuses while paused, for a card that left, and where a teammate is on it (failure 5)', () => told(async a => {
    const refusal = (id: string) => a.startFix(id, 'sonnet').then(() => 'started', (e: unknown) => e)
    expect(await refusal('nothing-here')).toMatchObject({ code: 'not_found' })
    await a.pause()
    expect(await refusal('oversell')).toMatchObject({ code: 'forbidden', reason: 'paused' })
    await a.resume()
    a.setDemo({ scenario: 'Busy morning' })
    expect(await refusal('openreturns')).toMatchObject({ code: 'conflict', current: { taskId: null } })
  }))

  it('every scenario\'s fixes and buttons are shapes the server could send; a member is told who takes a missing step (failure 7)', () => told(async a => {
    for (const scenario of ['Normal', 'Busy morning'] as const) for (const viewAs of ['admin', 'member'] as const) {
      a.setDemo({ scenario, viewAs })
      const { open, closed, can } = fixes(a)
      expect(Object.keys(can).length).toBeGreaterThan(0)
      Object.values(open).forEach(f => TodayFixSchema.parse(f))
      closed.forEach(f => TodayFixedSchema.parse(f))
      const steps = Object.values(can).map(c => TodayCanSchema.parse(c)).flatMap(c => ('step' in c ? [c.step.by] : []))
      expect(steps).toEqual(scenario === 'Normal' ? [] : [viewAs === 'admin' ? 'you' : 'admin'])
    }
  }))
})
