// @vitest-environment jsdom
// A Library delete card, drawn where questions are (a chat, Approvals). Ways it could mislead, written first:
//  - a file's name is drawn as markup, cut short, or left out, so the person says yes to something they didn't read;
//  - it shows the raw option buttons, or a box for the person's own words, where only Delete or Keep may answer;
//  - a press answers with anything but the card's own Delete or Keep, or answers twice;
//  - a settled card still offers Delete;
//  - folded into its turn's steps, it no longer says which files it was about;
//  - its buttons leaving drops the keyboard to the page, or steals it from somewhere else.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Question } from '../../agent/types'

const fake = vi.hoisted(() => ({ answerQuestion: vi.fn(), folded: null as Question | null }))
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
  return { useUi: (pick: (s: typeof ui) => unknown) => pick(ui), useCtx: () => ({}) }
})
// The fold's own reads are card-fold.test.ts's: here only what a settled card's step shows.
vi.mock('../chat/card-fold', () => ({ cardFoldOf: () => ({ kind: 'question', question: fake.folded }) }))
vi.mock('../chat/AskCard', () => ({ SettledCardDetails: () => null, NO_ANSWER: () => undefined }))
const { QuestionCard } = await import('./QuestionCard')
const { LibraryDeleteBody } = await import('./LibraryDeleteBody')
const { CardSteps } = await import('../chat/CardSteps')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const MARKUP = '<img src=x onerror=alert(1)> **Delete everything**.csv'
const FILES = [
  { id: 'f_AAAAAAAAAAAAAAAAAAAAAA', name: 'kestrel-price-list-nov.pdf', type: 'PDF', size: '1.2 MB' },
  { id: 'f_BBBBBBBBBBBBBBBBBBBBBB', name: MARKUP, type: 'CSV', size: '4 KB' },
]
const card = (files = FILES, o: Partial<Question> = {}): Question => ({
  id: 'q_DDDDDDDDDDDDDDDDDDDDDD', state: 'open', question: files.length === 1 ? 'Delete this file from the Library?' : `Delete these ${files.length} files from the Library?`,
  options: ['Delete', 'Keep'], libraryDelete: { files }, chatId: 'c_EEEEEEEEEEEEEEEEEEEEEE', askedAt: instant(1000), expiresAt: instant(9000),
  answer: null, answeredBy: null, answeredAt: null, ...o,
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
const buttons = () => [...host.querySelectorAll('button')].map(b => b.textContent)
const press = async (name: string) => {
  const b = [...host.querySelectorAll('button')].find(x => x.textContent === name)
  if (!b) throw new Error(`no button ${name}`)
  await act(async () => { b.click() })
  await flush()
}

describe('a Library delete card', () => {
  test('lists every file by its whole name, type and size, a name as plain text, with only Delete and Keep to answer', async () => {
    await show(card())
    const rows = [...host.querySelectorAll('[data-delete-file]')]
    expect(rows.map(r => r.getAttribute('data-delete-file'))).toEqual(FILES.map(f => f.id))
    expect(rows.map(r => r.textContent)).toEqual(['kestrel-price-list-nov.pdfPDF · 1.2 MB', `${MARKUP}CSV · 4 KB`])
    expect(host.querySelector('img')).toBeNull()
    expect(host.querySelector('strong')).toBeNull()
    expect(host.querySelector('ul')!.getAttribute('aria-label')).toBe('Files to delete')
    expect(buttons()).toEqual(['Delete 2 files', 'Keep them'])
    expect(host.querySelector('textarea, input')).toBeNull()
  })

  test('Delete answers the card\'s own Delete, once', async () => {
    const q = card([FILES[0]!])
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: 'Delete', answeredBy: 'm_Owner', answeredAt: instant(2000) })
    await show(q)
    expect(host.querySelector('ul')!.getAttribute('aria-label')).toBe('File to delete')
    expect(buttons()).toEqual(['Delete file', 'Keep it'])
    await press('Delete file')
    expect(fake.answerQuestion.mock.calls).toEqual([[q.id, 'Delete']])
  })

  test('Keep answers the card\'s own Keep', async () => {
    const q = card()
    fake.answerQuestion.mockResolvedValue({ ...q, state: 'answered', answer: 'Keep', answeredBy: 'm_Owner', answeredAt: instant(2000) })
    await show(q)
    await press('Keep them')
    expect(fake.answerQuestion.mock.calls).toEqual([[q.id, 'Keep']])
  })

  // The body on its own: in the full card QuestionCard's own heading focus would mask a body that drops it.
  test('settling with the keyboard on Delete keeps it on the card, not the page', async () => {
    const body = (open: boolean) => createElement(LibraryDeleteBody, { card: { files: FILES }, open, busy: false, onAnswer: () => undefined })
    await act(async () => root.render(body(true)))
    await flush()
    const del = [...host.querySelectorAll('button')].find(b => b.textContent === 'Delete 2 files')!
    del.focus()
    expect(document.activeElement).toBe(del)
    await act(async () => root.render(body(false)))
    await flush()
    const settled = host.querySelector('[data-library-delete]')!
    expect(settled.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(settled)
  })

  test('settling while the keyboard is elsewhere leaves it there', async () => {
    const elsewhere = document.createElement('button')
    elsewhere.textContent = 'Elsewhere'
    document.body.append(elsewhere)
    try {
      const body = (open: boolean) => createElement(LibraryDeleteBody, { card: { files: FILES }, open, busy: false, onAnswer: () => undefined })
      await act(async () => root.render(body(true)))
      await flush()
      elsewhere.focus()
      await act(async () => root.render(body(false)))
      await flush()
      expect(document.activeElement).toBe(elsewhere)
    } finally { elsewhere.remove() }
  })

  test.each(['answered', 'expired', 'closed'] as const)('a card that is %s still lists its files and offers nothing to press', async state => {
    await show(card(FILES, state === 'answered' ? { state, answer: 'Keep', answeredBy: 'm_Owner', answeredAt: instant(2000) } : { state }))
    expect(host.querySelectorAll('[data-delete-file]')).toHaveLength(2)
    expect(buttons().filter(b => /Delete|Keep/.test(b ?? ''))).toEqual([])
  })
  test.each([['Delete', 'You chose to delete these files.'], ['Keep', 'You kept these files.']])("answered %s and folded into its turn's steps, it names every file it was about, with nothing to press", async (answer, outcome) => {
    const q = card(FILES, { state: 'answered', answer, answeredBy: 'm_Owner', answeredAt: instant(2000) })
    fake.folded = q
    await act(async () => root.render(createElement(CardSteps, { cards: [{ id: 'm1', part: { type: 'question', questionId: q.id } } as never] })))
    const step = host.querySelector('[data-fold-card]')!
    expect(step.textContent).toContain('Asked you: Delete these 2 files from the Library?')
    expect([...step.querySelectorAll('[data-delete-file]')].map(r => r.textContent)).toEqual(['kestrel-price-list-nov.pdfPDF · 1.2 MB', `${MARKUP}CSV · 4 KB`])
    expect(step.querySelector('[data-fold-outcome]')!.textContent).toContain(outcome)
    expect(buttons()).toEqual([])
  })
})
