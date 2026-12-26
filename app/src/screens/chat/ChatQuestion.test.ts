// @vitest-environment jsdom
// The question the agent asked, drawn in the thread. Ways it could mislead, written first:
//  - an open question drawn in the thread as well as in the composer that asks it (two places to answer one question);
//  - a question skipped in the composer that vanishes from the task, answerable only on Approvals;
//  - a question answered from the composer, or anywhere else, that stays blank in the thread instead of saying how it ended;
//  - a connect card (answered here, never in the composer) left out of the thread;
//  - one read of the questions list per card when a thread mounts several at once;
//  - after a reload, a question this person answered drawn as "isn't waiting" instead of what they chose;
//  - a failed read drawn as "settled", with no way to try again;
//  - a card read before in this tab (the chat opened again) shows "Loading the question." again instead of the card as
//    last read, or isn't read again behind it; the open list and the settled read of one last read settled wait on each
//    other; a question in the open list is read by its id too (a request per open card per mount); its answers can be
//    pressed before that read lands (it may have settled meanwhile);
//  - a new card flashes "Loading the question." before a read that lands at once.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Question } from '../../agent/types'

const fake = vi.hoisted(() => ({
  questions: vi.fn(), settledQuestion: vi.fn(), answerQuestion: vi.fn(), noted: vi.fn(), notedNone: vi.fn(), last: vi.fn(), followed: 0, listeners: new Set<(u: { questionId: string; state: string }) => void>(), approvals: new Set<() => void>(),
}))
vi.mock('../../agent', () => ({
  agent: {
    questions: fake.questions, settledQuestion: fake.settledQuestion, answerQuestion: fake.answerQuestion,
    onQuestionUpdated: (l: (u: { questionId: string; state: string }) => void) => { fake.listeners.add(l); return () => { fake.listeners.delete(l) } },
    onApprovalsChanged: (l: () => void) => { fake.approvals.add(l); return () => { fake.approvals.delete(l) } },
    onLink: () => () => undefined, subscribe: () => () => undefined, listNotifications: () => [],
    me: () => ({ memberId: 'm_Admin' }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
// The connect card's own body is ConnectBody.test.ts's: here only that the card is drawn.
vi.mock('../approvals/ConnectBody', () => ({ ConnectBody: () => null }))
// What the card read and answered tells the thread, which folds a settled question into its turn's steps.
vi.mock('./card-fold', () => ({ noteQuestion: fake.noted }))
vi.mock('./kept-cards', () => ({ keepQuestion: (id: string, q: unknown) => { if (q === null) fake.notedNone(id) }, lastQuestion: fake.last }))
vi.mock('../../state/store', () => {
  const ui = { showToast: () => undefined, openChat: () => undefined, openSettings: () => undefined, followActiveRuns: () => { fake.followed++ } }
  return { useUi: (pick: (s: typeof ui) => unknown) => pick(ui), useCtx: () => ({ data: { people: { members: [] } } }) }
})
const { setNow } = await import('../../state/display')
setNow(() => 5000)
const { ChatQuestion } = await import('./ChatQuestion')
const { SLOW_MS } = await import('./QuestionLoading')
const { skip } = await import('./waiting-questions')
const { ComposerAsksContext } = await import('./composer-asks')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const Q = 'q_CCCCCCCCCCCCCCCCCCCCCC'
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const question = (o: Partial<Question> = {}): Question => ({
  id: Q, state: 'open', question: 'Which box size?', options: ['Small', 'Large'], chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE', turnId: 't_FFFFFFFFFFFFFFFFFFFFFF',
  askedBy: 'm_Admin', askedAt: instant(1000), expiresAt: instant(9000), answer: null, answeredBy: null, answeredAt: null, ...o,
} as Question)

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  fake.questions.mockReset(); fake.settledQuestion.mockReset().mockResolvedValue(null); fake.answerQuestion.mockReset(); fake.noted.mockReset(); fake.notedNone.mockReset(); fake.last.mockReset().mockReturnValue(undefined); fake.followed = 0; fake.listeners.clear(); fake.approvals.clear()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = '' })
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
const show = async (...ids: string[]) => { await act(async () => root.render(createElement('div', null, ...ids.map(id => createElement(ChatQuestion, { key: id, questionId: id }))))); await flush() }
const press = async (name: string) => {
  const b = [...host.querySelectorAll('button')].find(x => x.textContent === name)
  if (!b) throw new Error(`no button ${name}`)
  await act(async () => { b.click() })
  await flush()
}

describe('ChatQuestion', () => {
  test('an open question shows nothing in the thread: the composer asks it', async () => {
    fake.questions.mockResolvedValue([question()])
    await show(Q)
    expect(host.innerHTML).toBe('<div></div>')
  })
  test('on a page with no composer (a routine run\'s), an open question is drawn as its card to answer there', async () => {
    fake.questions.mockResolvedValue([question()])
    await act(async () => root.render(createElement(ComposerAsksContext.Provider, { value: false }, createElement(ChatQuestion, { questionId: Q }))))
    await flush()
    expect(host.querySelector('[data-question="open"]')).not.toBeNull()
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toEqual(expect.arrayContaining(['Small', 'Large']))
  })
  test('on a routine run\'s page, a question asked of someone else says so, never that it isn\'t waiting', async () => {
    // Neither read holds it for a teammate: the open list and the settled read are only the asked person's.
    fake.questions.mockResolvedValue([])
    await act(async () => root.render(createElement(ComposerAsksContext.Provider, { value: false }, createElement(ChatQuestion, { questionId: Q }))))
    await flush()
    expect(host.textContent).toBe('Your Inhouse agent asked someone else on your team a question here.')
    expect(host.querySelectorAll('button')).toHaveLength(0)
  })
  test('skipped in the composer, the thread draws the card so it can still be answered there', async () => {
    const id = 'q_SSSSSSSSSSSSSSSSSSSSSS'
    fake.questions.mockResolvedValue([question({ id })])
    await show(id)
    expect(host.querySelector('[data-question]')).toBeNull()
    await act(async () => { skip(id) })
    await flush()
    expect(host.querySelector('[data-question="open"]')).not.toBeNull()
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toEqual(expect.arrayContaining(['Small', 'Large']))
  })
  test('answered from the composer or anywhere else: once the open list no longer holds it, the thread says how it ended', async () => {
    fake.questions.mockResolvedValue([question()])
    await show(Q)
    expect(host.querySelector('[data-question]')).toBeNull()
    fake.questions.mockResolvedValue([])
    fake.settledQuestion.mockResolvedValue(question({ state: 'answered', answer: 'Only the big boxes, please', answeredBy: 'm_Admin', answeredAt: instant(3000) }))
    await act(async () => { fake.approvals.forEach(l => l()) })
    await flush()
    expect(host.querySelector('[data-question="answered"]')?.textContent).toContain('You answered: Only the big boxes, please')
    expect(host.querySelectorAll('button')).toHaveLength(0)
    // The thread hears the open question it read, then the settled one, so the card folds into the turn's steps.
    expect(fake.noted.mock.calls.map(([q]) => (q as Question).state)).toEqual(['open', 'answered'])
  })
  test('a connect card is answered in the thread, as on Approvals', async () => {
    fake.questions.mockResolvedValue([question({ question: 'Connect Klaviyo?', options: ['Connect', 'Not now'], connect: { kind: 'catalog', catalogKey: 'klaviyo' } })])
    await show(Q)
    expect(host.querySelector('[data-question="open"]')).not.toBeNull()
  })
  test('cards mounted together share one read', async () => {
    fake.questions.mockResolvedValue([question()])
    await show(Q, 'q_DDDDDDDDDDDDDDDDDDDDDD')
    expect(fake.questions).toHaveBeenCalledTimes(1)
    expect(host.querySelectorAll('[data-question="settled"]')).toHaveLength(1)
  })
  test('a question no longer open says it is not waiting', async () => {
    fake.questions.mockResolvedValue([])
    await show(Q)
    expect(host.textContent).toContain("isn't waiting for an answer any more")
    expect(host.querySelectorAll('button')).toHaveLength(0)
  })
  test.each([
    ['answered by this person', { state: 'answered' as const, answer: 'Blue', answeredBy: 'm_Admin', answeredAt: instant(3000) }, 'You answered: Blue'],
    ['answered by this person in their own words', { state: 'answered' as const, answer: 'Neither, use navy', answeredBy: 'm_Admin', answeredAt: instant(3000) }, 'You answered: Neither, use navy'],
    ['answered by someone else', { state: 'answered' as const, answer: 'Green', answeredBy: 'm_Other', answeredAt: instant(3000) }, 'Someone answered first: Green'],
    ['expired', { state: 'expired' as const }, 'No one answered in 7 days, so your Inhouse agent stopped waiting.'],
    ['withdrawn', { state: 'closed' as const }, 'Your Inhouse agent stopped waiting for this answer.'],
  ])('a question %s, read after a reload, says how it ended', async (_name, settled, text) => {
    fake.questions.mockResolvedValue([])
    fake.settledQuestion.mockResolvedValue(question({ options: ['Blue', 'Green'], ...settled }))
    await show(Q)
    expect(fake.settledQuestion).toHaveBeenCalledWith(Q)
    expect(host.textContent).toContain(text)
    expect(host.textContent).not.toContain("isn't waiting")
    expect(host.querySelectorAll('button')).toHaveLength(0)
  })
  test('a settled read that fails says so and can be tried again', async () => {
    fake.questions.mockResolvedValue([])
    fake.settledQuestion.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(question({ state: 'answered', answer: 'Large', answeredBy: 'm_Admin' }))
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await show(Q)
    expect(host.textContent).toContain("Couldn't read the question.")
    await press('Try again')
    expect(host.textContent).toContain('You answered: Large')
  })
  test('an older read that lands after a newer one is not drawn: a question asked again goes back to the composer', async () => {
    let settle: (q: Question | null) => void = () => undefined
    fake.questions.mockResolvedValue([])
    fake.settledQuestion.mockReturnValueOnce(new Promise<Question | null>(r => { settle = r }))
    await show(Q)
    // Asked again while the first read waits on its settled answer: the second read finds it open.
    fake.questions.mockResolvedValue([question()])
    await act(async () => { fake.listeners.forEach(l => l({ questionId: Q, state: 'open' })) })
    await flush()
    await act(async () => { settle(null) })
    await flush()
    expect(host.querySelector('[data-question]')).toBeNull()
  })
  test('a question asked again while the card shows it settled is read again', async () => {
    fake.questions.mockResolvedValueOnce([]).mockResolvedValue([question()])
    await show(Q)
    expect(host.querySelectorAll('[data-question="settled"]')).toHaveLength(1)
    await act(async () => { fake.listeners.forEach(l => l({ questionId: Q, state: 'open' })) })
    await flush()
    // Open again: the composer asks it, so the thread draws nothing.
    expect(host.querySelector('[data-question]')).toBeNull()
  })
  test('a failed read says so and can be tried again', async () => {
    fake.questions.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([])
    fake.settledQuestion.mockResolvedValue(question({ state: 'answered', answer: 'Large', answeredBy: 'm_Admin' }))
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await show(Q)
    expect(host.textContent).toContain("Couldn't read the question.")
    await press('Try again')
    expect(host.textContent).toContain('You answered: Large')
  })

  // The open list held until the test lets it go: it is shared across cards (and so across tests), so a read held for
  // ever would hold every later one.
  const held = () => {
    let release: (list: Question[]) => void = () => undefined
    fake.questions.mockReturnValue(new Promise<Question[]>(r => { release = r }))
    return () => act(async () => { release([]); await Promise.resolve() })
  }
  test('a card read before in this tab draws as it was from the first render, and reads itself again behind it', async () => {
    fake.last.mockReturnValue(question({ state: 'answered', answer: 'Large', answeredBy: 'm_Admin', answeredAt: instant(3000) }))
    const release = held()
    // The first render alone, before any effect or read: the card, never the loading line.
    act(() => { root.render(createElement(ChatQuestion, { questionId: Q })) })
    expect(host.textContent).toContain('You answered: Large')
    expect(host.textContent).not.toContain('Loading the question.')
    await flush()
    expect(fake.questions).toHaveBeenCalledTimes(1)
    // The open list and the settled read go out together: the settled read is out before the list answers.
    expect(fake.settledQuestion).toHaveBeenCalledWith(Q)
    await release()
  })
  test('one never read here says it is loading only once its read is slow; asked for again, at once', async () => {
    vi.useFakeTimers()
    try {
      const release = held()
      act(() => { root.render(createElement(ChatQuestion, { questionId: Q })) })
      const line = () => host.querySelector<HTMLElement>('[data-question="loading"]')
      expect(line()?.hidden).toBe(true)
      act(() => { vi.advanceTimersByTime(SLOW_MS) })
      expect(line()?.hidden).toBe(false)
      fake.settledQuestion.mockRejectedValueOnce(new Error('offline'))
      vi.spyOn(console, 'warn').mockImplementationOnce(() => undefined)
      await release()
      await flush()
      const again = held()
      await press('Try again')
      expect(line()?.hidden).toBe(false)
      await again()
    } finally { vi.useRealTimers() }
  })
  test('once the composer asks the question, the thread never says it is loading, though its own read is still out', async () => {
    vi.useFakeTimers()
    try {
      const release: ((list: Question[]) => void)[] = []
      fake.questions.mockImplementation(() => new Promise<Question[]>(r => { release.push(r) }))
      act(() => { root.render(createElement(ChatQuestion, { questionId: Q })) })
      await flush()
      // Asked while the first read is out: the card waits for a second read, and the composer's list takes the first.
      act(() => { fake.listeners.forEach(l => l({ questionId: Q, state: 'open' })) })
      await act(async () => { release[0]!([question()]); await Promise.resolve() })
      await flush()
      expect(release).toHaveLength(2)
      act(() => { vi.advanceTimersByTime(SLOW_MS) })
      expect(host.innerHTML).toBe('')
      await act(async () => { release[1]!([question()]); await Promise.resolve() })
      await flush()
      expect(host.innerHTML).toBe('')
    } finally { vi.useRealTimers() }
  })
  test('a card drawn as last read holds its answers until it is read again', async () => {
    const id = 'q_HHHHHHHHHHHHHHHHHHHHHH'
    await act(async () => { skip(id) })
    fake.last.mockReturnValue(question({ id }))
    let release: (list: Question[]) => void = () => undefined
    fake.questions.mockReturnValue(new Promise<Question[]>(r => { release = r }))
    act(() => { root.render(createElement(ChatQuestion, { questionId: id })) })
    const options = () => [...host.querySelectorAll('button')].filter(b => ['Small', 'Large'].includes(b.textContent ?? ''))
    expect(options().map(b => b.disabled)).toEqual([true, true])
    await act(async () => { release([question({ id })]); await Promise.resolve() })
    await flush()
    expect(options().map(b => b.disabled)).toEqual([false, false])
  })
  test('one its card could not find last time says it is not waiting from the first render; one never read here loads', async () => {
    fake.last.mockReturnValue(null)
    const release = held()
    act(() => { root.render(createElement(ChatQuestion, { questionId: Q })) })
    expect(host.textContent).toContain("isn't waiting for an answer any more")
    fake.last.mockReturnValue(undefined)
    act(() => { root.render(createElement(ChatQuestion, { key: 'other', questionId: 'q_DDDDDDDDDDDDDDDDDDDDDD' })) })
    expect(host.textContent).toContain('Loading the question.')
    await release()
  })
  test('a question the open list holds is not read by its id, whether never read here or last read open', async () => {
    fake.questions.mockResolvedValue([question({ connect: { kind: 'catalog', catalogKey: 'klaviyo' } })])
    await show(Q)
    fake.last.mockReturnValue(question({ connect: { kind: 'catalog', catalogKey: 'klaviyo' } }))
    act(() => { root.render(createElement(ChatQuestion, { key: 'again', questionId: Q })) })
    await flush()
    expect(host.querySelector('[data-question="open"]')).not.toBeNull()
    expect(fake.settledQuestion).not.toHaveBeenCalled()
  })
  test('a question found neither open nor settled is kept as such for the next time its card is drawn', async () => {
    fake.questions.mockResolvedValue([])
    await show(Q)
    expect(fake.notedNone).toHaveBeenCalledWith(Q)
  })
})
