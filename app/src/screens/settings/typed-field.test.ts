// @vitest-environment jsdom
// A typed settings field (the Monthly cap), rendered. Ways it could break, written first:
//  - the server's over-the-limit refusal is wiped by the agent's rollback of the optimistic value: the message, its
//    "Ask to raise it" button or the typed amount goes, so the ask names the old cap;
//  - a refused write still says "Saved";
//  - a saved write, or a change made somewhere else, doesn't show in the field.
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AgentError } from '../../agent/types'
import { REASON, overCeilingText } from '../../../shared/contract/error-codes'
import type { Row } from './content'

const fake = vi.hoisted(() => ({ setSetting: vi.fn(), toast: vi.fn(), openTeam: vi.fn() }))
vi.mock('../../agent', () => ({ agent: { subscribe: () => () => undefined, setSetting: fake.setSetting }, demo: null, now: () => Date.now() }))
vi.mock('../../state/store', () => {
  const state = { showToast: fake.toast, openTeam: fake.openTeam, clearToast: vi.fn(), phone: false }
  return { useUi: Object.assign(<T>(sel: (s: typeof state) => T): T => sel(state), { getState: () => state }) }
})

const { TypedField } = await import('./TypedField')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const CAP: Row = { title: 'Monthly cap', desc: '', kind: 'text', value: '$200', need: 0, key: 'monthlyCap', type: 'money', limit: '$500' }
// The server's ceiling was lowered to $300 after the page read $500, so the field's own check lets $450 through.
const REFUSAL = overCeilingText('$300', true)

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
/** Sets the saved value, as the agent's store does when it applies, confirms or takes back a write. */
let store: (value: string) => void
function Host() {
  const [value, setValue] = useState(CAP.value)
  store = setValue
  return createElement(TypedField, { row: { ...CAP, value }, type: 'money', disabled: false })
}

beforeEach(async () => {
  for (const f of Object.values(fake)) f.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(Host)))
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const input = () => host.querySelector('input')!
const type = (text: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text)
  input().dispatchEvent(new Event('input', { bubbles: true }))
})
const enter = () => input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
const message = () => host.querySelector('p')?.textContent ?? null
const ask = () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Ask to raise it') ?? null
const savedToasts = () => fake.toast.mock.calls.filter(c => c[0] === 'Saved').length

/** The agent's write: applies the value at once, then on the server's refusal takes it back and rejects. */
const refusedWrite = (rejectWith: AgentError) => (key: string, value: string) => {
  expect(key).toBe('monthlyCap')
  store(value)
  return (async () => { await Promise.resolve(); store(CAP.value); throw rejectWith })()
}
const overCeiling = new AgentError('invalid', REFUSAL, { reason: REASON.overCeiling })

describe('the server refuses a cap over the plan limit', () => {
  const expectRefusalKept = () => {
    expect(message()).toContain(REFUSAL)
    expect(input().value).toBe('$450')
    expect(input().getAttribute('aria-invalid')).toBe('true')
    const button = ask()
    expect(button).not.toBeNull()
    act(() => button!.click())
    expect(fake.openTeam).toHaveBeenCalledWith('change', "Please raise our plan's monthly limit. We'd like a cap of $450.")
    expect(savedToasts()).toBe(0)
  }

  test('the rollback and the refusal land in one render: the message, its button and the typed cap stay', async () => {
    fake.setSetting.mockImplementation(refusedWrite(overCeiling))
    await type('$450')
    await act(async () => { enter(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(fake.setSetting).toHaveBeenCalledTimes(1)
    expectRefusalKept()
  })

  test('the optimistic value shows first, then the rollback and the refusal: the ask still names the typed cap', async () => {
    let refuse!: () => void
    fake.setSetting.mockImplementation((_key: string, value: string) => {
      store(value)
      return new Promise<void>((_, reject) => { refuse = () => { store(CAP.value); reject(overCeiling) } })
    })
    await type('$450')
    await act(async () => { enter() })
    expect(input().value).toBe('$450')
    await act(async () => { refuse(); await Promise.resolve(); await Promise.resolve() })
    expectRefusalKept()
  })

  test('leaving the field again after the refusal doesn\'t send the same cap again', async () => {
    fake.setSetting.mockImplementation(refusedWrite(overCeiling))
    await type('$450')
    await act(async () => { enter(); await Promise.resolve(); await Promise.resolve() })
    await act(async () => { input().dispatchEvent(new FocusEvent('focusout', { bubbles: true })); await Promise.resolve() })
    expect(fake.setSetting).toHaveBeenCalledTimes(1)
    expect(message()).toContain(REFUSAL)
  })

  test('a change made somewhere else after the refusal shows, and the refusal goes', async () => {
    fake.setSetting.mockImplementation(refusedWrite(overCeiling))
    await type('$450')
    await act(async () => { enter(); await Promise.resolve(); await Promise.resolve() })
    expect(message()).toContain(REFUSAL)
    await act(async () => store('$275'))
    expect(input().value).toBe('$275')
    expect(message()).toBeNull()
  })

  test('typing again clears the refusal', async () => {
    fake.setSetting.mockImplementation(refusedWrite(overCeiling))
    await type('$450')
    await act(async () => { enter(); await Promise.resolve(); await Promise.resolve() })
    await type('$250')
    expect(message()).toBeNull()
    expect(input().value).toBe('$250')
  })
})

describe('other outcomes', () => {
  test('a saved write says "Saved" once it is saved, and the field shows the saved value', async () => {
    let done!: () => void
    fake.setSetting.mockImplementation((_key: string, value: string) => { store(value); return new Promise<void>(r => { done = r }) })
    await type('450')
    await act(async () => { enter() })
    expect(savedToasts()).toBe(0)
    await act(async () => { done(); await Promise.resolve() })
    expect(savedToasts()).toBe(1)
    expect(input().value).toBe('$450')
    expect(message()).toBeNull()
  })

  test('any other refusal shows the saved value again, with no message and no "Saved"', async () => {
    fake.setSetting.mockImplementation(refusedWrite(new AgentError('unknown', 'Something went wrong.')))
    await type('$450')
    await act(async () => { enter(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve() })
    expect(input().value).toBe('$200')
    expect(message()).toBeNull()
    expect(savedToasts()).toBe(0)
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
    expect(savedToasts()).toBe(0)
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
})
