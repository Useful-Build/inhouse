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

  it('one that did only part stays where it was asked', async () => {
    const part = { type: 'ask', actionId: A } as const
    const { agent, cardFoldOf } = await load()
    vi.spyOn(agent, 'action').mockResolvedValue({ ...card('sent', 3), partDone: true })
    cardFoldOf(part)
    await flush()
    expect(cardFoldOf(part)).toBeNull()
  })

  it('a sent batch that stopped before all of it ran stays where it was asked', async () => {
    const part = { type: 'ask', actionId: A } as const
    const { agent, cardFoldOf } = await load()
    vi.spyOn(agent, 'action').mockResolvedValue({ ...card('sent', 3), batch: { itemCount: 12, notRunCount: 9 } } as ActionCard)
    cardFoldOf(part)
    await flush()
    expect(cardFoldOf(part)).toBeNull()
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

  it('a card that settles while shown stays for the fold beat, then folds; one first read settled folds at once', async () => {
    vi.useFakeTimers()
    try {
      const { agent, cardFoldOf, noteAction, noteShownAction, SHOWN_SETTLE_MS } = await load()
      vi.spyOn(agent, 'action').mockReturnValue(new Promise(() => {}))
      const part = { type: 'ask', actionId: A } as const
      noteAction(card('waiting', 1))
      noteShownAction(card('sent', 2))
      expect(cardFoldOf(part)).toBeNull()
      // Told again mid-beat (a re-read of the same card, the chat's page read again): it holds, and the beat isn't started over.
      vi.advanceTimersByTime(SHOWN_SETTLE_MS - 100)
      noteShownAction(card('sent', 2))
      noteAction(card('sent', 2))
      expect(cardFoldOf(part)).toBeNull()
      vi.advanceTimersByTime(100)
      expect(cardFoldOf(part)).toMatchObject({ kind: 'action', card: { state: 'sent' } })
      // A newer card that stays, landing mid-beat, wins: the beat's end folds nothing.
      noteAction(card('waiting', 3))
      noteShownAction(card('sent', 4))
      noteShownAction({ ...card('sent', 5), batch: { itemCount: 12, failedCount: 3 } } as ActionCard)
      vi.advanceTimersByTime(SHOWN_SETTLE_MS)
      expect(cardFoldOf(part)).toBeNull()
      // Settled, then a card that stays, then settled again within the beat: the last settling holds a beat of its own.
      noteShownAction(card('sent', 6))
      noteShownAction({ ...card('sent', 7), batch: { itemCount: 12, failedCount: 3 } } as ActionCard)
      noteShownAction(card('sent', 8))
      vi.advanceTimersByTime(SHOWN_SETTLE_MS - 1)
      expect(cardFoldOf(part)).toBeNull()
      vi.advanceTimersByTime(1)
      expect(cardFoldOf(part)).toMatchObject({ kind: 'action', card: { rev: 8 } })
      // Never seen open here: no beat to show, so it folds on the card's first word.
      const fresh = await load()
      vi.spyOn(fresh.agent, 'action').mockReturnValue(new Promise(() => {}))
      fresh.noteShownAction(card('denied', 3))
      expect(fresh.cardFoldOf(part)).toMatchObject({ kind: 'action', card: { state: 'denied' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it("a card answered here that the chat's page carries settled before its own answer lands holds its beat too", async () => {
    vi.useFakeTimers()
    try {
      const { agent, cardFoldOf, noteAction, notePress, noteShownAction, SHOWN_SETTLE_MS } = await load()
      vi.spyOn(agent, 'action').mockReturnValue(new Promise(() => {}))
      const part = { type: 'ask', actionId: A } as const
      noteAction(card('waiting', 1))
      notePress(A, 'denied')
      // The page read again as the agent goes on lands first, then the card's answer, then the press ends.
      noteAction(card('denied', 2))
      expect(cardFoldOf(part)).toBeNull()
      noteShownAction(card('denied', 2))
      notePress(A, null)
      // The page again, its card newer (the agent went on): the beat runs on, and folds that card.
      noteAction(card('denied', 3))
      expect(cardFoldOf(part)).toBeNull()
      vi.advanceTimersByTime(SHOWN_SETTLE_MS - 1)
      expect(cardFoldOf(part)).toBeNull()
      vi.advanceTimersByTime(1)
      expect(cardFoldOf(part)).toMatchObject({ kind: 'action', card: { state: 'denied', rev: 3 } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a No folds one beat after the card showed "Not approved", however long the server took to confirm it', async () => {
    vi.useFakeTimers()
    try {
      const { agent, cardFoldOf, noteAction, notePress, noteShownAction, SHOWN_SETTLE_MS } = await load()
      vi.spyOn(agent, 'action').mockReturnValue(new Promise(() => {}))
      const part = { type: 'ask', actionId: A } as const
      noteAction(card('waiting', 1))
      // The press draws "Not approved" at once; the server's word comes 430 ms later.
      notePress(A, 'denied')
      vi.advanceTimersByTime(430)
      noteShownAction(card('denied', 2))
      notePress(A, null)
      expect(cardFoldOf(part)).toBeNull()
      vi.advanceTimersByTime(SHOWN_SETTLE_MS - 430 - 1)
      expect(cardFoldOf(part)).toBeNull()
      vi.advanceTimersByTime(1)
      expect(cardFoldOf(part)).toMatchObject({ kind: 'action', card: { state: 'denied' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('an approval still holds its full beat from the server\'s word: its outcome shows only then', async () => {
    vi.useFakeTimers()
    try {
      const { agent, cardFoldOf, noteAction, notePress, noteShownAction, SHOWN_SETTLE_MS } = await load()
      vi.spyOn(agent, 'action').mockReturnValue(new Promise(() => {}))
      const part = { type: 'ask', actionId: A } as const
      noteAction(card('waiting', 1))
      notePress(A, 'approved')
      vi.advanceTimersByTime(900)
      noteShownAction(card('sent', 3))
      notePress(A, null)
      vi.advanceTimersByTime(SHOWN_SETTLE_MS - 1)
      expect(cardFoldOf(part)).toBeNull()
      vi.advanceTimersByTime(1)
      expect(cardFoldOf(part)).toMatchObject({ kind: 'action', card: { state: 'sent' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it("a card the thread draws holds its beat when the chat's page tells its settling first, with no press out; one not drawn folds at once", async () => {
    vi.useFakeTimers()
    try {
      const { agent, cardFoldOf, noteAction, showCard, SHOWN_SETTLE_MS } = await load()
      vi.spyOn(agent, 'action').mockReturnValue(new Promise(() => {}))
      const part = { type: 'ask', actionId: A } as const
      const hide = showCard(A, () => false)
      noteAction(card('waiting', 1))
      noteAction(card('approved', 2))
      noteAction(card('sent', 3))
      expect(cardFoldOf(part)).toBeNull()
      vi.advanceTimersByTime(SHOWN_SETTLE_MS)
      expect(cardFoldOf(part)).toMatchObject({ kind: 'action', card: { state: 'sent' } })
      hide()
      const again = await load()
      vi.spyOn(again.agent, 'action').mockReturnValue(new Promise(() => {}))
      again.noteAction(card('waiting', 1))
      again.noteAction(card('sent', 2))
      expect(again.cardFoldOf(part)).toMatchObject({ kind: 'action', card: { state: 'sent' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a card the keyboard is on stays past its beat, and folds once the keyboard leaves it', async () => {
    vi.useFakeTimers()
    try {
      const { agent, cardFoldOf, noteAction, showCard, KEYS_RECHECK_MS, SHOWN_SETTLE_MS } = await load()
      vi.spyOn(agent, 'action').mockReturnValue(new Promise(() => {}))
      const part = { type: 'ask', actionId: A } as const
      let keysOn = true
      showCard(A, () => keysOn)
      noteAction(card('waiting', 1))
      noteAction(card('sent', 2))
      vi.advanceTimersByTime(SHOWN_SETTLE_MS * 20)
      expect(cardFoldOf(part)).toBeNull()
      keysOn = false
      vi.advanceTimersByTime(KEYS_RECHECK_MS)
      expect(cardFoldOf(part)).toMatchObject({ kind: 'action', card: { state: 'sent' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('a press out for a card never seen open here folds its settled card at once', async () => {
    const { agent, cardFoldOf, noteAction, notePress } = await load()
    vi.spyOn(agent, 'action').mockReturnValue(new Promise(() => {}))
    notePress(A, 'denied')
    noteAction(card('denied', 2))
    expect(cardFoldOf({ type: 'ask', actionId: A })).toMatchObject({ kind: 'action', card: { state: 'denied' } })
  })

  it('a card holding its beat is not read again on a thread mount, and the same card told after the beat folds at once', async () => {
    vi.useFakeTimers()
    try {
      const { agent, cardFoldOf, noteAction, noteShownAction, recheckOpenCards, SHOWN_SETTLE_MS } = await load()
      const read = vi.spyOn(agent, 'action').mockReturnValue(new Promise(() => {}))
      const part = { type: 'ask', actionId: A } as const
      noteAction(card('waiting', 1))
      noteShownAction(card('denied', 2))
      vi.advanceTimersByTime(1000)
      // The chat left and opened again mid-beat.
      recheckOpenCards()
      expect(cardFoldOf(part)).toBeNull()
      expect(read).not.toHaveBeenCalled()
      vi.advanceTimersByTime(SHOWN_SETTLE_MS - 1000)
      expect(cardFoldOf(part)).toMatchObject({ kind: 'action', card: { state: 'denied' } })
      // Its beat over and already folded, the same card told again starts no new one.
      noteShownAction(card('denied', 2))
      expect(cardFoldOf(part)).toMatchObject({ kind: 'action', card: { state: 'denied' } })
    } finally {
      vi.useRealTimers()
    }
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
    const { agent, cardFoldOf, recheckOpenCards, FRESH_MS } = await load()
    let land!: (c: ActionCard) => void
    const read = vi.spyOn(agent, 'action').mockResolvedValueOnce(card('waiting', 1)).mockReturnValueOnce(new Promise(r => { land = r }))
    const part = { type: 'ask', actionId: A } as const
    cardFoldOf(part)
    await flush()
    expect(cardFoldOf(part)).toBeNull()
    // Without a new mount the cached state stands: no read again. Nor with one as the read lands (just read).
    expect(read).toHaveBeenCalledTimes(1)
    recheckOpenCards()
    expect(cardFoldOf(part)).toBeNull()
    expect(read).toHaveBeenCalledTimes(1)
    // A mount later on reads it again.
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + FRESH_MS)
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

  it("an action's read out, or just landed, is the card's to take, until a change is heard (a newer rev, Approvals changed)", async () => {
    const { agent, cardFoldOf, recheckOpenCards, actionRead, FRESH_MS } = await load()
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
    // Just landed: the card drawn because of it takes it as read; one drawn past FRESH_MS reads it again.
    await Promise.resolve()
    expect(actionRead(A)).toMatchObject({ rev: 1 })
    await flush()
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + FRESH_MS)
    expect(actionRead(A)).toBeUndefined()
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
})

// The status line under the live turn's newest card (status.ts): whom it waits on, then that it goes out, then that the
// agent carries on. Ways it could break: a press not moving the line until the server answers; a press outliving its
// answer; a card waiting on someone else read as waiting on this person.
// A chat's page carries its cards (route 24 `cards`): each is known before the thread draws it, so the first frame has
// the card or its fold, never nothing or a loading box. Ways it could break, written first: the thread reads a carried
// card again anyway; a question the page asks with no settled read isn't taken as open; an older carried card replaces a
// newer one; a page from a server before `cards` is taken as "no cards".
describe('seedCards', () => {
  const msg = (part: object) => ({ role: 'agent', part }) as never
  const page = [msg({ type: 'ask', actionId: A }), msg({ type: 'question', questionId: Q }), msg({ type: 'question', questionId: 'qs_BBBBBBBBBBBBBBBBBBBBBB' })]

  it('a carried card folds or stays from the first call, with no read of its own, and is the card\'s to take', async () => {
    const { agent, cardFoldOf, seedCards, actionRead, lastCard, recheckOpenCards } = await load()
    const read = vi.spyOn(agent, 'action')
    const settled = vi.spyOn(agent, 'settledQuestion')
    seedCards(page, { actions: [card('waiting', 2)], settledQuestions: [question('answered')] }, Date.now())
    // The thread mounts as the page lands: a card just carried isn't read again.
    recheckOpenCards()
    expect(cardFoldOf({ type: 'ask', actionId: A })).toBeNull()
    expect(cardFoldOf({ type: 'question', questionId: Q })).toMatchObject({ kind: 'question', question: { state: 'answered' } })
    expect(cardFoldOf({ type: 'question', questionId: 'qs_BBBBBBBBBBBBBBBBBBBBBB' })).toBeNull()
    expect(actionRead(A)).toMatchObject({ rev: 2, state: 'waiting' })
    expect(lastCard(A)).toMatchObject({ rev: 2 })
    expect(read).not.toHaveBeenCalled()
    expect(settled).not.toHaveBeenCalled()
    // An older card carried later (a page read before a newer one landed) changes nothing.
    seedCards(page, { actions: [card('waiting', 1)], settledQuestions: [] }, Date.now())
    expect(lastCard(A)).toMatchObject({ rev: 2 })
    // A settled card carried folds at once.
    seedCards(page, { actions: [card('sent', 3)], settledQuestions: [] }, Date.now())
    expect(cardFoldOf({ type: 'ask', actionId: A })).toMatchObject({ kind: 'action', card: { state: 'sent' } })
  })

  it('a page read before a change heard on its card, and landing after it, is not taken as current', async () => {
    const { agent, seedCards, actionRead, cardFoldOf } = await load()
    let heard: (u: { actionId: string; rev: number }) => void = () => {}
    vi.spyOn(agent, 'onActionUpdated').mockImplementation(l => { heard = l as typeof heard; return () => {} })
    const read = vi.spyOn(agent, 'action').mockResolvedValue(card('sent', 2))
    seedCards([], { actions: [], settledQuestions: [] }, Date.now())
    // Approved elsewhere while the page was out: the page still carries the card waiting.
    heard({ actionId: A, rev: 2 })
    seedCards(page, { actions: [card('waiting', 1)], settledQuestions: [] }, Date.now())
    expect(actionRead(A), 'the card mounting reads it again').toBeUndefined()
    expect(cardFoldOf({ type: 'ask', actionId: A })).toBeUndefined()
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('a page read that left over FRESH_MS ago is not current: the card mounting reads its card again', async () => {
    const { agent, seedCards, actionRead, lastCard, FRESH_MS } = await load()
    vi.spyOn(agent, 'action').mockResolvedValue(card('sent', 2))
    // Its read left before this module listened for changes: one made while it was out went unheard.
    seedCards(page, { actions: [card('waiting', 1)], settledQuestions: [] }, Date.now() - FRESH_MS - 1)
    expect(lastCard(A), 'drawn as carried').toMatchObject({ rev: 1 })
    expect(actionRead(A), 'but not taken as read').toBeUndefined()
  })

  it('a question answered here after the page left stays answered: the page, older, says open', async () => {
    const { seedCards, noteQuestion, cardFoldOf } = await load()
    const leftAt = Date.now() - 50
    noteQuestion(question('answered'))
    seedCards(page, { actions: [], settledQuestions: [] }, leftAt)
    expect(cardFoldOf({ type: 'question', questionId: Q })).toMatchObject({ kind: 'question', question: { state: 'answered' } })
    // A page read after the answer is current: it says what the question is now.
    seedCards(page, { actions: [], settledQuestions: [] }, Date.now() + 1)
    expect(cardFoldOf({ type: 'question', questionId: Q })).toBeNull()
  })

  it('a page from a server before `cards` leaves each card to read itself', async () => {
    const { agent, cardFoldOf, seedCards } = await load()
    const read = vi.spyOn(agent, 'action').mockResolvedValue(card('waiting', 1))
    seedCards(page, undefined, Date.now())
    expect(cardFoldOf({ type: 'ask', actionId: A })).toBeUndefined()
    expect(read).toHaveBeenCalledTimes(1)
  })
})

describe('cardWaitOf', () => {
  const part = { type: 'ask', actionId: A } as const
  const can = (o: Partial<ActionCard['can']>) => ({ allowOnce: false, alwaysAllow: false, approve: false, deny: false, undo: false, resolve: false, withdraw: false, ...o })
  it('says whom a card waits on, that it goes out, and that the agent carries on once it settled', async () => {
    const { cardWaitOf, noteAction } = await load()
    expect(cardWaitOf({ type: 'text', text: 'Hi' })).toBeNull()
    expect(cardWaitOf(part)).toBeNull()
    noteAction({ ...card('waiting', 1), can: can({ approve: true, deny: true }) })
    expect(cardWaitOf(part)).toBe('you')
    noteAction({ ...card('waiting', 2), can: can({ withdraw: true }) })
    expect(cardWaitOf(part)).toBe('other')
    noteAction({ ...card('sending', 3), can: can({}) })
    expect(cardWaitOf(part)).toBe('sending')
    noteAction({ ...card('sent', 4), can: can({}) })
    expect(cardWaitOf(part)).toBe('carrying')
  })

  it('a press moves it on the click\'s frame, before the server\'s card; taking the press back shows the card as read', async () => {
    const { cardWaitOf, noteAction, notePress } = await load()
    noteAction({ ...card('waiting', 1), can: can({ approve: true, deny: true }) })
    notePress(A, 'approved')
    expect(cardWaitOf(part)).toBe('sending')
    notePress(A, 'denied')
    expect(cardWaitOf(part)).toBe('carrying')
    notePress(A, null)
    expect(cardWaitOf(part)).toBe('you')
  })
})
