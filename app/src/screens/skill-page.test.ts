// @vitest-environment jsdom
// A skill's page over the app's real store and the demo's real agent. Ways it could mislead:
//  - a built-in's instructions show as code before "How it works" is opened;
//  - a brand skill's instructions are folded away too;
//  - a built-in with an example shows no one-tap request, or asks the wrong one;
//  - references show while the instructions are still loading, so a click on one races the text above it.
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

const { agent, demo, AgentError } = await import('../agent')
const { useUi } = await import('../state/store')
const { SkillPage } = await import('./Skills')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
beforeEach(() => { store.clear(); demo!.reset(); useUi.setState({ page: 'skill', skillKey: 'reorder-check', phone: false, toasts: [] }) })
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); vi.restoreAllMocks() })

async function open(skillKey: string) {
  useUi.setState({ page: 'skill', skillKey, phone: false })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(SkillPage))))
}

const article = () => host.querySelector('article[aria-labelledby="skill-instructions"]')
const howItWorks = () => host.querySelector<HTMLButtonElement>('#skill-instructions')?.closest('button') ?? undefined

test('a built-in page folds its instructions under How it works until opened', async () => {
  await agent.loadSkill('Reorder check')
  await open('reorder-check')
  expect(howItWorks()?.getAttribute('aria-expanded')).toBe('false')
  expect(article()).toBeNull()
  expect(host.textContent).not.toContain('Ground rules')
  await act(async () => { howItWorks()!.click(); await Promise.resolve() })
  expect(howItWorks()?.getAttribute('aria-expanded')).toBe('true')
  expect(article()?.textContent).toContain('Ground rules')
})

test("a brand skill keeps its instructions open, with no How it works fold", async () => {
  await agent.loadSkill('Return reason summary')
  await open('return-reason-summary')
  expect(howItWorks()).toBeUndefined()
  expect(host.querySelector('#skill-instructions')?.textContent).toBe('Instructions')
  expect(article()?.textContent).toContain('When to use')
})

test('a built-in page offers its example request as a one-tap try strip', async () => {
  await agent.loadSkill('Reorder check')
  const example = agent.read().skills.find(s => s.n === 'Reorder check')!.example
  expect(example).toBeTruthy()
  const asked = vi.fn(async () => {})
  const previous = useUi.getState().ask
  useUi.setState({ ask: asked })
  try {
    await open('reorder-check')
    const tryIt = host.querySelector<HTMLButtonElement>('[data-skill-try]')
    expect(tryIt).not.toBeNull()
    expect(tryIt!.getAttribute('aria-label')).toBe(`Ask: Use the "Reorder check" skill: ${example}`)
    await act(async () => { tryIt!.click(); await Promise.resolve() })
    expect(asked).toHaveBeenCalledWith(`Use the "Reorder check" skill: ${example}`)
  } finally {
    useUi.setState({ ask: previous })
  }
})

test('references wait for the instructions to be in, then show', async () => {
  const base = agent.read()
  const refs = [{ path: 'references/seasonal-demand.md', title: 'Seasonal demand', body: '# Seasonal demand\n\nSales climb from March.' }]
  const withSkill = (body: string | undefined) => ({
    ...base,
    skills: base.skills.map(s => (s.n === 'Reorder check' ? { ...s, body, references: refs } : s)),
  })
  let data = withSkill(undefined)
  const listeners: (() => void)[] = []
  const subscribe = agent.subscribe.bind(agent)
  vi.spyOn(agent, 'subscribe').mockImplementation(cb => { listeners.push(cb); return subscribe(cb) })
  vi.spyOn(agent, 'read').mockImplementation(() => data)
  vi.spyOn(agent, 'loadSkill').mockImplementation(() => new Promise<void>(() => {}))
  await open('reorder-check')
  expect(host.querySelector('#skill-references')).toBeNull()
  expect(host.textContent).not.toContain('Seasonal demand')
  data = withSkill('## When to use\n\nCheck stock at each run.')
  await act(async () => { for (const l of listeners) l() })
  expect(host.querySelector('#skill-references')).not.toBeNull()
  expect(host.textContent).toContain('Seasonal demand')
})

test('references show when the instructions failed to load', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const base = agent.read()
  const refs = [{ path: 'references/seasonal-demand.md', title: 'Seasonal demand', body: '# Seasonal demand\n\nSales climb from March.' }]
  const data = { ...base, skills: base.skills.map(s => (s.n === 'Reorder check' ? { ...s, body: undefined, references: refs } : s)) }
  vi.spyOn(agent, 'read').mockImplementation(() => data)
  let fail!: (e: unknown) => void
  vi.spyOn(agent, 'loadSkill').mockImplementation(() => new Promise<void>((_, reject) => { fail = reject }))
  await open('reorder-check')
  expect(host.querySelector('#skill-references')).toBeNull()
  await act(async () => { fail(new AgentError('unavailable', 'down')); await Promise.resolve(); await Promise.resolve() })
  expect(host.querySelector('#skill-references')).not.toBeNull()
  expect(host.textContent).toContain('Seasonal demand')
})
