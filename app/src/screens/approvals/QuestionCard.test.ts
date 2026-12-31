// @vitest-environment jsdom
// A card of several questions on Approvals. Ways it could fail, written first:
//  - it sends before its last question, or sends each question on its own;
//  - Back keeps the answer it takes back, or the answers go out of order;
//  - the keyboard falls to the page as a question's buttons leave;
//  - a card of one question shows a step or Back;
//  - the tab reloads itself into a new release with some answers given, and they are lost; or never does afterwards;
//  - an answer this person gave in another tab is said to be someone else's, or someone else's to be theirs;
//  - a double click answers the next question too, which the person never read.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Question } from '../../agent/types'
import { AgentError } from '../../agent/types'
import { reloadHeld } from '../../release'

const fake = vi.hoisted(() => ({ answerQuestion: vi.fn() }))
vi.mock('../../agent', () => ({
  agent: {
    subscribe: () => () => undefined, me: () => ({ memberId: 'm_Owner' }), answerQuestion: fake.answerQuestion,
    onQuestionUpdated: () => () => undefined, onApprovalsChanged: () => () => undefined,
  },
  demo: null,
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('../../state/store', () => {
  const ui = { showToast: () => undefined }
  return { useUi: (pick: (s: typeof ui) => unknown) => pick(ui) }
})
const { QuestionCard } = await import('./QuestionCard')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const STEPS = [
  { question: 'Which stores?', options: ['Every store', 'Online only'] },
  { question: 'How far ahead?', options: ['2 weeks', '4 weeks'] },
  { question: 'Where should the plan go?', options: ['A sheet', 'A post'] },
]
const card = (o: Partial<Question> = {}): Question => ({
  id: 'q_CCCCCCCCCCCCCCCCCCCCCC', state: 'open', question: STEPS[0]!.question, options: STEPS[0]!.options, steps: STEPS,
  chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE', askedAt: instant(1000), expiresAt: instant(9000), answer: null, answeredBy: null, answeredAt: null, ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  fake.answerQuestion.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
const show = async (q: Question) => { await act(async () => root.render(createElement(QuestionCard, { question: q }))); await flush() }
const press = async (name: string) => {
  const b = [...host.querySelectorAll('button')].find(x => x.textContent === name)
  if (!b) throw new Error(`no button ${name}`)
  b.focus()
  await act(async () => { b.click() })
  await flush()
}
const step = () => host.querySelector('[data-question-step]')?.textContent
const heading = () => host.querySelector('h3')!

describe('a card of several questions', () => {
  test('one question at a time, Back takes the last answer back, and every answer goes once, in order, after the last', async () => {
    const q = card()
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: 'Online only', answers: ['Online only', '4 weeks', 'A post'], answeredBy: 'm_Owner' })
    await show(q)
    expect(step()).toBe(' · Question 1 of 3')
    expect(heading().textContent).toBe('Which stores?')
    expect(document.activeElement).not.toBe(heading())
    await press('Every store')
    expect(step()).toBe(' · Question 2 of 3')
    expect(heading().textContent).toBe('How far ahead?')
    // The pressed button left with its question: the keyboard is on the new question, not the page.
    expect(document.activeElement).toBe(heading())
    await press('Back')
    expect(heading().textContent).toBe('Which stores?')
    expect(document.activeElement).toBe(heading())
    await press('Online only')
    await press('4 weeks')
    expect(fake.answerQuestion).not.toHaveBeenCalled()
    await press('A post')
    expect(fake.answerQuestion).toHaveBeenCalledTimes(1)
    expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, { answers: ['Online only', '4 weeks', 'A post'] })
    expect(host.textContent).toContain('You answered: 1. Online only · 2. 4 weeks · 3. A post')
  })

  test('answers given hold the tab’s own reload until they are taken back, sent or off the page', async () => {
    const q = card()
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: 'Online only', answers: ['Online only', '4 weeks', 'A post'], answeredBy: 'm_Owner' })
    await show(q)
    expect(reloadHeld()).toBe(false)
    await press('Online only')
    expect(reloadHeld()).toBe(true)
    await press('Back')
    expect(reloadHeld()).toBe(false)
    await press('Online only')
    await press('4 weeks')
    expect(reloadHeld()).toBe(true)
    await press('A post')
    expect(reloadHeld()).toBe(false)
    await act(async () => root.render(createElement(QuestionCard, { key: 'again', question: q })))
    await press('Online only')
    expect(reloadHeld()).toBe(true)
    await act(async () => root.render(null))
    expect(reloadHeld()).toBe(false)
  })

  test('a double click answers only the question shown, and the keyboard still answers the next one', async () => {
    const yesNo = ['Yes', 'No']
    const q = card({ question: 'Pause the ads?', options: yesNo, steps: [{ question: 'Pause the ads?', options: yesNo }, { question: 'Email every customer?', options: yesNo }] })
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: 'Yes', answers: ['Yes', 'Yes'], answeredBy: 'm_Owner' })
    await show(q)
    const click = async (detail: number) => {
      const b = [...host.querySelectorAll('button')].find(x => x.textContent === 'Yes')!
      await act(async () => { b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail })) })
      await flush()
    }
    await click(1)
    await click(2)
    expect(step()).toBe(' · Question 2 of 2')
    expect(fake.answerQuestion).not.toHaveBeenCalled()
    // A press from the keyboard is a click with detail 0.
    await click(0)
    expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, { answers: ['Yes', 'Yes'] })
  })

  test('a card of one question shows no step and no Back, and sends its option alone', async () => {
    const q = card({ steps: undefined })
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: 'Online only', answeredBy: 'm_Owner' })
    await show(q)
    expect(step()).toBeUndefined()
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Every store', 'Online only'])
    await press('Online only')
    expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, 'Online only')
  })
})

describe('a question already answered elsewhere', () => {
  test.each([['m_Owner', 'You answered: Every store'], ['m_Dana', 'Someone answered first: Every store']])('answered by %s, it says "%s"', async (answeredBy, said) => {
    const q = card({ steps: undefined })
    fake.answerQuestion.mockRejectedValue(new AgentError('conflict', 'Already answered.', { current: { ...q, state: 'answered', answer: 'Every store', answeredBy } }))
    await show(q)
    await press('Online only')
    expect(host.textContent).toContain(said)
    expect(host.querySelectorAll('button')).toHaveLength(0)
  })
})
