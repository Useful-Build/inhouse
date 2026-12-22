// The demo's change that the person always allows: it goes out with no card, and its step says it was made. Ways it can
// fail: the live step isn't marked, or the reopened task says it was only got ready.
import { expect, it, vi } from 'vitest'
import type { ChatEvent } from './types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')

it('marks the change made, live and in the trace', async () => {
  const a = new MockAgent()
  await a.getChat('stuck')
  vi.useFakeTimers()
  try {
    const s = await a.send('stuck', { clientTurnKey: 'allowed-change-1', text: 'Add 40 units of stock to item 8012', model: 'sonnet' })
    const events: ChatEvent[] = []
    a.attach(s.runId, f => events.push(f.event))
    for (let t = 0; t < 8_000; t += 100) await vi.advanceTimersByTimeAsync(100)
    const change = events.find(e => e.type === 'step' && e.tool === 'mcp__actions__shopify_inventory_restock')
    expect(change).toMatchObject({ label: 'Getting a change ready in Shopify' })
    expect(events.filter(e => e.type === 'step.ran')).toEqual([{ type: 'step.ran', turnId: s.turnId, stepId: change?.type === 'step' ? change.stepId : '' }])
    expect((await a.getTrace(s.turnId))?.steps.filter(x => x.ran).map(x => x.detail)).toEqual(['mcp__actions__shopify_inventory_restock'])
  } finally { vi.useRealTimers() }
})
