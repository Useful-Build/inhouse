// @vitest-environment jsdom
// Tools > Slack drawn over the app's real store and the demo's real agent, as each viewer sees each state. Ways it could
// break, written first:
//  - a Member gets the switch, Remove or the picker, or an Admin doesn't;
//  - not set up shows a switch or a link that can't work; off offers Link Slack; not working hides why;
//  - the page is missing with no Slack connection, or loses the connection's page when there is one.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SlackTeammate } from '../../../agent/types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

const { agent, demo } = await import('../../../agent')
const { useUi } = await import('../../../state/store')
const { SlackPage } = await import('./SlackPage')
const { TooltipProvider } = await import('@/components/ui/tooltip')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await import('../../../agent/mock-slack')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
const settle = () => act(async () => { await vi.dynamicImportSettled(); await new Promise(resolve => setTimeout(resolve)) })
async function draw(props: Parameters<typeof SlackPage>[0]) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(SlackPage, props))))
  await settle()
}
/** The page as the server says it stands. */
const stands = (over: Partial<SlackTeammate>) => vi.spyOn(agent.slack, 'read').mockResolvedValue({ state: 'on', working: true, rev: 1, channels: [{ id: 'C0TEST0001', name: 'ops' }], me: { linked: false }, ...over })
const controls = () => [...host.querySelectorAll('[data-slack-row] button')].map(b => b.getAttribute('aria-label') ?? b.textContent)
const press = async (name: string) => { await act(async () => [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!.click()); await settle() }

beforeEach(() => { store.clear(); demo!.reset(); useUi.setState({ page: 'app', appKey: 'slack', phone: false }) })
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); vi.restoreAllMocks() })

test('the demo starts on with #ops and linked; an Admin unlinks, links, removes the channel and turns it off', async () => {
  await draw({ manage: true })
  expect(host.textContent).toContain('Linked as Sam Mercer')
  expect(controls()).toEqual(['Unlink', 'Inhouse in Slack', 'Remove #ops', 'addAdd a channel'])
  await press('Unlink')
  expect(controls()[0]).toBe('Link Slack')
  await press('Link Slack')
  expect(host.textContent).toContain('Linked as Sam Mercer')
  await press('Remove #ops')
  expect(host.textContent).not.toContain('#ops')
  expect(host.textContent).toContain('No channels yetInhouse answers direct messages only.')
  await press('Inhouse in Slack')
  expect(host.textContent).toContain("Inhouse doesn't answer in Slack while this is off.")
  expect(controls()).toEqual(['Unlink', 'Inhouse in Slack'])
})

test("the Add a channel menu lists every channel not added yet; one shared with another company can't be picked and says why", async () => {
  const save = vi.spyOn(agent.slack, 'save').mockResolvedValue({ state: 'on', working: true, rev: 2, channels: [{ id: 'C0TEST0001', name: 'ops' }, { id: 'C0TEST0002', name: 'design' }], me: { linked: false } })
  vi.spyOn(agent.slack, 'channels').mockResolvedValue({ channels: [{ id: 'C0TEST0001', name: 'ops', shared: false }, { id: 'C0TEST0002', name: 'design', shared: false }, { id: 'C0TEST0003', name: 'partner', shared: true }], nextCursor: null })
  stands({})
  await draw({ manage: true })
  const add = [...host.querySelectorAll('button')].find(b => b.textContent === 'addAdd a channel')!
  await act(async () => { add.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) }); await settle()
  const items = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items.map(i => [i.textContent, i.getAttribute('aria-disabled')])).toEqual([['#design', null], ['#partnerShared with another company', 'true']])
  await act(async () => { items[0]!.click() }); await settle()
  expect(save).toHaveBeenCalledWith({ on: true, channelIds: ['C0TEST0001', 'C0TEST0002'], ifRev: 1 })
  expect(useUi.getState().toasts.map(t => t.text)).toContain('Inhouse works in #design now.')
})

test('a Member reads the switch and the channels, and changes only their own link', async () => {
  const picker = vi.spyOn(agent.slack, 'channels')
  stands({})
  await draw({ manage: false })
  expect(host.textContent).toContain('Answer in SlackEveryone on the team can ask in Slack once they link their account.On')
  expect(host.textContent).toContain('#ops')
  expect(controls()).toEqual(['Link Slack'])
  expect(picker).not.toHaveBeenCalled()
})

test('off, nobody can link yet and it says who turns it on', async () => {
  stands({ state: 'off' })
  await draw({ manage: false })
  expect(host.textContent).toContain('You can link your account once an admin turns on Inhouse in Slack.')
  expect(host.textContent).not.toContain('#ops')
  expect(controls()).toEqual([])
})

test('not set up: our team sets it up, with no switch and nothing to link', async () => {
  stands({ state: 'not_set_up', working: false, channels: [] })
  await draw({ manage: true })
  expect(host.textContent).toContain('Our team sets it up with you.')
  expect(host.textContent).not.toContain('Your Slack account')
  expect(controls()).toEqual([])
})

test('on but not working: it says why, can be turned off or tried again, and its channels stay as they are', async () => {
  stands({ working: false })
  await draw({ manage: true })
  expect(host.textContent).toContain("Slack refused the Inhouse app or can't be reached")
  expect(controls()).toEqual(['Link Slack', 'Inhouse in Slack', 'Try again'])
  expect(host.textContent).toContain('#ops')
})

test("the separate Slack connection's own page is one press away, and with none there is no such section", async () => {
  await draw({ manage: true })
  expect(host.textContent).not.toContain('Sent to')
  act(() => root!.unmount()); host.remove()
  await draw({ manage: true, connection: { key: 'mcp:slack', name: 'Slack workspace' } })
  await press('Slack workspace')
  expect(useUi.getState().appKey).toBe('mcp:slack')
})
