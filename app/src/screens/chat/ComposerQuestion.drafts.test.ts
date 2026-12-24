// @vitest-environment jsdom
// Own words sent as an answer, with the app's real store and its drafts per task. Ways it could fail, written first:
//  - the person opens another task before the answer lands, and that task's draft is cleared;
//  - the answer already sent stays behind as a draft in the task it answered, to be sent twice;
//  - words written there since are cleared with it.
import { act, createElement, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Question } from '../../agent/types'
import type { QuestionControl } from './ComposerQuestion'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))

const { agent, demo } = await import('../../agent')
const { useUi } = await import('../../state/store')
const { ComposerQuestion } = await import('./ComposerQuestion')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
const [A, B] = ['c_AAAAAAAAAAAAAAAAAAAAAA', 'c_BBBBBBBBBBBBBBBBBBBBBB'] as const
let n = 0
let q: Question
let land: (v: Question) => void
let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const control = createRef<QuestionControl>()
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
const mount = (chatId: string) => act(async () => root.render(createElement(ComposerQuestion, {
  key: chatId, chatId, draft: useUi.getState().chatDraft, control, onAsking: () => {}, toField: () => {},
})))

beforeEach(async () => {
  store.clear()
  demo!.reset()
  q = {
    id: `q_${String(++n).padStart(22, 'D')}`, state: 'open', question: 'Which SKUs?', options: ['All', 'Some'], chatId: A,
    askedAt: instant(1000), expiresAt: instant(9000), answer: null, answeredBy: null, answeredAt: null,
  }
  vi.spyOn(agent, 'questions').mockResolvedValue([q])
  vi.spyOn(agent, 'answerQuestion').mockReturnValue(new Promise<Question>(r => { land = r }))
  useUi.setState({ page: 'chats', chatList: false, chatId: A, fresh: false, questionSteps: {} })
  // After the move: opening a composer loads its own draft.
  useUi.setState({ chatDraft: 'The ones under 5', atts: [], drafts: { [B]: { text: 'Half a thought', atts: [] } } })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await mount(A)
  await flush()
  act(() => control.current!.send(useUi.getState().chatDraft))
  expect(agent.answerQuestion).toHaveBeenCalledWith(q.id, { text: 'The ones under 5' })
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks() })
const answered = async () => { await act(async () => land({ ...q, state: 'answered', answer: 'The ones under 5' })); await flush() }
const openB = async () => {
  act(() => useUi.getState().openChat(B))
  await mount(B)
  expect(useUi.getState().chatDraft).toBe('Half a thought')
}

test('the task still open: the field empties', async () => {
  await answered()
  expect(useUi.getState().chatDraft).toBe('')
})

test("another task opened before the answer lands keeps its draft, and the words sent aren't left as one", async () => {
  await openB()
  expect(useUi.getState().drafts[A]?.text).toBe('The ones under 5')
  await answered()
  expect(useUi.getState().chatDraft).toBe('Half a thought')
  expect(useUi.getState().drafts[A]).toBeUndefined()
})

test('other words left in the task the answer came from stay', async () => {
  act(() => useUi.setState({ chatDraft: 'And something new' }))
  await openB()
  await answered()
  expect(useUi.getState().drafts[A]?.text).toBe('And something new')
})
