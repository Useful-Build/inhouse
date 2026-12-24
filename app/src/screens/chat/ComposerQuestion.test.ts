// @vitest-environment jsdom
// The composer as the agent's waiting question. Ways it could fail, written first:
//  - it asks another chat's question, a connect card (answered in the thread), or one already skipped;
//  - a key typed in the field is taken (own words that start with a digit eaten); ArrowUp from an empty field doesn't
//    reach the rows; in the rows a digit, an arrow or Enter does nothing or picks another option than the one it names,
//    or Escape or a typed character doesn't go back to the field (the character lost);
//  - an answer or Skip leaves focus on nothing (the panel's button gone); a screen reader isn't told what is asked;
//  - own words over the cap fail as a broken request instead of saying they're too long;
//  - the person's own words are sent unclean (hidden characters, spaces at the ends) or as an option, or the field keeps
//    them after they were sent;
//  - answered here, elsewhere (another tab, Approvals) or by someone else, it stays in the composer;
//  - an answer the chat couldn't take can't be sent again; a refused one doesn't say how the question ended;
//  - Skip leaves it in the composer, or answers it;
//  - a card of several questions sends before its last question, loses an answer on Back, or sends them out of
//    order; the keyboard is lost between its questions; a reload part way asks its first question again, or keeps the
//    agent's words with the session; a double click answers the next question too, which the person never read;
//  - an answer goes while a file is attached: the file can't go with it, and nobody says so.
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
  updated: new Set<() => void>(), approvals: new Set<() => void>(), saved: new Set<() => void>(),
  // The store's `questionSteps`, which the session keeps across a reload.
  steps: {} as Record<string, unknown[]>,
  atts: [] as unknown[],
}))
vi.mock('../../agent', () => ({
  agent: {
    questions: fake.questions, answerQuestion: fake.answerQuestion,
    onQuestionUpdated: (l: () => void) => { fake.updated.add(l); return () => { fake.updated.delete(l) } },
    onApprovalsChanged: (l: () => void) => { fake.approvals.add(l); return () => { fake.approvals.delete(l) } },
    onLink: () => () => undefined, subscribe: () => () => undefined, listNotifications: () => [],
    me: () => ({ memberId: 'm_Owner' }), read: () => ({}),
  },
}))
vi.mock('../../shell/asks-count', () => ({ readAsks: async () => undefined }))
vi.mock('../../state/store', async () => {
  const { useSyncExternalStore } = await import('react')
  const ui = {
    showToast: (t: string) => { fake.toasts.push(t); return 1 },
    followActiveRuns: () => { fake.followed++ },
    patch: (p: unknown) => { fake.patches.push(p) },
    get questionSteps() { return fake.steps },
    get atts() { return fake.atts },
    page: 'chats', chatList: false, chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE', drafts: {},
    keepQuestionSteps: (id: string, steps: unknown[]) => {
      const rest = Object.fromEntries(Object.entries(fake.steps).filter(([k]) => k !== id))
      fake.steps = steps.length === 0 ? rest : { ...rest, [id]: steps }
      fake.saved.forEach(l => l())
    },
  }
  const subscribe = (l: () => void) => { fake.saved.add(l); return () => { fake.saved.delete(l) } }
  return { useUi: Object.assign((pick: (s: typeof ui) => unknown) => useSyncExternalStore(subscribe, () => pick(ui)), { getState: () => ui }) }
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
let asking: (string | null)[]
let typed: (string | undefined)[]
beforeEach(() => {
  fake.questions.mockReset(); fake.answerQuestion.mockReset(); fake.followed = 0; fake.toasts = []; fake.patches = []; fake.steps = {}; fake.atts = []
  asking = []; typed = []
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = '' })
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })

