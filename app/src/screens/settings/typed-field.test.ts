// @vitest-environment jsdom
// A typed settings field (the Monthly cap), rendered. Ways it could break, written first:
//  - a refused write still says "Saved", or the agent's rollback wipes what was typed since;
//  - a saved write, or a change made somewhere else, doesn't show in the field.
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AgentError } from '../../agent/types'
import type { Row } from './content'
import { dropSaved, useSaved } from './saved'

const fake = vi.hoisted(() => ({ setSetting: vi.fn(), toast: vi.fn() }))
vi.mock('../../agent', () => ({ agent: { subscribe: () => () => undefined, setSetting: fake.setSetting }, demo: null, now: () => Date.now() }))
vi.mock('../../state/store', () => {
  const state = { showToast: fake.toast, clearToast: vi.fn(), phone: false }
  return { useUi: Object.assign(<T>(sel: (s: typeof state) => T): T => sel(state), { getState: () => state }) }
})

const { TypedField } = await import('./TypedField')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const CAP: Row = { title: 'Monthly cap', desc: '', kind: 'text', value: '$200', key: 'monthlyCap', type: 'money' }

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
/** Sets the saved value, as the agent's store does when it applies, confirms or takes back a write. */
let store: (value: string) => void
function Host() {
  const [value, setValue] = useState(CAP.value)
  store = setValue
  return createElement('div', { 'data-saved': useSaved(CAP.key) }, createElement(TypedField, { row: { ...CAP, value }, type: 'money', disabled: false }))
}

beforeEach(async () => {
  for (const f of Object.values(fake)) f.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(Host)))
})
afterEach(() => { act(() => root.unmount()); host.remove(); dropSaved() })

const input = () => host.querySelector('input')!
const type = (text: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text)
  input().dispatchEvent(new Event('input', { bubbles: true }))
})
const enter = () => input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
const message = () => host.querySelector('p')?.textContent ?? null
/** Whether the row says "Saved" beside the field now. */
const saysSaved = () => host.querySelector('[data-saved=true]') !== null

/** The agent's write: applies the value at once, then on the server's refusal takes it back and rejects. */
const refusedWrite = (rejectWith: AgentError) => (key: string, value: string) => {
  expect(key).toBe('monthlyCap')
  store(value)
  return (async () => { await Promise.resolve(); store(CAP.value); throw rejectWith })()
}
describe('other outcomes', () => {
  test('passing through a field nobody has set says nothing is wrong; clearing one that is set does', async () => {
    const leave = () => act(async () => { input().focus(); input().blur() })
    await act(async () => { store('') })
    await leave()
    expect(message()).toBeNull()
    await act(async () => { store('$200') })
    await type('')
    await leave()
    expect(message()).not.toBeNull()
    expect(fake.setSetting).not.toHaveBeenCalled()
  })

  test('a saved write says "Saved" once it is saved, and the field shows the saved value', async () => {
    let done!: () => void
    fake.setSetting.mockImplementation((_key: string, value: string) => { store(value); return new Promise<void>(r => { done = r }) })
    await type('450')
    await act(async () => { enter() })
    expect(saysSaved()).toBe(false)
    await act(async () => { done(); await Promise.resolve() })
    expect(saysSaved()).toBe(true)
    expect(input().value).toBe('$450')
    expect(message()).toBeNull()
  })

  test('any other refusal shows the saved value again, with no message and no "Saved"', async () => {
    fake.setSetting.mockImplementation(refusedWrite(new AgentError('unknown', 'Something went wrong.')))
    await type('$450')
    await act(async () => { enter(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(input().value).toBe('$200')
    expect(message()).toBeNull()
    expect(saysSaved()).toBe(false)
  })

  // Typed over a write on its way: the agent's put-in and take-back of its own value must not wipe what was typed since.
  const typedOverFailingWrite = async (land: (fail: () => void, rollback: () => void) => Promise<void>) => {
    let fail!: () => void
    fake.setSetting.mockImplementation((_key: string, value: string) => {
      store(value)
      return new Promise<void>((_, reject) => { fail = () => reject(new AgentError('unknown', 'Something went wrong.')) })
    })
    await type('$450')
    await act(async () => { enter() })
    await type('$4505')
    await land(() => fail(), () => store(CAP.value))
    expect(input().value).toBe('$4505')
    expect(saysSaved()).toBe(false)
  }

  test('typing over a write that then fails: the rollback and the end of the write in one render keep the typed text', async () => {
    await typedOverFailingWrite(async (fail, rollback) => { await act(async () => { rollback(); fail(); await Promise.resolve(); await Promise.resolve() }) })
  })

  test('typing over a write that then fails: the rollback in its own render, then the failure, keep the typed text', async () => {
    await typedOverFailingWrite(async (fail, rollback) => {
      await act(async () => rollback())
      await act(async () => { fail(); await Promise.resolve(); await Promise.resolve() })
    })
    // The take-back is spent: a change from outside (Reset demo, another tab) to the written or the old value shows.
    await act(async () => store('$450'))
    expect(input().value, 'a later outside change to the written value shows').toBe('$450')
  })

  test('a change made somewhere else shows in the field', async () => {
    await act(async () => store('$275'))
    expect(input().value).toBe('$275')
  })

  test('a value that checks out badly says why under the field, and nothing is sent', async () => {
    await type('lots')
    await act(async () => { enter() })
    expect(message()).toBe('Enter an amount above $0, like $300.')
    expect([fake.setSetting.mock.calls.length, saysSaved()]).toEqual([0, false])
  })
})
