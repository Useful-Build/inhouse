// @vitest-environment jsdom
// The composer as the agent's waiting question. Ways it could fail, written first:
//  - it asks another chat's question, a connect card (answered in the thread), or one already skipped;
//  - a digit, an arrow or Enter is taken while the field holds words (the person's own answer eaten), or not taken while
//    it is empty; Enter picks another option than the highlighted one;
//  - the person's own words are sent unclean (hidden characters, spaces at the ends) or as an option, or the field keeps
//    them after they were sent;
//  - answered here, elsewhere (another tab, Approvals) or by someone else, it stays in the composer;
//  - an answer the chat couldn't take can't be sent again; a refused one doesn't say how the question ended;
//  - Skip leaves it in the composer, or answers it.
import { createElement, useRef, useState } from 'react'
import type { ChangeEvent, KeyboardEvent as KeyEvent } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Question } from '../../agent/types'
import { AgentError } from '../../agent/types'
import type { QuestionControl } from './ComposerQuestion'

const fake = vi.hoisted(() => ({
  questions: vi.fn(), answerQuestion: vi.fn(), followed: 0, toasts: [] as string[], patches: [] as unknown[],
  updated: new Set<() => void>(), approvals: new Set<() => void>(),
}))
vi.mock('../../agent', () => ({
  agent: {
    questions: fake.questions, answerQuestion: fake.answerQuestion,
    onQuestionUpdated: (l: () => void) => { fake.updated.add(l); return () => { fake.updated.delete(l) } },
    onApprovalsChanged: (l: () => void) => { fake.approvals.add(l); return () => { fake.approvals.delete(l) } },
    onLink: () => () => undefined, subscribe: () => () => undefined, listNotifications: () => [],
    me: () => ({ memberId: 'm_Owner' }),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('../../state/store', () => {
  const ui = {
    showToast: (t: string) => { fake.toasts.push(t); return 1 },
    followActiveRuns: () => { fake.followed++ },
    patch: (p: unknown) => { fake.patches.push(p) },
  }
  return { useUi: Object.assign((pick: (s: typeof ui) => unknown) => pick(ui), { getState: () => ui }) }
})
const { ComposerQuestion } = await import('./ComposerQuestion')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const CHAT = 'c_EEEEEEEEEEEEEEEEEEEEEE'
const OPTIONS = ['All 450 customers', 'Only those who ordered in the last 90 days', 'Only those with 3 or more orders']
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
// Each test asks its own question: a skip or an answer lasts for the tab's life.
let n = 0
const question = (o: Partial<Question> = {}): Question => ({
  id: `q_${String(++n).padStart(22, 'Q')}`, state: 'open', question: 'Should the VIP tag go on all 450 customers, or only some of them?', options: OPTIONS,
  chatId: CHAT, askedAt: instant(1000), expiresAt: instant(9000), answer: null, answeredBy: null, answeredAt: null, ...o,
})

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
let asking: boolean[]
beforeEach(() => {
  fake.questions.mockReset(); fake.answerQuestion.mockReset(); fake.followed = 0; fake.toasts = []; fake.patches = []
  asking = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = '' })
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })

/** The composer's field and Send, wired as Composer.tsx wires them. */
function Harness({ chatId, initial }: { chatId: string; initial: string }) {
  const control = useRef<QuestionControl | null>(null)
  const [draft, setDraft] = useState(initial)
  return createElement('div', null,
    createElement(ComposerQuestion, { chatId, draft, touch: false, control, onAsking: (a: boolean) => { asking.push(a) } }),
    createElement('textarea', {
      value: draft, onChange: (e: ChangeEvent<HTMLTextAreaElement>) => setDraft(e.target.value),
      onKeyDown: (e: KeyEvent<HTMLTextAreaElement>) => { control.current?.key(e) },
    }),
    createElement('button', { type: 'button', 'data-send': '', onClick: () => control.current?.send(draft) }, 'Send'))
}
const show = async (list: Question[], o: { chatId?: string; draft?: string } = {}) => {
  fake.questions.mockResolvedValue(list)
  await act(async () => root.render(createElement(Harness, { chatId: o.chatId ?? CHAT, initial: o.draft ?? '' })))
  await flush()
}
const panel = () => host.querySelector('[data-composer-question]')
const key = async (k: string) => {
  const field = host.querySelector('textarea')!
  let taken = false
  await act(async () => { taken = !field.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })) })
  await flush()
  return taken
}
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click() }); await flush() }
const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent === name)!

