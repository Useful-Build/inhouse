// @vitest-environment jsdom
// The Settings page, and Memory's Forget, over the app's real store and the demo's real agent, with writes held or answered as the server answers
// them. Ways it could fail, written first:
//  - a name's trailing space goes as its last word is deleted, so the next word joins the one before ("DanaLee");
//  - a name changed somewhere else doesn't show in the field;
//  - "Saved" follows the person to another page, or the page's own switch says it before the server took it;
//  - picking which websites may open opens them wider on the way than what was picked, or loses a second pick made while the
//    first is saving;
//  - the default model is offered as its own replacement, or an image model's pick is saved as a task model's;
//  - the notice for a default another Admin moved first names the mode as it is stored ("Max");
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
const { AgentError } = await import('../../agent/types')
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

/** Picks a round choice by its name. */
const pick = (name: string) => act(async () => { [...document.body.querySelectorAll<HTMLElement>('[role=radio]')].find(r => r.closest('label')?.textContent?.includes(name) || r.getAttribute('aria-label') === name)!.click() })
const picked = () => [...document.body.querySelectorAll<HTMLElement>('[role=radio][aria-checked=true]')].map(r => r.closest('label')?.textContent ?? r.getAttribute('aria-label'))

test('None picked while a wider choice is still saving is what stays', async () => {
  await agent.setSetting('t:webfetch_mode', 'list')
  await agent.setToggle('t:webfetch_on', false)
  const set = agent.setSetting.bind(agent)
  let answer!: () => void
  vi.spyOn(agent, 'setSetting').mockImplementation((k, v) => new Promise<void>((ok, no) => { answer = () => { set(k, v).then(ok, no) } }))
  await open('team-web')
  await pick('Any public website')
  expect(picked().join()).toContain('Any public website')
  await pick('None')
  expect(picked().join()).toContain('None')
  await act(async () => { answer() })
  await act(async () => { await vi.dynamicImportSettled() })
  expect(agent.getSnapshot().toggles['t:webfetch_on']).toBe(false)
  expect(picked().join()).toContain('None')
})

/** A button by its name: what it is called, else its words. */
const button = (name: string) => [...document.body.querySelectorAll('button')].find(b => (b.ariaLabel ?? b.textContent) === name)
const press = (name: string) => act(async () => { button(name)!.click() })
const card = (title: string) => host.querySelector<HTMLElement>(`[data-model][data-setting="${title}"]`)!
/** The mode whose card says it's the default, and where the ring is. */
const defaultMode = () => [[...host.querySelectorAll('[aria-label="Task models"] [aria-pressed=true]')].map(b => b.ariaLabel), host.querySelector('[data-default-ring]')?.getAttribute('data-default-ring')]
const line = () => host.querySelector('[data-settings-group="Task Models"] p')!
/** A write that lost to another Admin's, which left the record as `current`. */
const stale = (current: Record<string, unknown>) => vi.spyOn(agent, 'setSetting').mockRejectedValueOnce(new AgentError('conflict', 'Someone changed this.', { current }))
const toasts = () => useUi.getState().toasts.map(t => t.text)

test('turning the default model off offers only the others to take over, also when the page draws again under the question', async () => {
  await open('team-modes')
  await flip('Smart')
  const offered = () => [...document.body.querySelectorAll('[role=radiogroup][aria-label="New default"] [role=radio]')].map(r => r.textContent)
  const others = [expect.stringMatching(/^Fast.*Quick questions/), expect.stringMatching(/^Expert.*Hard problems/)]
  expect(offered()).toEqual(others)
  expect(picked()).toEqual(['Fast'])
  await act(async () => { await agent.setSetting('b:name', 'Fernhill') })
  expect(offered()).toEqual(others)
  await pick('Expert')
  await press('Turn it off')
  await act(async () => { await vi.dynamicImportSettled() })
  expect(defaultMode()).toEqual([['Make default: Expert'], '2'])
  expect(host.querySelector('[role=switch][aria-label="Smart"]')!.getAttribute('aria-checked')).toBe('false')
  expect(agent.getSnapshot().settings).toMatchObject({ 'g:mode': 'Max', 'tm:opus:on': 'off' })
})

