// @vitest-environment jsdom
// A plain settings field (the agent's sign-off) saves as you type. Way it could break: it says "Saved" although the
// server refused.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { agent } from '../agent'
import { useUi } from '../state/store'
import { PlainField } from './Settings'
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

const type = (text: string) => act(async () => {
  const input = host.querySelector('input')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await vi.advanceTimersByTimeAsync(1000)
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
