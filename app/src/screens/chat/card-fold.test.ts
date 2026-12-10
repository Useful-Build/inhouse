// A chat card folds into its turn's steps once the server says it settled: read once by its id, then told by its own card
// (AskCard's newer cards, the question's answer). An older read never replaces a newer card.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActionCard, Question } from '../../agent/types'

beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) } })
  vi.stubGlobal('window', { addEventListener: () => {} })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function load() {
  vi.resetModules()
  const { agent } = await import('../../agent')
  const fold = await import('./card-fold')
  return { agent, ...fold }
}

const A = 'ac_AAAAAAAAAAAAAAAAAAAAAA'
const Q = 'qs_AAAAAAAAAAAAAAAAAAAAAA'
const card = (state: ActionCard['state'], rev: number) => ({ id: A, rev, state, title: 'Tag order #1001' }) as ActionCard
const question = (state: Question['state']) => ({ id: Q, state, question: 'Which warehouse?', answer: state === 'answered' ? 'Main' : null, answeredBy: null }) as unknown as Question
const flush = () => new Promise(r => setTimeout(r, 0))

describe('cardFoldOf', () => {
  it('reads a card once, then folds it only once it settled (a card in its hold or going out stays)', async () => {
    const { agent, cardFoldOf } = await load()
    const read = vi.spyOn(agent, 'action').mockResolvedValue(card('approved', 2))
    const part = { type: 'ask', actionId: A } as const
    expect(cardFoldOf(part)).toBeUndefined()
    expect(cardFoldOf(part)).toBeUndefined()
    await flush()
    expect(read).toHaveBeenCalledTimes(1)
    expect(cardFoldOf(part)).toBeNull()
    for (const s of ['sent', 'failed', 'denied', 'undone', 'withdrawn', 'expired'] as const) {
      const { agent: a2, cardFoldOf: f2 } = await load()
      vi.spyOn(a2, 'action').mockResolvedValue(card(s, 3))
      f2(part)
      await flush()
      expect(f2(part), s).toMatchObject({ kind: 'action', card: { state: s } })
    }
  })

  it('a newer card from the thread folds it at once; an older read landing late changes nothing', async () => {
    const { agent, cardFoldOf, noteAction } = await load()
    let land!: (c: ActionCard) => void
    vi.spyOn(agent, 'action').mockReturnValue(new Promise(r => { land = r }))
    const part = { type: 'ask', actionId: A } as const
    cardFoldOf(part)
    noteAction(card('sent', 5))
    expect(cardFoldOf(part)).toMatchObject({ kind: 'action' })
    land(card('waiting', 1))
    await flush()
    expect(cardFoldOf(part)).toMatchObject({ kind: 'action', card: { state: 'sent' } })
    noteAction(card('waiting', 4))
    expect(cardFoldOf(part)).toMatchObject({ card: { state: 'sent' } })
  })

  it('a question folds once it is answered, and one that can\'t be read stays as its card', async () => {
    const { agent, cardFoldOf, noteQuestion } = await load()
    vi.spyOn(agent, 'settledQuestion').mockResolvedValue(null)
    const part = { type: 'question', questionId: Q } as const
    cardFoldOf(part)
    await flush()
    expect(cardFoldOf(part)).toBeNull()
    noteQuestion(question('answered'))
    expect(cardFoldOf(part)).toMatchObject({ kind: 'question', question: { answer: 'Main' } })
    // A read that fails leaves the card in place, which says so itself.
    const { agent: a2, cardFoldOf: f2 } = await load()
    vi.spyOn(a2, 'settledQuestion').mockRejectedValue(new Error('offline'))
    f2(part)
    await flush()
    expect(f2(part)).toBeNull()
  })

  it('no card and a question not yet asked have nothing to read', async () => {
    const { agent, cardFoldOf } = await load()
    const read = vi.spyOn(agent, 'settledQuestion')
    expect(cardFoldOf({ type: 'question', questionId: '' as never })).toBeNull()
    expect(cardFoldOf({ type: 'text', text: 'x' })).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })
})