test("the modes' cards: the message box's order, Make default moves the ring and the line over them, and a mode that's off says nobody can pick it", async () => {
  await open('team-modes')
  expect([...host.querySelectorAll('[aria-label="Task models"] h3')].map(h => h.textContent)).toEqual(['Fast', 'Smart', 'Expert'])
  expect(defaultMode()).toEqual([['Make default: Smart'], '1'])
  expect(line().textContent).toBe('New tasks start on Smart. Anyone can pick another in the message box.')
  expect(line().querySelector('strong')!.textContent).toBe('Smart')
  button('Make default: Expert')!.focus()
  await press('Make default: Expert')
  expect(agent.getSnapshot().settings['g:mode']).toBe('Max')
  expect(defaultMode()).toEqual([['Make default: Expert'], '2'])
  expect(card('Expert').textContent).toContain('Default')
  expect(line().textContent).toContain('New tasks start on Expert.')
  // The same button, so the keyboard keeps its place; pressed again it changes nothing.
  expect(document.activeElement).toBe(button('Make default: Expert'))
  const save = vi.spyOn(agent, 'setSetting')
  await press('Make default: Expert')
  expect(save).not.toHaveBeenCalled()

  await flip('Fast')
  expect(card('Fast').textContent).toContain('Off. Nobody can pick it.')
  expect([...card('Fast').querySelectorAll('button')].map(b => b.ariaLabel)).toEqual(['Fast'])
  expect(card('Fast').querySelector('[data-mode-face]')!.hasAttribute('data-off')).toBe(true)
  // With one mode left there is no other to pick, and its switch stays.
  await flip('Smart')
  expect(line().textContent).toBe('New tasks start on Expert.')
  await flip('Expert')
  expect(host.querySelector('[role=switch][aria-label="Expert"]')!.getAttribute('aria-checked')).toBe('true')
})

