// @vitest-environment jsdom
// A plain settings field (the agent's sign-off) saves as you type. Ways it could break: it says "Saved" although the
// server refused, while a newer keystroke is unanswered, or on the page the person left for.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { agent } from '../agent'
import { useUi } from '../state/store'
import { PlainField, Settings } from './Settings'
import type { Row } from './settings/content'

vi.hoisted(() => { window.matchMedia = (() => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia })

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const SIGN_OFF: Row = { title: 'Sign-off', desc: '', kind: 'text', value: 'Thanks', need: 0, key: 'signOff' }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(async () => {
  useUi.setState({ toasts: [] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(PlainField, { row: SIGN_OFF, disabled: false })))
  vi.useFakeTimers()
})
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks() })

const type = (text: string, wait = 1000) => act(async () => {
  const input = host.querySelector('input')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await vi.advanceTimersByTimeAsync(wait)
})
const texts = () => useUi.getState().toasts.map(t => t.text)

test('a refused save never says "Saved"', async () => {
  vi.spyOn(agent, 'setSetting').mockRejectedValue(new Error('refused'))
  await type('Cheers')
  expect(texts()).toEqual([])
})

test('a save the server took says "Saved"', async () => {
  vi.spyOn(agent, 'setSetting').mockResolvedValue()
  await type('Cheers')
  expect(texts()).toEqual(['Saved'])
})

test('an accepted keystroke followed by a refused one says nothing', async () => {
  vi.spyOn(agent, 'setSetting').mockResolvedValueOnce().mockRejectedValue(new Error('refused'))
  await type('Cheers', 100)
  await type('Cheers!')
  expect(texts()).toEqual([])
})

test('no "Saved" while a newer keystroke is unanswered', async () => {
  let answer!: () => void
  vi.spyOn(agent, 'setSetting').mockResolvedValueOnce().mockImplementation(() => new Promise<void>(resolve => { answer = resolve }))
  await type('Cheers', 100)
  await type('Cheers!')
  expect(texts()).toEqual([])
  await act(async () => { answer(); await vi.advanceTimersByTimeAsync(1000) })
  expect(texts()).toEqual(['Saved'])
})

test('leaving Settings before the answer brings no "Saved" after', async () => {
  let answer!: () => void
  vi.spyOn(agent, 'setSetting').mockImplementation(() => new Promise<void>(resolve => { answer = resolve }))
  const page = document.createElement('div')
  const settings = createRoot(page)
  await act(async () => settings.render(createElement(Settings)))
  await type('Cheers')
  act(() => settings.unmount())
  await act(async () => { answer(); await vi.advanceTimersByTimeAsync(1000) })
  expect(texts()).toEqual([])
})
