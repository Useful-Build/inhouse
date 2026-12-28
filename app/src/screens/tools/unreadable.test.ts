// @vitest-environment jsdom
// The Tools list when the tools connected by address couldn't be read, rendered over the app's real store and the demo's
// real agent (its Tool disconnected scenario is that state). Ways it could break, written first:
//  - the page tells the person to reload with nothing to press, or says nothing at all;
//  - Retry doesn't read the tools again, or can be pressed twice while a read is under way;
//  - a list that was read says it wasn't.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})

const { agent, demo } = await import('../../agent')
const { useUi } = await import('../../state/store')
const { Tools } = await import('../Tools')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
const render = async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Tools))))
}
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = ''; vi.restoreAllMocks() })
beforeEach(() => { store.clear(); demo!.reset(); useUi.setState({ page: 'apps' }) })

const line = () => document.body.querySelector('[data-connections-unreadable]')
const retry = () => [...(line()?.querySelectorAll('button') ?? [])].find(b => b.textContent?.trim() === 'Retry') ?? null

describe('the tools by address that could not be read', () => {
  test('say so with Retry, never Reload; Retry reads the tools again and holds while it does', async () => {
    act(() => demo!.setDemo({ scenario: 'Tool disconnected' }))
    let finish = () => {}
    const read = vi.spyOn(agent, 'retry').mockImplementation(() => new Promise<void>(r => { finish = r }))
    await render()
    expect(line()?.textContent).toContain("Couldn't load your custom tools. Try again in a moment.")
    expect(document.body.textContent).not.toContain('Reload')
    await act(async () => { retry()!.click() })
    expect(read).toHaveBeenCalledWith('tools')
    expect(retry()!.disabled).toBe(true)
    await act(async () => { finish() })
    expect(retry()!.disabled).toBe(false)
  })

  test('a list that was read says nothing of it', async () => {
    act(() => demo!.setDemo({ scenario: 'Normal' }))
    await render()
    expect(line()).toBeNull()
  })
})
