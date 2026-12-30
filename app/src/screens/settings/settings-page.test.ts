// @vitest-environment jsdom
// The Settings page, and Memory's Forget, over the app's real store and the demo's real agent, with writes held or answered as the server answers
// them. Ways it could fail, written first:
//  - a name's trailing space goes as its last word is deleted, so the next word joins the one before ("DanaLee");
//  - a name changed somewhere else doesn't show in the field;
//  - "Saved" follows the person to another page, or the page's own switch says it before the server took it;
//  - picking which websites may open opens them wider on the way than what was picked;
//  - Forget says "Forgotten" before the write is saved, or after it was refused.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent, demo } = await import('../../agent')
const { useUi } = await import('../../state/store')
const { Settings } = await import('../Settings')
const { Memory } = await import('../Memory')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
beforeEach(() => { store.clear(); demo!.reset() })
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); vi.restoreAllMocks() })
const open = async (setTab: string, Screen = Settings) => {
  useUi.setState({ page: 'settings', phone: false, setTab, toasts: [] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Screen))))
}

test("a name keeps the space its last word leaves behind, and still takes a change made elsewhere", async () => {
  const save = agent.setSetting.bind(agent)
  // Text is kept trimmed, as the server keeps it.
  const saved = vi.spyOn(agent, 'setSetting').mockImplementation((key, value) => save(key, typeof value === 'string' ? value.trim() : value))
  await act(async () => { await save('g:name', 'Dana K') })
  await open('you-general')
  const input = () => [...host.querySelectorAll('input')].find(i => i.value.startsWith('Dana') || i.value.startsWith('Ada'))!
  const type = (text: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
  await type('Dana ')
  expect(input().value).toBe('Dana ')
  await type(`${input().value}Lee`)
  expect(saved).not.toHaveBeenCalled()
  await act(async () => { input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(saved).toHaveBeenLastCalledWith('g:name', 'Dana Lee')
  await act(async () => { await save('g:name', 'Ada Park') })
  expect(input().value).toBe('Ada Park')
})

/** The page's one status line: what a screen reader hears. */
const status = () => host.querySelector('[data-settings-content] [role=status].sr-only')!.textContent
const flip = (name: string) => act(async () => { host.querySelector<HTMLElement>(`[role=switch][aria-label="${name}"]`)!.click() })

test('a switch says "Saved" once the server took it, and not on the page the person left for', async () => {
  const answers: (() => void)[] = []
  vi.spyOn(agent, 'setToggle').mockImplementation(() => new Promise<void>(ok => { answers.push(ok) }))
  await open('team-web')
  await flip('Search the web')
  expect(status()).toBe('')
  await act(async () => answers[0]!())
  expect(status()).toBe('Saved')
  await flip('Search the web')
  await act(async () => useUi.getState().openSettings('team-general'))
  expect(status()).toBe('')
  await act(async () => answers[1]!())
  expect(status()).toBe('')
})

test('picking which websites may open saves how far first, then switches it on; None only switches it off', async () => {
  await agent.setSetting('t:webfetch_mode', 'open')
  await agent.setToggle('t:webfetch_on', false)
  const saves: unknown[][] = []
  const [set, toggle] = [agent.setSetting.bind(agent), agent.setToggle.bind(agent)]
  vi.spyOn(agent, 'setSetting').mockImplementation((k, v) => { saves.push([k, v]); return set(k, v) })
  vi.spyOn(agent, 'setToggle').mockImplementation((k, v) => { saves.push([k, v]); return toggle(k, v) })
  await open('team-web')
  const pick = (name: string) => act(async () => { [...host.querySelectorAll<HTMLElement>('[role=radio]')].find(r => r.closest('label')?.textContent?.includes(name) || r.getAttribute('aria-label') === name)!.click() })
  await pick('Only websites you list')
  expect(saves).toEqual([['t:webfetch_mode', 'list'], ['t:webfetch_on', true]])
  await pick('None')
  expect(saves.slice(2)).toEqual([['t:webfetch_on', false]])
})

test('Forget says so only once it is saved, and not at all when it is refused', async () => {
  const toasts = () => useUi.getState().toasts.map(t => t.text).filter(t => t.startsWith('Forgotten'))
  let settle!: { ok: () => void; no: (e: Error) => void }
  vi.spyOn(agent, 'forgetMemory').mockImplementation(() => new Promise<void>((ok, no) => { settle = { ok, no } }))
  await open('you-general', Memory)
  const forget = () => act(async () => { [...host.querySelectorAll('button')].find(b => b.ariaLabel?.startsWith('Forget: '))!.click() })
  await forget()
  expect(toasts()).toEqual([])
  await act(async () => settle.no(new Error('refused')))
  expect(toasts()).toEqual([])
  await forget()
  await act(async () => settle.ok())
  expect(toasts()).toEqual(["Forgotten. Inhouse won't use this any more."])
})
