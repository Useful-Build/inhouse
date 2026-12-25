// @vitest-environment jsdom
// The startup logo over the real app, as the product build starts it: the loading screen while `/api/me` is out, then the
// shell. The first read, the animation frames and the sidebar mark's place are the test's. Ways it could break: the shell
// waits for the logo; the logo flies half drawn, twice, after an error or over a returning visit; the sidebar is left
// without its mark, or shows two; the logo takes a click meant for the app.
import { StrictMode, act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { AgentData, ResourceStatus } from './agent/types'
import { DOCK_MS, DRAW_MS, OPTICAL_SHIFT, START_SIZE } from './shell/handoff-motion'
import { SIGNED_IN_KEY } from './shell/start-screen'

const env = vi.hoisted(() => {
  let letLogoIn!: () => void
  const logoIn = new Promise<void>(resolve => { letLogoIn = resolve })
  return { meta: { status: 'loading' } as { status: string; error?: string }, listeners: new Set<() => void>(), reduced: false, logoIn, letLogoIn }
})
// The logo's code comes when the test lets it in (`openLogo`), as its own file does after the loading screen.
vi.mock('./shell/Handoff', async importOriginal => { await env.logoIn; return importOriginal() })
// The product's entry (no demo) over the sample agent, whose first read answers when the test says.
vi.mock('@client', async () => {
  const { MockAgent } = await import('./agent/mock')
  const agent = new MockAgent()
  const read = agent.read.bind(agent), subscribe = agent.subscribe.bind(agent)
  let from: AgentData | undefined, meta: unknown, shown: AgentData | undefined
  agent.read = () => {
    const data = read()
    if (!shown || from !== data || meta !== env.meta) {
      from = data
      meta = env.meta
      shown = { ...data, resources: { ...data.resources, meta: env.meta as ResourceStatus } }
    }
    return shown
  }
  agent.subscribe = l => { env.listeners.add(l); const off = subscribe(l); return () => { env.listeners.delete(l); off() } }
  return { default: { agent, demo: null, now: () => 0, timeZone: () => undefined, connectionIconSrc: () => '' } }
})

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => { storage.set(k, v) }, removeItem: (k: string) => { storage.delete(k) },
})
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} })
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: env.reduced && query.includes('prefers-reduced-motion'), media: query,
  addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
}))
Element.prototype.scrollTo = () => {}

let frames = new Map<number, FrameRequestCallback>()
let nextFrame = 1
vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frames.set(nextFrame, f); return nextFrame++ })
vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
/** One animation frame at `t`. */
const frame = (t: number) => act(async () => { const due = [...frames.values()]; frames = new Map(); for (const f of due) f(t) })

const MARK = { left: 21, top: 18, width: 22, height: 22 }
let markBox = MARK
const plainRect = Element.prototype.getBoundingClientRect
Element.prototype.getBoundingClientRect = function (this: Element) {
  return this.matches('[data-mark-landing]') ? new DOMRect(markBox.left, markBox.top, markBox.width, markBox.height) : plainRect.call(this)
}

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
async function open() {
  const { TooltipProvider } = await import('@/components/ui/tooltip')
  const { default: App } = await import('./App')
  // Strict Mode, as main.tsx mounts it: every effect starts, stops and starts again.
  await act(async () => root.render(createElement(StrictMode, null, createElement(TooltipProvider, null, createElement(App)))))
}
const firstRead = (meta: typeof env.meta) => act(async () => { env.meta = meta; for (const l of env.listeners) l() })
const ready = () => firstRead({ status: 'ready' })

const logo = () => host.querySelector('[data-startup-mark]')
const flight = () => host.querySelector<HTMLElement>('[data-mark-flight]')
const sidebarMark = () => host.querySelector<SVGElement>('#sidebar [data-mark-landing]')
/** Where the moving logo's middle is, and its size. */
function flightAt() {
  const [x, y, scale] = flight()!.style.transform.match(/-?[\d.]+/g)!.map(Number)
  return { x: x! + START_SIZE / 2, y: y! + START_SIZE / 2, size: scale! * START_SIZE }
}
/** Only the sidebar's own mark shows. */
const landed = () => { expect(flight()).toBeNull(); expect(sidebarMark()!.style.visibility).toBe('') }
/**
 * The loading screen with its logo on and waiting for its first frame. The code comes in inside `act`: outside it, React
 * shows the logo a moment before the effect that asks for that frame, and a frame given in between draws nothing.
 */
async function openLogo() {
  await open()
  const { handoffChunk } = await import('./shell/handoff-chunk')
  await act(async () => { env.letLogoIn(); await handoffChunk.load() })
  expect(logo()).not.toBeNull()
}
/** The loading screen up to a finished logo. */
async function drawLogo() {
  await openLogo()
  await frame(1000)
  await frame(1000 + DRAW_MS)
  expect(logo()!.getAttribute('data-startup-mark')).toBe('drawn')
}

beforeEach(() => {
  env.meta = { status: 'loading' }
  env.reduced = false
  markBox = MARK
  frames = new Map()
  storage.clear()
  vi.stubGlobal('innerWidth', 1440)
  vi.stubGlobal('innerHeight', 900)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  const { useUi } = await import('./state/store')
  useUi.setState({ sideCollapsed: false, page: 'today' })
})

