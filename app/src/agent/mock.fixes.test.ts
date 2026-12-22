// The demo's fix story: press, card, change something, approve, counted result. Ways it can fail, written first:
//  1. a press makes two tasks, or none; the card doesn't show the fix;
//  2. a card inside the fix offers Always allow, or a changed one brings no new version;
//  3. the counted line isn't what was approved, or Today says done with something declined or still open;
//  4. a finished fix leaves its problem to do, or a stopped one can't be started again;
//  5. setting the card aside, a pause, a teammate's fix or Reset demo is ignored;
//  6. a problem with no story of its own promises a change it never makes;
//  7. the demo's fix records drift from the contract's shapes;
//  8. the first card keeps a person waiting, or its heading isn't the product's name.
import { describe, expect, it, vi } from 'vitest'
import { cardTitle } from '../screens/chat/item-detail'
import { TodayCanSchema, TodayFixedSchema, TodayFixSchema } from '../../shared/contract/today'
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
const coversOf = (c: ActionCard) => (c.batch ? { upTo: c.batch.itemCount, totals: { records: c.batch.totals.records, units: c.batch.totals.units } } : undefined)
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
    expect(first).toMatchObject({ title: 'Stop overselling variant 7215', can: { deny: true, alwaysAllow: false } })
    expect(cardTitle(first!)).toBe('Stop overselling Trail Shell Jacket, M, Olive')

    await a.answerAction(first!.id, first!.rev, 'deny', undefined, 'Tag the orders too')
    await advance(TURN)
    const next = await waiting(a, taskId)
    expect(next.map(c => c.records)).toEqual([1, 5])
    expect(next.map(cardTitle)).toEqual(['Stop overselling Trail Shell Jacket, M, Olive', 'Tag 5 orders as “Backorder”'])
    expect(next.every(c => !c.can.alwaysAllow)).toBe(true)

    await approve(a, next[0]!)
    await advance(TURN)
    // One of the two is still open, and the card sent back no longer counts (failure 3).
    expect(fixes(a).open.oversell).toMatchObject({ state: 'waiting', result: { verdict: 'unfinished', line: '1 of 6 done. 5 aren’t finished.' } })
    await approve(a, next[1]!)
    await advance(TURN)
    expect(fixes(a).open.oversell).toBeUndefined()
    expect(TodayFixedSchema.parse(fixes(a).closed[0])).toMatchObject({ cardId: 'oversell', taskId, result: { verdict: 'done', line: 'All 6 changes done.' } })
    expect((await texts(a, taskId)).at(-1)).toContain("That's done.")
  }))

  it('a No stops it with the count, and it starts again in the same task', () => told(async a => {
    const { taskId } = await a.startFix('oversell', 'sonnet')
    await advance(TURN)
    const [card] = await waiting(a, taskId)
    await a.answerAction(card!.id, card!.rev, 'deny')
    await advance(TURN)
    expect(fixes(a).open.oversell).toMatchObject({ state: 'stopped', result: { verdict: 'nothing', line: '0 of 1 done. 1 was declined.' } })
    expect(fixes(a).closed).toEqual([])
    expect(await a.startFix('oversell', 'sonnet')).toEqual({ taskId })
    await advance(TURN)
    expect(fixes(a).open.oversell).toMatchObject({ state: 'waiting' })
    expect(await waiting(a, taskId)).toHaveLength(1)
  }))

  it('a problem with no story reads, says its next step and stops, promising no change (failure 6)', () => told(async a => {
    const { taskId } = await a.startFix('stock', 'sonnet')
    await advance(TURN)
    expect(fixes(a).open.stock).toMatchObject({ state: 'stopped' })
    expect(fixes(a).open.stock).not.toHaveProperty('result')
    expect(await cards(a, taskId)).toEqual([])
    expect((await texts(a, taskId)).at(-1)).toContain('Nothing has changed.')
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
