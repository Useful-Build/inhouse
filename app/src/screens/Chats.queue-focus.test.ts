// @vitest-environment jsdom
// Where the keyboard is after Send now or Remove on a waiting message, over the real app, store and demo agent. The button
// pressed goes with its message, so focus moves on: to the next message's same button, else to the field. Ways it fails:
// focus lands on the pressed message, or on the copy of it that shows until the agent has it, and is lost when that goes.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia
Element.prototype.scrollTo = () => {}
history.replaceState(null, '', '#/chats/new')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const { useUi, openRun } = await import('../state/store')
const { agent } = await import('../agent')
const { TooltipProvider } = await import('@/components/ui/tooltip')
const { default: App } = await import('../App')

const host = document.createElement('div')
document.body.append(host)
const root = createRoot(host)
beforeAll(async () => { await act(async () => root.render(createElement(TooltipProvider, null, createElement(App)))) })
afterEach(() => { vi.restoreAllMocks() })
afterAll(() => { act(() => root.unmount()); host.remove() })

const field = () => host.querySelector<HTMLTextAreaElement>('[data-composer] textarea')
const press = (name: string) => act(async () => {
  const b = host.querySelector<HTMLButtonElement>(`[data-queued] button[aria-label="${name}"]`)!
  b.focus()
  b.click()
})
/** A new task answering, with these messages waiting in it, the agent holding each. */
async function waiting(...texts: string[]) {
  await act(async () => { useUi.getState().newChat() })
  await act(async () => { void useUi.getState().ask('Which orders are stuck over 3 days?') })
  for (const text of texts) await act(async () => { useUi.getState().patch({ chatDraft: text }); useUi.getState().queueMessage() })
  await vi.waitFor(() => expect(openRun(useUi.getState())?.sent.map(q => q.text)).toEqual(texts))
}

test('Send now on the only one: focus is in the field, and stays there', async () => {
  await waiting('Only the outlet')
  await press('Send now: Only the outlet')
  expect(document.activeElement).toBe(field())
  await vi.waitFor(() => expect(host.querySelectorAll('[data-queued]')).toHaveLength(0))
  expect(document.activeElement).toBe(field())
})

test('the same while the server is still taking the old one out of its queue', async () => {
  await waiting('Only the outlet')
  vi.spyOn(agent, 'stop').mockReturnValue(new Promise(() => {}))
  await press('Send now: Only the outlet')
  expect(document.activeElement).toBe(field())
})

test('with another behind it, focus goes to that one\'s Send now', async () => {
  await waiting('Only the outlet', 'By colour')
  await press('Send now: Only the outlet')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Send now: By colour')
})

test('Remove while the server is still taking it out: focus is in the field at once, and stays there when it goes', async () => {
  await waiting('Only the outlet')
  const real = agent.stop.bind(agent)
  let answer!: () => void
  vi.spyOn(agent, 'stop').mockImplementationOnce(async id => { await new Promise<void>(res => { answer = res }); return real(id) })
  await press('Remove queued message: Only the outlet')
  expect(document.activeElement).toBe(field())
  await act(async () => { answer() })
  await vi.waitFor(() => expect(host.querySelectorAll('[data-queued]')).toHaveLength(0))
  expect(document.activeElement).toBe(field())
})

test('the same with another behind it: focus goes to that one\'s Remove', async () => {
  await waiting('Only the outlet', 'By colour')
  vi.spyOn(agent, 'stop').mockReturnValue(new Promise(() => {}))
  await press('Remove queued message: Only the outlet')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Remove queued message: By colour')
})

test('Remove on the only one: focus is in the field', async () => {
  await waiting('Only the outlet')
  await press('Remove queued message: Only the outlet')
  expect(document.activeElement).toBe(field())
})
