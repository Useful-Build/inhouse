// @vitest-environment jsdom
// The website list's Undo after a Remove, rendered. Ways it could break, written first:
//  - Undo does nothing, and says nothing, while a save is still under way (the person taps again and again);
//  - Undo does nothing, and says nothing, when the host is already back on the list (another tab added it);
//  - Undo that can go ahead stops putting the host back.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const fake = vi.hoisted(() => ({ setSetting: vi.fn(), getSnapshot: vi.fn(), toast: vi.fn() }))
vi.mock('../../agent', () => ({ agent: { setSetting: fake.setSetting, getSnapshot: fake.getSnapshot }, demo: null, now: () => Date.now() }))
vi.mock('../../state/store', () => {
  const state = { showToast: fake.toast, openTeam: vi.fn(), clearToast: vi.fn(), phone: false }
  return { useUi: Object.assign(<T>(sel: (s: typeof state) => T): T => sel(state), { getState: () => state }) }
})

const { WebsiteList } = await import('./WebsiteList')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  for (const f of Object.values(fake)) f.mockReset()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
})
afterEach(() => { act(() => root.unmount()); host.remove() })

const mount = (saved: string) => act(async () => root.render(createElement(WebsiteList, { saved, editable: true, open: false })))
/** Removes a.com (the write resolves), and returns the Undo the toast offers. */
async function removeA(): Promise<() => void> {
  await mount('a.com\nb.com')
  fake.setSetting.mockResolvedValue(undefined)
  const remove = [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Remove a.com')!
  await act(async () => { remove.click(); await Promise.resolve(); await Promise.resolve() })
  const call = fake.toast.mock.calls.find(c => c[0] === 'Removed a.com')
  expect(call, 'Removed a.com is told with an Undo').toBeTruthy()
  fake.toast.mockClear()
  fake.setSetting.mockClear()
  return call![1].undo
}
const told = () => fake.toast.mock.calls.map(c => c[0])

test('Undo with the host back on the list says so and writes nothing', async () => {
  const undo = await removeA()
  fake.getSnapshot.mockReturnValue({ settings: { 't:webfetch': 'a.com\nb.com' } })
  await act(async () => { undo(); await Promise.resolve() })
  expect(told()).toEqual(['a.com is already on the list.'])
  expect(fake.setSetting).not.toHaveBeenCalled()
})

test('Undo while a save is under way says to try again and writes nothing', async () => {
  const undo = await removeA()
  fake.getSnapshot.mockReturnValue({ settings: { 't:webfetch': 'b.com' } })
  let done!: () => void
  fake.setSetting.mockImplementation(() => new Promise<void>(r => { done = r }))
  // A second Remove, still saving.
  const removeB = [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === 'Remove b.com')
  expect(removeB, 'b.com can still be removed').toBeTruthy()
  await act(async () => { removeB!.click(); await Promise.resolve() })
  fake.setSetting.mockClear()
  await act(async () => { undo(); await Promise.resolve() })
  expect(told()).toEqual(['Still saving. Try Undo again in a moment.'])
  // The tapped Undo is gone, so the note carries one: it puts the host back once the save is done.
  const again = fake.toast.mock.calls[0][1].undo
  expect(again).toBeTypeOf('function')
  expect(fake.setSetting).not.toHaveBeenCalled()
  await act(async () => { done(); await Promise.resolve(); await Promise.resolve() })
  fake.setSetting.mockResolvedValue(undefined)
  await act(async () => { again(); await Promise.resolve() })
  expect(fake.setSetting).toHaveBeenCalledWith('t:webfetch', 'b.com\na.com')
})

test('Undo with nothing in the way puts the host back, onto the list as saved now', async () => {
  const undo = await removeA()
  fake.getSnapshot.mockReturnValue({ settings: { 't:webfetch': 'b.com' } })
  await act(async () => { undo(); await Promise.resolve() })
  expect(fake.setSetting).toHaveBeenCalledWith('t:webfetch', 'b.com\na.com')
  expect(told()).toEqual([])
})
