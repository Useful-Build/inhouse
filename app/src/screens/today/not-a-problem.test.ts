// @vitest-environment jsdom
// "Not a problem" from a problem's own window. Ways it could break: it says the card was dismissed before the server
// answers, although the server refused, or after the card was brought back.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { JUST_THIS_ONCE } from '../../../shared/contract/today-reasons'
import { agent } from '../../agent'
import { useUi } from '../../state/store'
import { undoAside } from '../../state/today-visit'
import { WhyWindow } from './NotAProblem'

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(async () => {
  useUi.setState({ toasts: [] })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(WhyWindow, { id: 'oversell', about: { kind: 'oversell', skus: [] }, onBack: () => undefined, onDone: () => undefined })))
})
afterEach(() => { act(() => root.unmount()); host.remove(); document.body.innerHTML = ''; vi.restoreAllMocks() })

const dismiss = () => act(async () => {
  [...document.querySelectorAll('button')].find(b => b.textContent === JUST_THIS_ONCE)!.click()
  await new Promise(resolve => setTimeout(resolve))
})
const texts = () => useUi.getState().toasts.map(t => t.text)

test('a refused dismissal says nothing worked', async () => {
  vi.spyOn(agent, 'setAside').mockRejectedValue(new Error('refused'))
  await dismiss()
  expect(texts()).toEqual([])
})

test('a dismissal the server took says so', async () => {
  vi.spyOn(agent, 'setAside').mockResolvedValue()
  await dismiss()
  expect(texts()).toEqual(['Dismissed for today.'])
})

test('a card brought back before the answer gets no stale message', async () => {
  let answer!: () => void
  vi.spyOn(agent, 'setAside').mockImplementationOnce(() => new Promise<void>(resolve => { answer = resolve })).mockResolvedValue()
  await dismiss()
  await act(async () => { undoAside('oversell'); answer(); await new Promise(resolve => setTimeout(resolve)) })
  expect(texts()).toEqual([])
})
