// @vitest-environment jsdom
// The question the agent asked, drawn in the thread. Ways it could mislead, written first:
//  - an open question with no way to answer it here, or an answered one still showing buttons;
//  - one read of the questions list per card when a thread mounts several at once;
//  - a settled question (answered elsewhere, expired) drawn as if it still waited;
//  - a failed read drawn as "settled", with no way to try again;
//  - an answer given here that leaves the open thread deaf to the run it resumes.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Question } from '../../agent/types'

const fake = vi.hoisted(() => ({
  questions: vi.fn(), answerQuestion: vi.fn(), followed: 0, listeners: new Set<(u: { questionId: string; state: string }) => void>(), approvals: new Set<() => void>(),
}))
vi.mock('../../agent', () => ({
  agent: {
    questions: fake.questions, answerQuestion: fake.answerQuestion,
    onQuestionUpdated: (l: (u: { questionId: string; state: string }) => void) => { fake.listeners.add(l); return () => { fake.listeners.delete(l) } },
    onApprovalsChanged: (l: () => void) => { fake.approvals.add(l); return () => { fake.approvals.delete(l) } },
    me: () => ({ memberId: 'm_Admin' }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('../../state/store', () => {
  const ui = { showToast: () => undefined, openChat: () => undefined, openSettings: () => undefined, followActiveRuns: () => { fake.followed++ } }
  return { useUi: (pick: (s: typeof ui) => unknown) => pick(ui), useCtx: () => ({ data: { people: { members: [] } } }) }
})
const { setNow } = await import('../../state/display')
setNow(() => 5000)
const { ChatQuestion } = await import('./ChatQuestion')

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
  fake.questions.mockReset(); fake.answerQuestion.mockReset(); fake.followed = 0; fake.listeners.clear(); fake.approvals.clear()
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
  test('an open question is the card to answer, and the answer has the thread follow the resumed run', async () => {
    fake.questions.mockResolvedValue([question()])
    fake.answerQuestion.mockResolvedValue(question({ state: 'answered', answer: 'Large', answeredBy: 'm_Admin', answeredAt: instant(3000) }))
    await show(Q)
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toEqual(expect.arrayContaining(['Small', 'Large']))
    await press('Large')
    expect(fake.answerQuestion).toHaveBeenCalledWith(Q, 'Large')
    expect(host.textContent).toContain('You answered: Large')
    expect(fake.followed).toBe(1)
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
  test('a failed read says so and can be tried again', async () => {
    fake.questions.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([question()])
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await show(Q)
    expect(host.textContent).toContain("Couldn't read the question.")
    await press('Try again')
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toContain('Large')
  })
  test('a question asked again while the card shows it settled is read again', async () => {
    fake.questions.mockResolvedValueOnce([]).mockResolvedValueOnce([question()])
    await show(Q)
    expect(host.querySelectorAll('[data-question="settled"]')).toHaveLength(1)
    await act(async () => { fake.listeners.forEach(l => l({ questionId: Q, state: 'open' })) })
    await flush()
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toContain('Large')
  })
  test('a live notice that Approvals changed reads the questions again: one answered in another tab stops offering its options', async () => {
    fake.questions.mockResolvedValueOnce([question()]).mockResolvedValueOnce([])
    await show(Q)
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toContain('Large')
    await act(async () => { fake.approvals.forEach(l => l()) })
    await flush()
    expect(host.querySelectorAll('button')).toHaveLength(0)
    expect(host.textContent).toContain("isn't waiting for this answer any more")
    expect(fake.questions).toHaveBeenCalledTimes(2)
  })
})
