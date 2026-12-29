// @vitest-environment jsdom
// The review window of a Today or Approvals card, rendered over the app's real store and the demo's real agent. Ways it could break, written first
// (e2e/slack-posts-demo.spec.ts checked these in a browser):
//  - a Slack post offers Edit (the product's card goes out as the agent wrote it, or not at all), or a Shopify draft loses it;
//  - an Approve the agent refuses while it is paused shows nothing, or not the agent's own words, so a person who clicks
//    "Approve and post" sees the window do nothing; a post sent back by a Pause in its hold doesn't say why in the window.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})

const { agent, demo } = await import('../agent')
const { useUi } = await import('../state/store')
const { ProblemPanel } = await import('./ProblemPanel')
const { nowOf, setNow } = await import('../state/display')
const { TooltipProvider } = await import('@/components/ui/tooltip')
// Loaded before the tests: code that first loads while one runs can arrive after it has looked.
await Promise.all([
  import('../agent/mock-actions'),
  import('../agent/mock-jobs'),
  import('../report-send'),
  import('../screens/today/NotAProblem'),
])

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
const open = async (id: string) => {
  useUi.setState({ openId: id, queue: [id] })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(ProblemPanel))))
}
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = '' })
beforeEach(() => { store.clear(); demo!.reset(); useUi.setState({ editing: null }) })

const button = (name: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === name) ?? null

test('Not a problem asks why and Back leaves the card open', async () => {
  const p = agent.read().problems.find(p => p.leaveOut)!
  await open(p.id)
  const more = [...document.querySelectorAll('button')].find(b => b.textContent?.startsWith('More'))!
  await act(async () => { more.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })) })
  await act(async () => { [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].find(el => el.textContent?.includes('Not a problem'))!.click() })
  await act(async () => { await import('../screens/today/NotAProblem') })
  expect(document.body.textContent).toContain("Why isn't this a problem?")
  await act(async () => { button('Back to the card')!.click() })
  expect(useUi.getState().openId).toBe(p.id)
  expect(agent.getSnapshot().setAside[p.id]).toBeUndefined()
})

describe('Edit on a draft in the review window', () => {
  test('a Slack post has none, with its Approve still there', async () => {
    await open('payout')
    expect(document.body.querySelector('article[aria-label="Slack post draft"]')).not.toBeNull()
    expect(button('Edit')).toBeNull()
    expect(button('Approve and post')).not.toBeNull()
  })
  test('a Shopify draft keeps it', async () => {
    await open('returns')
    expect(document.body.querySelector('article[aria-label="Shopify change draft"]')).not.toBeNull()
    expect(button('Edit')).not.toBeNull()
  })
})

describe('an Approve the agent refuses while it is paused', () => {
  test('stays on the draft and says it was not approved, in the agent\'s own words', async () => {
    // The window's Approve calls the app's real store action over the demo agent: nothing is copied here.
    await agent.pause()
    await open('payout')
    expect(document.body.querySelector('[role="alert"]')).toBeNull()
    await act(async () => { button('Approve and post')!.click() })
    const alert = document.body.querySelector('[role="alert"]')
    expect(alert?.textContent).toBe("It wasn't approved, and nothing went out. The agent is paused.")
    expect(button('Approve and post')).not.toBeNull()
  })

  test('and a post approved before a Pause went out at once: the window shows it sent, with no Undo and no lapse', async () => {
    vi.useFakeTimers()
    try {
      demo!.reset()
      await agent.actions()
      await agent.approve('stuck')
      await vi.advanceTimersByTimeAsync(0)
      await agent.pause()
      await vi.advanceTimersByTimeAsync(0)
    } finally { vi.useRealTimers() }
    await open('stuck')
    expect(document.body.textContent).not.toContain('Your Inhouse agent was paused, so this needs your approval again.')
    expect(document.body.textContent).toContain('sent')
    expect(button('Approve and post')).toBeNull()
    expect(button('Undo')).toBeNull()
  })
})

describe('when the card was checked', () => {
  const checked = () => [...document.body.querySelectorAll('button')].find(b => b.textContent?.startsWith('Checked '))?.textContent
  test('is a time on its own day, and names the day of a card kept from an earlier one', async () => {
    await open('returns')
    expect(checked()).toMatch(/^Checked .+ at \d/)
    act(() => root!.unmount()); root = null
    const { draftedAt } = agent.read().problems.find(p => p.id === 'returns')!
    const now = nowOf()
    setNow(() => draftedAt.ms + 86_400_000)
    try {
      await open('returns')
      expect(checked()).toMatch(/^Checked .+ on \w{3}, \w{3} \d+ at \d/)
    } finally { setNow(() => now) }
  })
})