describe('the loading screen', () => {
  test('says it is loading while the logo draws once and holds', async () => {
    await openLogo()
    expect(host.querySelector('h1')!.textContent).toBe('Loading Inhouse')
    expect(host.querySelector('[role="status"]')!.textContent).toBe('Loading…')
    expect(document.title).toBe('Inhouse')
    await frame(1000)
    await frame(1000 + DRAW_MS - 1)
    expect(logo()!.getAttribute('data-startup-mark')).toBe('drawing')
    await frame(1000 + DRAW_MS)
    expect(logo()!.getAttribute('data-startup-mark')).toBe('drawn')
    const still = logo()!.outerHTML
    await frame(1000 + DRAW_MS * 3)
    expect(logo()!.outerHTML).toBe(still)
    expect(host.querySelector('#sidebar')).toBeNull()
  })

  test('with reduced motion is the finished logo at once, which never moves', async () => {
    env.reduced = true
    await openLogo()
    expect(logo()!.getAttribute('data-startup-mark')).toBe('drawn')
    await frame(1000)
    await frame(1000 + DRAW_MS)
    await ready()
    landed()
  })
})

describe('once the app is ready', () => {
  test.each([['the full sidebar', false], ['the rail', true]])('a finished logo moves to the mark of %s, over a shell already there', async (_, rail) => {
    const { useUi } = await import('./state/store')
    useUi.setState({ sideCollapsed: rail })
    await drawLogo()
    await ready()
    expect(host.querySelector('[data-app-loading]')).toBeNull()
    expect(sidebarMark()!.style.visibility).toBe('hidden')
    expect(flight()!.getAttribute('aria-hidden')).toBe('true')
    expect(flight()!.classList).toContain('pointer-events-none')
    expect(flightAt()).toEqual({ x: 720 + OPTICAL_SHIFT, y: 450, size: START_SIZE })
    await frame(5000)
    await frame(5000 + DOCK_MS / 2)
    const half = flightAt()
    expect(half.x).toBeCloseTo((720 + OPTICAL_SHIFT + 32) / 2, 2)
    expect(half.y).toBeCloseTo((450 + 29) / 2, 2)
    expect(half.size).toBeCloseTo((START_SIZE + 22) / 2, 2)
    await frame(5000 + DOCK_MS)
    landed()
    // Going to another page plays nothing again.
    await act(async () => { useUi.getState().go('approvals') })
    landed()
  })

  test('a logo still drawing gives way to the shell at once', async () => {
    await openLogo()
    await frame(1000)
    await frame(1000 + DRAW_MS - 1)
    await ready()
    expect(logo()).toBeNull()
    landed()
    await frame(1000 + DRAW_MS)
    landed()
  })

  test('nothing flies to a mark that is not on screen', async () => {
    markBox = { left: 0, top: 0, width: 0, height: 0 }
    await drawLogo()
    await ready()
    landed()
  })

  test.each<[string, () => unknown]>([
    ['the window is resized', () => vi.stubGlobal('innerWidth', 1200)],
    ['the mark moves', () => { markBox = { ...MARK, top: 4 } }],
    ['the sidebar collapses', () => act(async () => (await import('./state/store')).useUi.setState({ sideCollapsed: true }))],
  ])('the logo goes, and the mark shows, when %s on the way', async (_, change) => {
    await drawLogo()
    await ready()
    await frame(5000)
    expect(flight()).not.toBeNull()
    await change()
    await frame(5016)
    landed()
  })

  test('the mark is shown again when the app goes away on the way', async () => {
    await drawLogo()
    await ready()
    const mark = sidebarMark()!
    expect(mark.style.visibility).toBe('hidden')
    await act(async () => root.unmount())
    expect(mark.style.visibility).toBe('')
  })

  test('an error in between leaves the logo out, on the error and after its Retry', async () => {
    await drawLogo()
    await firstRead({ status: 'error', error: 'unavailable' })
    expect(host.querySelector('[role="alert"]')).not.toBeNull()
    expect(flight()).toBeNull()
    await firstRead({ status: 'loading' })
    expect(logo()).toBeNull()
    await ready()
    landed()
  })
})

test('a browser that was signed in gets the shell\'s frame, with no logo on the way in', async () => {
  storage.set(SIGNED_IN_KEY, '1')
  // The app reads the hint once, as its module loads.
  vi.resetModules()
  await open()
  expect(host.querySelector('[inert][aria-busy] #sidebar')).not.toBeNull()
  const mark = sidebarMark()
  await frame(1000)
  await frame(1000 + DRAW_MS)
  await ready()
  expect(logo()).toBeNull()
  landed()
  // The frame carried on as the app: its sidebar was not drawn anew.
  expect(sidebarMark()).toBe(mark)
})

test('a link straight to the Library says its page shows from the frame on, once, and that it closed when the person leaves', async () => {
  storage.set(SIGNED_IN_KEY, '1')
  location.hash = '#/library'
  try {
    vi.resetModules()
    const { agent } = await import('./agent')
    let showing = 0
    const show = vi.spyOn(agent, 'showLibrary').mockImplementation(() => { showing++; return () => { showing-- } })
    await open()
    expect(host.querySelector('[inert][aria-busy] #sidebar')).not.toBeNull()
    expect(showing).toBe(1)
    const asked = show.mock.calls.length
    await ready()
    expect(show, 'the app taking over the frame asks nothing more').toHaveBeenCalledTimes(asked)
    const { useUi } = await import('./state/store')
    await act(async () => { useUi.getState().go('approvals') })
    expect(showing).toBe(0)
  } finally { location.hash = '' }
})
