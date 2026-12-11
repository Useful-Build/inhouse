// How a demo job ends or restarts: a changed scenario, a replayed question, and a reload (mock-jobs.ts, mock-chat.ts).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { MockAgent } from './mock'
import type { RunEvent } from './types'

let storage: Map<string, string>
beforeEach(() => {
  storage = new Map()
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, v) },
    removeItem: (k: string) => { storage.delete(k) },
  })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A fresh load of the app on the saved storage (the first load has none). */
async function load() {
  const saved = new Map(storage)
  vi.resetModules()
  storage = saved
  await import('../state/store')
  const { agent } = await import('./index')
  await import('../screens/chat/run')
  const mock = agent as unknown as MockAgent
  await mock.preload()
  return mock
}

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const LONG_ASK = 'Run a full catalog audit across every SKU'
const RESTOCK_ASK = 'Build a full restock plan across Shopify, ShipBob and open purchase orders for every SKU under 30 days of cover.'
const textOf = (e: RunEvent) => (e.type === 'part' && e.part.type === 'text' ? e.part.text : '')
const stoppedNotices = (m: MockAgent, chatId: string) => m.listNotifications().filter(n => n.text === 'A long job stopped' && n.link?.to === 'chat' && n.link.id === chatId)

describe('a scenario change while a job runs', () => {
  test('ends the job cancelled, with one job.ended and no final answer, and the job stays ended back on Normal', async () => {
    const mock = await load()
    await mock.createChat({ id: 'scn-job', title: 'Scenario job' })
    const sent = await mock.send('scn-job', { clientTurnKey: 'scn-job-key-01', text: LONG_ASK, model: 'opus' })
    const events: RunEvent[] = []
    mock.attach(sent.runId, f => events.push(f.event))
    await run(12_000)
    expect(await mock.job('scn-job')).toMatchObject({ state: 'running' })

    mock.setDemo({ scenario: 'First day' })
    await run(60_000)

    expect(events.filter(e => e.type === 'job.ended')).toEqual([expect.objectContaining({ type: 'job.ended', outcome: 'cancelled' })])
    expect(events.map(textOf).join('')).not.toContain('Finished checking every SKU')
    expect(await mock.job('scn-job')).toBeNull()

    mock.setDemo({ scenario: 'Normal' })
    expect(await mock.job('scn-job')).toMatchObject({ state: 'ended', outcome: 'cancelled', progress: null })
    expect(stoppedNotices(mock, 'scn-job')).toHaveLength(1)
    // The seeded jobs aren't ended by hiding them.
    expect(await mock.job('catalog-audit')).toMatchObject({ state: 'running' })
  })

  test('a switch during the first turn, before the job starts, starts no job: none is left running back on Normal', async () => {
    const mock = await load()
    await mock.createChat({ id: 'scn-early', title: 'Scenario early' })
    const sent = await mock.send('scn-early', { clientTurnKey: 'scn-early-key-01', text: LONG_ASK, model: 'opus' })
    const events: RunEvent[] = []
    mock.attach(sent.runId, f => events.push(f.event))
    await run(500)
    mock.setDemo({ scenario: 'First day' })
    await run(120_000)
    mock.setDemo({ scenario: 'Normal' })
    expect(await mock.job('scn-early')).toBeNull()
    expect(events.some(e => e.type === 'job.started')).toBe(false)
    expect(events.find(e => e.type === 'turn.finished')).toMatchObject({ outcome: 'failed', reason: 'max_turns' })
  })
})