test("a mode's menu saves its model and how hard it thinks, and stays open for both", async () => {
  await open('team-modes')
  const trigger = () => card('Smart').querySelector<HTMLElement>('[aria-haspopup=menu]')!
  expect(trigger().ariaLabel).toBe('Model and thinking for Smart: Opus 5.6 Medium')
  // What's shown reads as its name does, the space included.
  expect(trigger().textContent).toContain('Opus 5.6 Medium')
  await act(async () => { trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  const items = (group: string) => [...document.body.querySelectorAll<HTMLElement>(`[role=menu] [role=group][aria-label="${group}"] [role=menuitemradio]`)]
  expect(items('Model').map(i => [i.textContent, i.ariaChecked ?? i.getAttribute('aria-checked')])).toEqual([[expect.stringContaining('Fable 5.2'), 'false'], [expect.stringContaining('Opus 5.6'), 'true'], [expect.stringContaining('Sonnet 5.6'), 'false']])
  expect(items('Thinking').map(i => i.getAttribute('aria-label'))).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Highest'])
  const bars = () => items('Thinking').filter(i => i.querySelector('[data-bar=on]')).length
  expect(bars()).toBe(2)
  await act(async () => { items('Model')[2]!.click() })
  await act(async () => { items('Thinking')[3]!.click() })
  expect(agent.getSnapshot().settings).toMatchObject({ 'tm:opus:model': 'sonnet', 'tm:opus:effort': 'Extra high' })
  expect(bars()).toBe(4)
  expect(trigger().ariaLabel).toBe('Model and thinking for Smart: Sonnet 5.6 Extra high')
  // Left and right walk the bars.
  items('Thinking')[3]!.focus()
  await act(async () => { items('Thinking')[3]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
  expect(document.activeElement).toBe(items('Thinking')[4])
})

test("when another Admin moved the default first, the notice says the mode's shown name, whichever way it was being changed", async () => {
  const told = "Someone changed this. It's now Expert."
  // Expert is off here: the other Admin turned it on and made it the default in between.
  await agent.setSetting('tm:fable:on', 'off')
  await open('team-modes')
  stale({ key: 'g:mode', value: 'Max', rev: 3 })
  await press('Make default: Fast')
  expect(toasts()).toContain(told)
  act(() => useUi.setState({ toasts: [] }))
  const save = stale({ key: 'g:mode', value: 'Max', rev: 4 })
  await flip('Smart')
  await press('Turn it off')
  expect(toasts()).toEqual([told])
  expect(save.mock.calls.map(c => c[0]), 'nothing is turned off when the default did not move').not.toContain('tm:opus:on')
  // An image model's is its name too, never its key.
  act(() => useUi.setState({ toasts: [] }))
  stale({ key: 'im:default', value: 'gpt', rev: 2 })
  await press('Make default: Muse Image 2.0')
  expect(toasts()).toEqual(["Someone changed this. It's now GPT Image 2.6 Flare."])
})

test('an image model: the default moves by its button, a quality shows its price, and turning the default off asks for the next one', async () => {
  await open('team-modes')
  const saved = () => Object.fromEntries(Object.entries(agent.getSnapshot().settings).filter(([k]) => k.startsWith('im:') || k === 'g:mode'))
  const was = saved()['g:mode']
  const price = (id: string) => host.querySelector(`[data-model="${id}"] [data-price]`)!.textContent
  const isDefault = () => [...host.querySelectorAll('[data-settings-group="Image Models"] [data-model]')].filter(r => r.querySelector('[data-slot=badge]')?.textContent === 'Default').map(r => r.getAttribute('data-model'))
  expect(isDefault()).toEqual(['flux'])
  button('Make default: Muse Image 2.0')!.focus()
  await press('Make default: Muse Image 2.0')
  expect(saved()).toMatchObject({ 'im:default': 'muse' })
  expect(isDefault()).toEqual(['muse'])
  // Its button is gone with the press: the keyboard stays in the row.
  expect(document.activeElement).toBe(host.querySelector('[role=switch][aria-label="Muse Image 2.0"]'))
  await press('Make default: FLUX 3.1')
  expect(saved()).toMatchObject({ 'im:default': 'flux' })
  expect(price('nano')).toBe('$0.04')
  // The quality's button says its price too. A model that's off shows its own dimmed: an Admin needs it before turning it on.
  const quality = () => host.querySelector('[data-model=nano] [role=combobox]')!.getAttribute('aria-label')
  expect(quality()).toBe('Quality for Nano Banana 3: 1K $0.04')
  const dimmed = () => host.querySelector('[data-model=vector] [data-price]')!.classList.contains('text-foreground-3')
  expect([price('vector'), dimmed()]).toEqual(['$0.08', true])
  await flip('Recraft V4.1 Vector')
  expect([price('vector'), dimmed()]).toEqual(['$0.08', false])
  await flip('Recraft V4.1 Vector')
  await act(async () => { await agent.setSetting('im:nano:quality', '4K') })
  expect(price('nano')).toBe('$0.12')
  expect(quality()).toBe('Quality for Nano Banana 3: 4K $0.12')
  await flip('FLUX 3.1')
  expect(document.body.textContent).toContain("It's the default. Choose the one that takes over.")
  await pick('Nano Banana 3')
  await press('Turn it off')
  await act(async () => { await vi.dynamicImportSettled() })
  expect(saved()).toMatchObject({ 'im:default': 'nano', 'im:flux:on': 'off' })
  expect(button('Make default: FLUX 3.1')).toBeUndefined()
  expect(saved()['g:mode']).toBe(was)
  // The last one on can't go: its switch says why instead.
  for (const name of ['Muse Image 2.0', 'GPT Image 2.6 Flare', 'GPT Image 2.6 Sunburst', 'GPT Image 2.5 Sunburst']) await flip(name)
  await flip('Nano Banana 3')
  expect(host.querySelector('[role=switch][aria-label="Nano Banana 3"]')!.getAttribute('aria-checked')).toBe('true')
  expect(document.body.querySelector('[role=radiogroup][aria-label="New default"]')).toBeNull()
})

test('picking which websites may open saves how far first, then switches it on; None only switches it off', async () => {
  await agent.setSetting('t:webfetch_mode', 'open')
  await agent.setToggle('t:webfetch_on', false)
  const saves: unknown[][] = []
  const [set, toggle] = [agent.setSetting.bind(agent), agent.setToggle.bind(agent)]
  vi.spyOn(agent, 'setSetting').mockImplementation((k, v) => { saves.push([k, v]); return set(k, v) })
  vi.spyOn(agent, 'setToggle').mockImplementation((k, v) => { saves.push([k, v]); return toggle(k, v) })
  await open('team-web')
  await pick('Only websites you list')
  expect(saves).toEqual([['t:webfetch_mode', 'list'], ['t:webfetch_on', true]])
  await pick('None')
  expect(saves.slice(2)).toEqual([['t:webfetch_on', false]])
})

test('Forget says so only once it is saved, and not at all when it is refused', async () => {
  const forgotten = () => toasts().filter(t => t.startsWith('Forgotten'))
  let settle!: { ok: () => void; no: (e: Error) => void }
  vi.spyOn(agent, 'forgetMemory').mockImplementation(() => new Promise<void>((ok, no) => { settle = { ok, no } }))
  await open('you-general', Memory)
  const forget = () => act(async () => { [...host.querySelectorAll('button')].find(b => b.ariaLabel?.startsWith('Forget: '))!.click() })
  await forget()
  expect(forgotten()).toEqual([])
  await act(async () => settle.no(new Error('refused')))
  expect(forgotten()).toEqual([])
  await forget()
  await act(async () => settle.ok())
  expect(forgotten()).toEqual(["Forgotten. Inhouse won't use this any more."])
})
