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
  it('reads a card once, then folds it only once it settled (a card in its hold, going out, failed or expired stays)', async () => {
    const { agent, cardFoldOf } = await load()
    const read = vi.spyOn(agent, 'action').mockResolvedValue(card('approved', 2))
    const part = { type: 'ask', actionId: A } as const
    expect(cardFoldOf(part)).toBeUndefined()
    expect(cardFoldOf(part)).toBeUndefined()
    await flush()
    expect(read).toHaveBeenCalledTimes(1)
    expect(cardFoldOf(part)).toBeNull()
    for (const s of ['sent', 'denied', 'undone', 'withdrawn'] as const) {
      const { agent: a2, cardFoldOf: f2 } = await load()
      vi.spyOn(a2, 'action').mockResolvedValue(card(s, 3))
      f2(part)
      await flush()
      expect(f2(part), s).toMatchObject({ kind: 'action', card: { state: s } })
    }
    // A person must see that it didn't go out, where it was asked.
    for (const s of ['failed', 'expired'] as const) {
      const { agent: a2, cardFoldOf: f2 } = await load()
      vi.spyOn(a2, 'action').mockResolvedValue(card(s, 3))
      f2(part)
      await flush()
      expect(f2(part), s).toBeNull()
    }
  })

  it('a sent batch with failed items stays where it was asked, live and after a reload; a clean one folds', async () => {
    const batch = (failedCount?: number) => ({ ...card('sent', 3), batch: { itemCount: 12, ...(failedCount ? { failedCount } : {}) } }) as ActionCard
    const part = { type: 'ask', actionId: A } as const
    const { agent, cardFoldOf, noteAction } = await load()
    vi.spyOn(agent, 'action').mockResolvedValue(batch(3))
    cardFoldOf(part)
    await flush()
    expect(cardFoldOf(part)).toBeNull()
    // The live card, as the thread tells it: still in view.
    noteAction({ ...batch(3), rev: 4 })
    expect(cardFoldOf(part)).toBeNull()
    const { agent: clean, cardFoldOf: foldClean } = await load()
    vi.spyOn(clean, 'action').mockResolvedValue(batch())
    foldClean(part)
    await flush()
    expect(foldClean(part)).toMatchObject({ kind: 'action', card: { state: 'sent' } })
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

  it('a card open when last read is read again on the next thread mount, drawn as last read until that read lands', async () => {
    const { agent, cardFoldOf, recheckOpenCards } = await load()
    let land!: (c: ActionCard) => void
    const read = vi.spyOn(agent, 'action').mockResolvedValueOnce(card('waiting', 1)).mockReturnValueOnce(new Promise(r => { land = r }))
    const part = { type: 'ask', actionId: A } as const
    cardFoldOf(part)
    await flush()
    expect(cardFoldOf(part)).toBeNull()
    // Without a new mount the cached state stands: no read again.
    expect(read).toHaveBeenCalledTimes(1)
    recheckOpenCards()
    // The thread drawn again looks as it did (the card stays) while the card is read again, once.
    expect(cardFoldOf(part)).toBeNull()
    expect(cardFoldOf(part)).toBeNull()
    expect(read).toHaveBeenCalledTimes(2)
    land(card('denied', 2))
    await flush()
    expect(cardFoldOf(part)).toMatchObject({ card: { state: 'denied' } })
    // A settled card is never read again.
    recheckOpenCards()
    cardFoldOf(part)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('a question\'s fold carries the question, not who it was read for', async () => {
    const { cardFoldOf, noteQuestion } = await load()
    noteQuestion(question('answered'))
    expect(cardFoldOf({ type: 'question', questionId: Q })).toEqual({ kind: 'question', question: question('answered') })
  })

  it('no card and a question not yet asked have nothing to read', async () => {
    const { agent, cardFoldOf } = await load()
    const read = vi.spyOn(agent, 'settledQuestion')
    expect(cardFoldOf({ type: 'question', questionId: '' as never })).toBeNull()
    expect(cardFoldOf({ type: 'text', text: 'x' })).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it('keeps each card as last read for the tab, so a card drawn again starts from it; an older card never replaces a newer one', async () => {
    const { agent, cardFoldOf, noteAction, noteQuestion, noteNoQuestion, lastAction, lastQuestion } = await load()
    expect(lastAction(A)).toBeUndefined()
    expect(lastQuestion(Q)).toBeUndefined()
    vi.spyOn(agent, 'action').mockResolvedValue(card('waiting', 2))
    cardFoldOf({ type: 'ask', actionId: A })
    await flush()
    expect(lastAction(A)?.card).toMatchObject({ state: 'waiting', rev: 2 })
    noteAction(card('approved', 3))
    noteAction(card('waiting', 1))
    expect(lastAction(A)?.card).toMatchObject({ state: 'approved', rev: 3 })
    expect(lastAction(A)?.at).toBeTypeOf('number')
    noteNoQuestion(Q)
    expect(lastQuestion(Q)).toBeNull()
    noteQuestion(question('answered'))
    expect(lastQuestion(Q)).toEqual(question('answered'))
  })

  it("an action's read out, or landed this task, is the card's to take, until a change is heard (a newer rev, Approvals changed)", async () => {
    const { agent, cardFoldOf, recheckOpenCards, lastAction, actionRead } = await load()
    let heard: (u: { actionId: string; rev: number }) => void = () => {}
    let approvals: () => void = () => {}
    vi.spyOn(agent, 'onActionUpdated').mockImplementation(l => { heard = l as typeof heard; return () => {} })
    vi.spyOn(agent, 'onApprovalsChanged').mockImplementation(l => { approvals = l; return () => {} })
    const lands: ((c: ActionCard) => void)[] = []
    vi.spyOn(agent, 'action').mockImplementation(() => new Promise(r => { lands.push(r) }))
    const part = { type: 'ask', actionId: A } as const
    cardFoldOf(part)
    const out = actionRead(A)
    expect(out).toBeDefined()
    lands[0](card('waiting', 1))
    await expect(out).resolves.toMatchObject({ rev: 1 })
    // Landed this task: the card drawn because of it takes it as read; any later one reads it again.
    await Promise.resolve()
    expect(actionRead(A)).toMatchObject({ rev: 1 })
    await flush()
    expect(actionRead(A)).toBeUndefined()
    expect(lastAction(A)).toMatchObject({ card: { rev: 1 } })
    // Read again (a new thread mount), and a newer rev named while that read is out: it may answer from before.
    recheckOpenCards()
    cardFoldOf(part)
    expect(actionRead(A)).toBeDefined()
    heard({ actionId: A, rev: 1 })
    expect(actionRead(A)).toBeDefined()
    heard({ actionId: A, rev: 2 })
    expect(actionRead(A)).toBeUndefined()
    lands[1](card('waiting', 1))
    await Promise.resolve(); await Promise.resolve()
    expect(actionRead(A)).toBeUndefined()
    await flush()
    // Read again, and Approvals changed (answered in another tab or by an Admin) while it is out.
    recheckOpenCards()
    cardFoldOf(part)
    expect(actionRead(A)).toBeDefined()
    approvals()
    expect(actionRead(A)).toBeUndefined()
  })

  it('keeps at most CARDS_KEPT cards of each kind for the tab, the least recently read going first', async () => {
    const { noteAction, noteQuestion, lastAction, lastQuestion, CARDS_KEPT } = await load()
    const id = (n: number) => `ac_${String(n).padStart(22, '0')}`
    for (let n = 0; n <= CARDS_KEPT; n++) noteAction({ ...card('waiting', 1), id: id(n) })
    expect(lastAction(id(0))).toBeUndefined()
    expect(lastAction(id(1))).toBeDefined()
    // Read again, the oldest is the newest kept.
    noteAction({ ...card('waiting', 2), id: id(1) })
    noteAction({ ...card('waiting', 1), id: id(CARDS_KEPT + 1) })
    expect(lastAction(id(1))).toBeDefined()
    expect(lastAction(id(2))).toBeUndefined()
    noteQuestion(question('answered'))
    expect(lastQuestion(Q)).toBeDefined()
  })
})
