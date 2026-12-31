// @vitest-environment jsdom
// The brand's logo on General and in Settings' menu, over the app's real store and the demo's real agent. Ways it could
// fail, written first:
//  - the menu keeps the letter once there is a logo, or shows a broken picture when the logo doesn't load, and then never
//    tries the next one;
//  - a file that can't be used (an SVG, a huge one, no image at all) is sent, or refused without a word beside the button;
//  - a wide logo is cropped or stretched to a square on its way up;
//  - a refused save leaves the new logo on screen, or says "Saved";
//  - Remove is offered with nothing to remove, or drops the keyboard's place;
//  - a Member, or a phone, gets the buttons.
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
Element.prototype.scrollIntoView = () => undefined

const { agent, demo } = await import('../../agent')
const { AgentError } = await import('../../agent/types')
const { useUi } = await import('../../state/store')
const { Settings } = await import('../Settings')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const LOGO = 'data:image/png;base64,AAAA'
let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
/** The size of each canvas a logo was drawn on. */
let drawn: number[][]
beforeEach(() => {
  store.clear(); demo!.reset(); drawn = []
  // jsdom decodes and draws nothing: a readable file is 800 by 200 here.
  vi.stubGlobal('createImageBitmap', async (f: File) => { if (f.name === 'broken.png') throw new Error('no image'); return { width: 800, height: 200, close: () => {} } })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({ drawImage: (_: unknown, ...at: number[]) => { drawn.push(at) } })) as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(LOGO)
})
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); vi.restoreAllMocks() })

const open = async (over: { phone?: boolean } = {}) => {
  useUi.setState({ page: 'settings', phone: false, setMenu: false, setTab: 'team-general', toasts: [], ...over })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Settings))))
}
const row = () => host.querySelector('[data-setting="Logo"]')!
const tiles = () => [...host.querySelectorAll('[data-brand-tile]')].map(t => t.querySelector('img')?.getAttribute('src') ?? t.textContent)
const buttons = () => [...row().querySelectorAll('button')].map(b => b.textContent)
const press = (name: string) => act(async () => { [...row().querySelectorAll('button')].find(b => b.textContent === name)!.click() })
const said = () => row().querySelector('[role=alert]')!.textContent
const status = () => host.querySelector('[data-settings-content] [role=status].sr-only')!.textContent
const pick = async (file: File) => {
  const input = row().querySelector<HTMLInputElement>('input[type=file]')!
  Object.defineProperty(input, 'files', { value: [file], configurable: true })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
}
const png = (name = 'logo.png') => new File(['x'], name, { type: 'image/png' })

test('a letter until there is a logo; the upload shows in the row and the menu, whole; Remove brings the letter back', async () => {
  await open()
  expect(tiles()).toEqual(['N', 'N'])
  expect(buttons()).toEqual(['Upload logo'])
  await pick(png())
  expect(drawn).toEqual([[0, 0, 256, 64]])
  expect(tiles()).toEqual([LOGO, LOGO])
  expect(buttons()).toEqual(['Change logo', 'Remove'])
  expect(status()).toBe('Saved')
  await press('Remove')
  expect(tiles()).toEqual(['N', 'N'])
  expect(buttons()).toEqual(['Upload logo'])
  expect(document.activeElement?.textContent).toBe('Upload logo')
})

test('a logo that does not load gives way to the letter, and the next one is tried', async () => {
  await agent.setBrandLogo('data:image/png;base64,BBBB')
  await open()
  for (const img of host.querySelectorAll('[data-brand-tile] img')) await act(async () => { img.dispatchEvent(new Event('error')) })
  expect(tiles()).toEqual(['N', 'N'])
  expect(buttons()).toEqual(['Change logo', 'Remove'])
  await act(async () => { await agent.setBrandLogo(LOGO) })
  expect(tiles()).toEqual([LOGO, LOGO])
})

test('a file it cannot use is refused beside the button in plain words, and nothing is sent', async () => {
  const sent = vi.spyOn(agent, 'setBrandLogo')
  await open()
  const huge = png()
  Object.defineProperty(huge, 'size', { value: 6 * 1024 * 1024 })
  for (const [file, words] of [
    [new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }), 'Use a PNG, JPG or WebP image.'],
    [huge, 'That image is over 5 MB. Choose a smaller one.'],
    [png('broken.png'), "That file isn't a readable image."],
  ] as const) {
    await pick(file)
    expect(said()).toBe(words)
  }
  expect(sent).not.toHaveBeenCalled()
  await pick(png())
  expect(said()).toBe('')
  expect(sent).toHaveBeenCalledTimes(1)
})

test('a refused save does not say "Saved"', async () => {
  vi.spyOn(agent, 'setBrandLogo').mockImplementation(() => Promise.reject(new AgentError('unavailable', 'Not now.')))
  await open()
  await pick(png())
  expect(status()).toBe('')
  expect(tiles()).toEqual(['N', 'N'])
})

test('on a phone the row shows the logo and no buttons', async () => {
  await agent.setBrandLogo(LOGO)
  await open({ phone: true })
  expect(tiles()).toEqual([LOGO])
  expect(buttons()).toEqual([])
})

test('a Member sees the logo over About this workspace', async () => {
  await agent.setBrandLogo(LOGO)
  demo!.setDemo({ scenario: 'Normal', viewAs: 'member' })
  await open()
  await act(async () => { useUi.getState().openSettings('team-about') })
  expect(tiles()).toEqual([LOGO])
  expect(host.querySelector('[data-setting="Logo"]')).toBeNull()
})
