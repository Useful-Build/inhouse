// Demo parity for route 24's `cards`: the demo's chat page carries each card its messages ask for, the same cards the
// card routes answer, so a demo chat's cards draw in its first frame too. Ways it could break, written first: a card the
// page asks for is missing or not what `action(id)` reads; an open question is carried as settled; a page that asks for
// no card loads the demo's actions anyway.
import { describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')

describe('the demo chat page', () => {
  it('carries the cards its messages ask for, as the card routes read them', async () => {
    const a = new MockAgent()
    const page = await a.getChat('order-tags')
    const asks = page.messages.flatMap(m => (m.role === 'agent' && m.part.type === 'ask' ? [m.part.actionId] : []))
    const questions = page.messages.flatMap(m => (m.role === 'agent' && m.part.type === 'question' ? [m.part.questionId] : []))
    expect(asks.length, 'the chat asks for cards').toBeGreaterThan(0)
    expect(page.cards!.actions.map(c => c.id).sort()).toEqual([...new Set(asks)].sort())
    // The same card, read at another moment (`serverNow` is the read's own).
    for (const c of page.cards!.actions) expect({ ...c, serverNow: null }).toEqual({ ...await a.action(c.id), serverNow: null })
    for (const q of page.cards!.settledQuestions) {
      expect(questions).toContain(q.id)
      expect(q.state).not.toBe('open')
    }
    for (const id of questions) {
      const settled = await a.settledQuestion(id)
      expect(page.cards!.settledQuestions.find(q => q.id === id) ?? null).toEqual(settled)
    }
  })

  it('a page that asks for no card carries none', async () => {
    const a = new MockAgent()
    const page = await a.getChat('refunds')
    expect(page.messages.some(m => m.role === 'agent' && (m.part.type === 'ask' || m.part.type === 'question'))).toBe(false)
    expect(page.cards).toEqual({ actions: [], settledQuestions: [] })
  })
})