describe('asking a job chat its own question again', () => {
  test.each([
    ['seasonal-restock', RESTOCK_ASK, 'All 9 low-cover SKUs are checked', 'done'],
    ['ad-spend-audit', 'Compare every Meta Ads campaign over the last 90 days by contribution margin after returns and shipping.', 'Finished Meta Ads prospecting cohorts', 'done'],
  ])('%s starts the job again and ends with the chat\'s own final answer', async (chatId, q, finalText, outcome) => {
    const mock = await load()
    const events: RunEvent[] = []
    const sent = await mock.send(chatId, { clientTurnKey: `again-${chatId}`, text: q, model: 'opus' })
    mock.attach(sent.runId, f => events.push(f.event))
    await run(60_000)

    const first = events.find(e => e.type === 'turn.finished' && e.turnId === sent.turnId)
    expect(first).toMatchObject({ outcome: 'failed', reason: 'max_turns' })
    expect(events.findIndex(e => e.type === 'job.started')).toBeGreaterThan(events.indexOf(first!))
    expect(events.find(e => e.type === 'job.ended')).toMatchObject({ outcome })
    expect(events.map(textOf).join('\n')).toContain(finalText)
    expect(await mock.job(chatId)).toMatchObject({ state: 'ended', outcome })
  })

  test('a cancelled catalog-audit asked again runs a new job to a whole final answer', async () => {
    const mock = await load()
    const seeded = await mock.job('catalog-audit')
    await mock.cancelJob(seeded!.jobId)
    const events: RunEvent[] = []
    const sent = await mock.send('catalog-audit', { clientTurnKey: 'again-cancelled-1', text: 'Audit gross margin across every SKU, factor in shipping and ad spend, and flag any variant under 35%.', model: 'opus' })
    mock.attach(sent.runId, f => events.push(f.event))
    await run(60_000)
    expect(events.find(e => e.type === 'job.ended')).toMatchObject({ outcome: 'done' })
    expect(events.map(textOf).join('\n')).toContain('Finished all 216 variants')
    expect(events.map(textOf).join('\n')).not.toContain('Moving through bottles')
  })

  test('while the chat\'s job still runs, the question replays the opening answer and starts no second job', async () => {
    const mock = await load()
    const events: RunEvent[] = []
    const sent = await mock.send('catalog-audit', { clientTurnKey: 'again-running-1', text: 'Audit gross margin across every SKU, factor in shipping and ad spend, and flag any variant under 35%.', model: 'opus' })
    mock.attach(sent.runId, f => events.push(f.event))
    await run(60_000)
    expect(events.some(e => e.type === 'job.started')).toBe(false)
    expect(events.find(e => e.type === 'turn.finished' && e.turnId === sent.turnId)).toMatchObject({ outcome: 'done' })
  })
})

describe('a stopped job\'s bell notice after a reload', () => {
  test('Pause keeps the notice, and its read state follows the bell', async () => {
    const first = await load()
    await first.pause()
    expect(stoppedNotices(first, 'catalog-audit')).toHaveLength(1)

    const second = await load()
    const [kept] = stoppedNotices(second, 'catalog-audit')
    expect(kept).toMatchObject({ icon: 'error', unread: true, link: { to: 'chat', id: 'catalog-audit' } })
    await second.markNoticesRead([kept!.id])

    const third = await load()
    expect(stoppedNotices(third, 'catalog-audit')).toEqual([expect.objectContaining({ id: kept!.id, unread: false })])
  })

  test('Delete then Undo keeps the notice', async () => {
    const first = await load()
    await first.deleteChats(['catalog-audit'])
    await first.restoreChats(['catalog-audit'])
    expect(stoppedNotices(first, 'catalog-audit')).toHaveLength(1)
    const second = await load()
    expect(stoppedNotices(second, 'catalog-audit')).toHaveLength(1)
  })

  test('Cancel job keeps the notice, and Reset demo drops it', async () => {
    const first = await load()
    const job = await first.job('catalog-audit')
    await first.cancelJob(job!.jobId)
    const second = await load()
    expect(stoppedNotices(second, 'catalog-audit')).toHaveLength(1)
    second.reset()
    expect(stoppedNotices(second, 'catalog-audit')).toHaveLength(0)
    expect(stoppedNotices(await load(), 'catalog-audit')).toHaveLength(0)
  })
})