describe('ComposerQuestion', () => {
  test("asks this chat's open question: its header, its words and its options as numbered rows, the first highlighted", async () => {
    const q = question()
    await show([question({ chatId: 'c_OtherChatAAAAAAAAAAAAA' }), q])
    expect(panel()?.getAttribute('data-composer-question')).toBe(q.id)
    expect(panel()?.textContent).toContain('Your Inhouse agent asks')
    expect(panel()?.textContent).toContain(q.question)
    const rows = [...panel()!.querySelectorAll('[aria-keyshortcuts]')]
    expect(rows.map(r => r.getAttribute('aria-keyshortcuts'))).toEqual(['1', '2', '3'])
    expect(rows.map(r => r.hasAttribute('data-highlighted'))).toEqual([true, false, false])
    expect(asking.at(-1)).toBe(true)
  })

  test("another chat's question and a connect card are not asked here", async () => {
    await show([question({ chatId: 'c_OtherChatAAAAAAAAAAAAA' }), question({ options: ['Connect', 'Not now'], connect: { kind: 'catalog', catalogKey: 'klaviyo' } })])
    expect(panel()).toBeNull()
    expect(asking.at(-1) ?? false).toBe(false)
  })

  test('a digit picks its option; the answer has the thread follow the resumed run and the composer go back to normal', async () => {
    const q = question()
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: OPTIONS[1] })
    await show([q])
    expect(await key('2')).toBe(true)
    expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, OPTIONS[1])
    expect(fake.followed).toBe(1)
    expect(fake.toasts).toEqual(['Answer sent. Your Inhouse agent carries on.'])
    expect(panel()).toBeNull()
    expect(asking.at(-1)).toBe(false)
    // An option leaves the field alone.
    expect(fake.patches).toEqual([])
  })

  test('the arrows move the highlight and Enter picks it; a digit past the options is the field\'s', async () => {
    const q = question()
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: OPTIONS[2] })
    await show([q])
    expect(await key('4')).toBe(false)
    await key('ArrowDown'); await key('ArrowDown'); await key('ArrowDown')
    expect([...panel()!.querySelectorAll('[aria-keyshortcuts]')].map(r => r.hasAttribute('data-highlighted'))).toEqual([false, false, true])
    await key('ArrowUp')
    await key('ArrowDown')
    expect(await key('Enter')).toBe(true)
    expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, OPTIONS[2])
  })

  test("with words in the field, digits, arrows and Enter are the field's; Send sends them clean, as the person's own words", async () => {
    const q = question()
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: 'Only the 3 with most orders' })
    await show([q], { draft: '  Only the 3\u200B with most orders \u202E' })
    for (const k of ['1', 'ArrowDown', 'Enter']) expect(await key(k), k).toBe(false)
    expect(panel()!.querySelector('[data-highlighted]')).toBeNull()
    expect(fake.answerQuestion).not.toHaveBeenCalled()
    await click(host.querySelector('[data-send]')!)
    expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, { text: 'Only the 3 with most orders' })
    expect(fake.patches).toEqual([{ chatDraft: '' }])
    expect(panel()).toBeNull()
  })

  test('a click on an option answers it, once however fast the presses', async () => {
    const q = question()
    let land: (v: Question) => void = () => undefined
    fake.answerQuestion.mockReturnValue(new Promise<Question>(r => { land = r }))
    await show([q])
    const row = [...panel()!.querySelectorAll('button')].find(b => b.textContent?.includes(OPTIONS[0]!))!
    await click(row)
    await key('2')
    expect(fake.answerQuestion).toHaveBeenCalledTimes(1)
    await act(async () => { land({ ...q, state: 'answered', answer: OPTIONS[0]! }) })
    await flush()
    expect(panel()).toBeNull()
  })

  test('Skip returns the composer to normal and answers nothing; the question stays open for Approvals', async () => {
    const q = question()
    await show([q])
    await click(button('Skip'))
    expect(panel()).toBeNull()
    expect(asking.at(-1)).toBe(false)
    expect(fake.answerQuestion).not.toHaveBeenCalled()
    // Read again (the bell, another tab): still skipped.
    await act(async () => { fake.approvals.forEach(l => l()) })
    await flush()
    expect(panel()).toBeNull()
  })

  test('answered in another tab or on Approvals: the composer goes back to normal as soon as the list says so', async () => {
    const q = question()
    await show([q])
    expect(panel()).not.toBeNull()
    fake.questions.mockResolvedValue([])
    await act(async () => { fake.updated.forEach(l => l()) })
    await flush()
    expect(panel()).toBeNull()
  })

  test('someone answered first: the composer lets go of it and says how it ended, keeping the words typed', async () => {
    const q = question()
    const now = { ...q, state: 'answered' as const, answer: OPTIONS[0]!, answeredBy: 'm_Other', answeredAt: instant(2000) }
    fake.answerQuestion.mockRejectedValue(new AgentError('conflict', 'Changed', { current: now as unknown as Record<string, unknown> }))
    await show([q], { draft: 'Only the big ones' })
    await click(host.querySelector('[data-send]')!)
    expect(fake.toasts).toEqual([`Someone answered first: ${OPTIONS[0]}`])
    expect(fake.patches).toEqual([])
    expect(panel()).toBeNull()
  })

  test("kept but the chat couldn't be reached: it says so, and Try again sends the same answer", async () => {
    const q = question()
    fake.answerQuestion.mockRejectedValueOnce(new AgentError('unavailable', 'Down')).mockResolvedValueOnce({ ...q, state: 'answered', answer: 'Hold them' })
    await show([q], { draft: 'Hold them' })
    await click(host.querySelector('[data-send]')!)
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Your answer is saved, but the chat couldn't be reached.")
    await click(button('Try again'))
    expect(fake.answerQuestion).toHaveBeenNthCalledWith(2, q.id, { text: 'Hold them' })
    expect(panel()).toBeNull()
  })
})
