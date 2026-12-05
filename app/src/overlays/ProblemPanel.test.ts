// @vitest-environment jsdom
// The review window of a Today or Approvals card, rendered over the demo's real agent. Ways it could break, written first
// (e2e/slack-posts-demo.spec.ts checked these in a browser; codebase health round, CH-39):
//  - a Slack post offers Edit (the product's card goes out as the agent wrote it, or not at all), or a Shopify draft loses it;
//  - an Approve the agent refuses while it is paused shows nothing, or not the agent's own words, so a person who clicks
//    "Approve and post" sees the window do nothing; a post sent back by a Pause in its hold doesn't say why in the window.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})

const ui = vi.hoisted(() => ({
  agent: null as unknown as import('../agent/mock').MockAgent,
  state: {
    openId: 'payout' as string | null, queue: [] as string[], editing: null as string | null, phone: false,
    closeProblem: () => undefined, stepProblem: () => undefined, unapprove: () => undefined, ask: async () => undefined, setAside: () => undefined,
    openTrace: () => undefined, showToast: () => undefined, patch: () => undefined,
    approve: async (_id: string): Promise<string | null> => null,
  },
}))
vi.mock('../state/store', async () => {
  const { stageIndex } = await import('../agent/types')
  const { PRODUCT_STAGE } = await import('../state/derive')
  return {
    useUi: Object.assign(<T>(sel: (s: typeof ui.state) => T): T => sel(ui.state), { getState: () => ui.state }),
    useCtx: () => ({ S: stageIndex(PRODUCT_STAGE), agent: ui.agent.getSnapshot(), data: ui.agent.read(), noStages: true }),
  }
})

const { MockAgent } = await import('../agent/mock')
const { ProblemPanel } = await import('./ProblemPanel')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
const open = async (id: string) => {
  ui.state.openId = id
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(ProblemPanel))))
}
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); document.body.innerHTML = '' })
beforeEach(() => { store.clear(); ui.agent = new MockAgent(); ui.state.approve = async () => null })

const button = (name: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.trim() === name) ?? null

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
    // What the store's approve does: the agent's refusal text, or null when it went through.
    ui.state.approve = id => ui.agent.approve(id).then(() => null, (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.'))
    await ui.agent.pause()
    await open('payout')
    expect(document.body.querySelector('[role="alert"]')).toBeNull()
    await act(async () => { button('Approve and post')!.click() })
    const alert = document.body.querySelector('[role="alert"]')
    expect(alert?.textContent).toBe("It wasn't approved, and nothing went out. The agent is paused.")
    expect(button('Approve and post')).not.toBeNull()
  })

  test('and a Pause in the hold of a post says in the window why it needs the OK again', async () => {
    vi.useFakeTimers()
    try {
      store.clear(); ui.agent = new MockAgent()
      await ui.agent.actions()
      await ui.agent.approve('stuck')
      vi.advanceTimersByTime(3_000)
      await ui.agent.pause()
      await vi.advanceTimersByTimeAsync(0)
    } finally { vi.useRealTimers() }
    await open('stuck')
    expect(document.body.textContent).toContain('The agent was paused, so this needs your OK again.')
    expect(button('Approve and post')).not.toBeNull()
  })
})