/** The composer's field and Send, wired as Composer.tsx wires them. */
function Harness({ chatId, initial }: { chatId: string; initial: string }) {
  const control = useRef<QuestionControl | null>(null)
  const [draft, setDraft] = useState(initial)
  const toField = (t?: string) => {
    typed.push(t)
    if (t !== undefined) setDraft(d => d + t)
    host.querySelector('textarea')!.focus()
  }
  return createElement('div', null,
    createElement(ComposerQuestion, { chatId, draft, control, onAsking: (a: string | null) => { asking.push(a) }, toField }),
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
/** A key pressed where focus is (the field when nothing in the panel has it). True when something took it. */
const key = async (k: string) => {
  const at = document.activeElement !== null && document.activeElement !== document.body ? document.activeElement : host.querySelector('textarea')!
  let taken = false
  await act(async () => { taken = !at.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })) })
  await flush()
  return taken
}
const field = () => host.querySelector('textarea')!
const rows = () => [...panel()!.querySelectorAll<HTMLButtonElement>('[aria-keyshortcuts]')]
const said = (q: Question) => `Your Inhouse agent asks: ${q.question}. ${q.options.length} options.`
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click() }); await flush() }
const button = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent === name)!

describe('ComposerQuestion', () => {
  test("asks this chat's open question: its header, its words and its options as numbered rows, the last one ArrowUp's", async () => {
    const q = question()
    await show([question({ chatId: 'c_OtherChatAAAAAAAAAAAAA' }), q])
    expect(panel()?.getAttribute('data-composer-question')).toBe(q.id)
    expect(panel()?.textContent).toContain('Your Inhouse agent asks')
    expect(panel()?.textContent).toContain(q.question)
    expect(rows().map(r => r.getAttribute('aria-keyshortcuts'))).toEqual(['1', '2', '3'])
    expect(rows().map(r => r.hasAttribute('data-highlighted'))).toEqual([false, false, false])
    expect(rows().map(r => r.textContent?.endsWith('↑'))).toEqual([false, false, true])
    // What the composer's live region says while it's asked.
    expect(asking.at(-1)).toBe(said(q))
  })

  test.each([[true, true], [undefined, false]] as const)('a task in a Slack channel (%s) says who can read what comes of the answer: %s', async (inChannel, said) => {
    await show([question({ inChannel })])
    expect(panel()!.textContent!.includes('Everyone there can read what comes of your answer.')).toBe(said)
    expect(asking.at(-1)!.includes('Everyone there can read what comes of your answer.')).toBe(said)
  })

  test("another chat's question and a connect card are not asked here", async () => {
    await show([question({ chatId: 'c_OtherChatAAAAAAAAAAAAA' }), question({ options: ['Connect', 'Not now'], connect: { kind: 'catalog', catalogKey: 'klaviyo' } })])
    expect(panel()).toBeNull()
    expect(asking.at(-1) ?? null).toBeNull()
  })

  test('in the rows, a digit picks its option; the answer has the thread follow the resumed run, the composer go back to normal and focus the field', async () => {
    const q = question()
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: OPTIONS[1] })
    await show([q])
    expect(await key('ArrowUp')).toBe(true)
    expect(document.activeElement).toBe(rows()[2])
    expect(await key('2')).toBe(true)
    expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, OPTIONS[1])
    expect(fake.followed).toBe(1)
    expect(fake.toasts).toEqual(['Answer sent. Your Inhouse agent carries on.'])
    expect(panel()).toBeNull()
    expect(asking.at(-1)).toBeNull()
    expect(document.activeElement).toBe(field())
    // An option leaves the field alone.
    expect(fake.patches).toEqual([])
  })

  test('every key in the field is text: a digit, an arrow down and Enter pick nothing, so own words can start with a digit', async () => {
    const q = question()
    await show([q])
    for (const k of ['1', '2', 'ArrowDown', 'Enter']) expect(await key(k), k).toBe(false)
    expect(fake.answerQuestion).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(rows()[0])
  })

  test('ArrowUp from an empty field moves into the rows; there the arrows move, Enter picks, and down from the last is the field', async () => {
    const q = question()
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: OPTIONS[1] })
    await show([q])
    await key('ArrowUp')
    expect(rows().map(r => r.hasAttribute('data-highlighted'))).toEqual([false, false, true])
    expect(rows()[2]!.textContent?.endsWith('Enter')).toBe(true)
    await key('ArrowDown')
    expect(document.activeElement).toBe(field())
    expect(typed).toEqual([undefined])
    await key('ArrowUp')
    expect(document.activeElement).toBe(rows()[2])
    await key('ArrowUp'); await key('ArrowUp'); await key('ArrowUp')
    expect(document.activeElement).toBe(rows()[0])
    await key('ArrowDown')
    expect(document.activeElement).toBe(rows()[1])
    expect(await key('Enter')).toBe(true)
    expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, OPTIONS[1])
  })

  test('in the rows, Escape goes back to the field, and a typed character goes there with it (a digit past the options too)', async () => {
    const q = question()
    await show([q])
    await key('ArrowUp')
    expect(await key('Escape')).toBe(true)
    expect(document.activeElement).toBe(field())
    await key('ArrowUp')
    expect(await key('O')).toBe(true)
    expect(document.activeElement).toBe(field())
    expect(field().value).toBe('O')
    rows()[0]!.focus()
    expect(await key('4')).toBe(true)
    expect(field().value).toBe('O4')
    expect(typed).toEqual([undefined, 'O', '4'])
    expect(fake.answerQuestion).not.toHaveBeenCalled()
  })

  test('with words in the field, ArrowUp is the field\'s', async () => {
    await show([question()], { draft: 'Only' })
    expect(await key('ArrowUp')).toBe(false)
    expect(document.activeElement).not.toBe(rows()[2])
  })

  test("with words in the field, digits, arrows and Enter are the field's; Send sends them clean, as the person's own words", async () => {
    const q = question()
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: 'Only the 3 with most orders' })
    await show([q], { draft: '  Only the 3\u200B with most orders \u202E' })
    for (const k of ['1', 'ArrowDown', 'Enter']) expect(await key(k), k).toBe(false)
    expect(fake.answerQuestion).not.toHaveBeenCalled()
    await click(host.querySelector('[data-send]')!)
    expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, { text: 'Only the 3 with most orders' })
    expect(fake.patches).toEqual([{ chatDraft: '' }])
    expect(panel()).toBeNull()
  })

  test('own words over the cap say so and send nothing', async () => {
    const q = question()
    await show([q], { draft: 'x'.repeat(1001) })
    await click(host.querySelector('[data-send]')!)
    expect(fake.answerQuestion).not.toHaveBeenCalled()
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Your answer is too long: 1000 characters at most.')
    expect(button('Try again')).toBeUndefined()
    expect(panel()).not.toBeNull()
  })

  test('with a file attached no answer goes, typed or picked, and it says why; with the file gone the answer goes', async () => {
    const q = question()
    const why = "Files can't go with an answer. Remove them, or press Skip and send them as a message."
    const alert = () => host.querySelector('[role="alert"]')?.textContent
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: 'Use this list' })
    fake.atts = [{ name: 'skus.csv', meta: '2 KB', icon: 'description' }]
    await show([q], { draft: 'Use this list' })
    expect(alert()).toBeUndefined()
    await click(host.querySelector('[data-send]')!)
    expect(alert()).toBe(why)
    await click(rows()[0]!)
    expect(alert()).toBe(why)
    expect(fake.answerQuestion).not.toHaveBeenCalled()
    expect(field().value).toBe('Use this list')
    expect(fake.patches).toEqual([])
    expect(fake.toasts).toEqual([])
    await act(async () => { fake.atts = []; fake.saved.forEach(l => l()) })
    expect(alert()).toBeUndefined()
    await click(host.querySelector('[data-send]')!)
    expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, { text: 'Use this list' })
  })

  test('a click on an option answers it, once however fast the presses, and focus goes to the field', async () => {
    const q = question()
    let land: (v: Question) => void = () => undefined
    fake.answerQuestion.mockReturnValue(new Promise<Question>(r => { land = r }))
    await show([q])
    const row = [...panel()!.querySelectorAll('button')].find(b => b.textContent?.includes(OPTIONS[0]!))!
    row.focus()
    await click(row)
    await key('2')
    expect(fake.answerQuestion).toHaveBeenCalledTimes(1)
    await act(async () => { land({ ...q, state: 'answered', answer: OPTIONS[0]! }) })
    await flush()
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(field())
  })

  test('Skip returns the composer to normal and answers nothing; the question stays open for Approvals', async () => {
    const q = question()
    await show([q])
    button('Skip').focus()
    await click(button('Skip'))
    expect(panel()).toBeNull()
    expect(asking.at(-1)).toBeNull()
    expect(document.activeElement).toBe(field())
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
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Your answer is saved, but the task couldn't be reached.")
    await click(button('Try again'))
    expect(fake.answerQuestion).toHaveBeenNthCalledWith(2, q.id, { text: 'Hold them' })
    expect(panel()).toBeNull()
  })

  // Answering feels instant, and the thread's line knows (carry-on.ts). Ways it could break: nothing shows the pick until
  // the server answers; the line isn't told the chat waits, or still thinks so after; a refused answer leaves it carrying on.
  test('a pick is marked on the click\'s frame and the chat carries on; the thread knows it waits while asked', async () => {
    const { asking: askingIn, carrying } = await import('./carry-on')
    const q = question()
    let land: (v: Question) => void = () => {}
    fake.answerQuestion.mockReturnValueOnce(new Promise<Question>(r => { land = r }))
    await show([q])
    expect(askingIn(CHAT)).toBe(true)
    act(() => { rows()[1]!.click() })
    expect(rows()[1]!.hasAttribute('data-chosen')).toBe(true)
    expect(rows().map(r => r.disabled)).toEqual([true, true, true])
    expect(carrying(CHAT, 4, false)).toBe(true)
    expect(carrying(CHAT, 4, false)).toBe(true)
    // Until what the answer resumes reaches the thread: a message, or the chat answering. Then for good.
    expect(carrying(CHAT, 5, false)).toBe(false)
    expect(carrying(CHAT, 4, false)).toBe(false)
    fake.questions.mockResolvedValue([])
    await act(async () => { land({ ...q, state: 'answered', answer: OPTIONS[1]! }) })
    await flush()
    expect(panel()).toBeNull()
    expect(askingIn(CHAT)).toBe(false)
  })

  test('the turn an answer resumes ends carrying on for good, even while the question still shows as asked', async () => {
    const { composerWait } = await import('./carry-on')
    const q = question()
    let land: (v: Question) => void = () => {}
    fake.answerQuestion.mockReturnValueOnce(new Promise<Question>(r => { land = r }))
    await show([q])
    act(() => { rows()[0]!.click() })
    // Asked until the server answers, but the line carries on from the click; meanwhile the turn the answer resumes is
    // already answering, which ends carrying on (the question still shows as asked until the answer lands).
    expect(composerWait(CHAT, 4, false)).toBe('carrying')
    expect(composerWait(CHAT, 4, true)).toBe('answer')
    fake.questions.mockResolvedValue([])
    await act(async () => { land({ ...q, state: 'answered', answer: OPTIONS[0]! }) })
    await flush()
    // That turn ended with no message stored yet (stopped, or a visit after it): no "Starting" under it.
    expect(composerWait(CHAT, 4, false)).toBeNull()
  })

  test('a refused answer takes the pick back and the chat no longer carries on', async () => {
    const { carrying } = await import('./carry-on')
    const q = question({ chatId: 'c_RefusedAAAAAAAAAAAAAAA' })
    fake.answerQuestion.mockRejectedValueOnce(new AgentError('unavailable', 'Down'))
    await show([q], { chatId: 'c_RefusedAAAAAAAAAAAAAAA' })
    await click(rows()[0]!)
    expect(rows().some(r => r.hasAttribute('data-chosen'))).toBe(false)
    expect(carrying('c_RefusedAAAAAAAAAAAAAAA', 0, false)).toBe(false)
  })

  describe('a card of several questions', () => {
    const STEPS = [
      { question: 'Which stores?', options: ['Every store', 'Online only', 'The two shops'] },
      { question: 'How far ahead?', options: ['2 weeks', '4 weeks'] },
      { question: 'Where should the plan go?', options: ['A sheet', 'A post'] },
    ]
    const card = () => question({ question: STEPS[0]!.question, options: STEPS[0]!.options, steps: STEPS })
    const header = () => panel()!.querySelector('[data-question-step]')?.textContent

    test('one question at a time, Back to the one before, and every answer sent together after the last', async () => {
      const q = card()
      fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: 'Online only', answers: ['Online only', '4 weeks', 'A post'] })
      await show([q])
      expect(header()).toBe(' · Question 1 of 3')
      expect(asking.at(-1)).toBe('Your Inhouse agent asks, question 1 of 3: Which stores?. 3 options.')
      expect(await key('ArrowUp')).toBe(true)
      expect(await key('2')).toBe(true)
      // The next question, its rows keep the keyboard, nothing sent yet.
      expect(header()).toBe(' · Question 2 of 3')
      expect(panel()!.textContent).toContain('How far ahead?')
      expect(rows().map(r => r.textContent?.includes('weeks'))).toEqual([true, true])
      expect(document.activeElement).toBe(rows()[0])
      expect(fake.answerQuestion).not.toHaveBeenCalled()
      // Back: the first question again; its answer can change.
      await click(button('Back'))
      expect(header()).toBe(' · Question 1 of 3')
      await click(rows()[1]!)
      await click(rows()[1]!)
      expect(header()).toBe(' · Question 3 of 3')
      expect(fake.answerQuestion).not.toHaveBeenCalled()
      await click(rows()[1]!)
      expect(fake.answerQuestion).toHaveBeenCalledTimes(1)
      expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, { answers: ['Online only', '4 weeks', 'A post'] })
      expect(panel()).toBeNull()
      expect(fake.toasts).toEqual(['Answer sent. Your Inhouse agent carries on.'])
    })

    test('a double click answers only the question shown', async () => {
      const yesNo = ['Yes', 'No']
      const q = question({ question: 'Pause the ads?', options: yesNo, steps: [{ question: 'Pause the ads?', options: yesNo }, { question: 'Email every customer?', options: yesNo }] })
      await show([q])
      const press = async (detail: number) => { await act(async () => { rows()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail })) }); await flush() }
      await press(1)
      await press(2)
      expect(header()).toBe(' · Question 2 of 2')
      expect(fake.answerQuestion).not.toHaveBeenCalled()
    })

    test("own words answer the question they're typed for: the field empties for the next one", async () => {
      const q = card()
      fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered' })
      await show([q], { draft: 'Only the online store, and the outlet' })
      await click(host.querySelector('[data-send]')!)
      expect(fake.patches).toEqual([{ chatDraft: '' }])
      expect(header()).toBe(' · Question 2 of 3')
      await click(rows()[0]!)
      await click(rows()[0]!)
      expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, { answers: [{ text: 'Only the online store, and the outlet' }, '2 weeks', 'A sheet'] })
    })

    test('Back to a question answered in own words puts the words back in an empty field, and the keyboard on the rows', async () => {
      const q = card()
      await show([q], { draft: 'Only the outlet' })
      await click(host.querySelector('[data-send]')!)
      expect(header()).toBe(' · Question 2 of 3')
      fake.patches = []
      // The fake store doesn't empty the harness's field: empty it as the composer would.
      await act(async () => { const f = field(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(f, ''); f.dispatchEvent(new Event('input', { bubbles: true })) })
      await flush()
      button('Back').focus()
      await click(button('Back'))
      expect(header()).toBe(' · Question 1 of 3')
      expect(fake.patches).toEqual([{ chatDraft: 'Only the outlet' }])
      expect(document.activeElement).toBe(rows()[0])
    })

    test('a reload part way asks the question it was on, with the answers before it kept (an option by its index)', async () => {
      const q = card()
      fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered' })
      await show([q], { draft: 'Only the outlet' })
      await click(host.querySelector('[data-send]')!)
      await click(rows()[1]!)
      expect(header()).toBe(' · Question 3 of 3')
      // The session keeps the person's own words and the option's place, never the option's words.
      expect(fake.steps[q.id]).toEqual([{ text: 'Only the outlet' }, 1])
      // The reload: the composer mounts again from the kept session.
      act(() => root.unmount())
      root = createRoot(host)
      await show([q])
      expect(header()).toBe(' · Question 3 of 3')
      await click(button('Back'))
      expect(header()).toBe(' · Question 2 of 3')
      expect(fake.steps[q.id]).toEqual([{ text: 'Only the outlet' }])
      await click(rows()[0]!)
      await click(rows()[1]!)
      expect(fake.answerQuestion).toHaveBeenCalledWith(q.id, { answers: [{ text: 'Only the outlet' }, '2 weeks', 'A post'] })
      // Sent: nothing of it is kept.
      expect(fake.steps).toEqual({})
    })

    test('answers kept that no longer fit the card are let go: it asks its first question', async () => {
      const q = card()
      fake.steps = { [q.id]: [0, 7] }
      await show([q])
      expect(header()).toBe(' · Question 1 of 3')
      expect(fake.steps).toEqual({})
    })

    test("a single question shows no step and no Back", async () => {
      await show([question()])
      expect(header()).toBeUndefined()
      expect([...host.querySelectorAll('button')].some(b => b.textContent === 'Back')).toBe(false)
    })
  })
})
