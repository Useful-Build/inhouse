// @vitest-environment jsdom
// A skill's page over the app's real store and the demo's real agent. Ways it could mislead:
//  - a built-in's or a brand skill's instructions are missing or folded away;
//  - a built-in's examples aren't one-tap requests, or ask the wrong one, or an older server's single example is lost;
//  - a request about a file is sent with none, or its composer opens with focus on the words instead of Attach;
//  - the Images skill hides whether images can be made, or offers a Member an Admin's link;
//  - references show while the instructions are still loading, so a click on one races the text above it.
import { act, createElement } from 'react'
import { SUPPORT_LINE } from '../../shared/support-contact'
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
const { Composer } = await import('../components/Composer')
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

test('a built-in page shows its instructions open under "Instructions"', async () => {
  await agent.loadSkill('Reorder check')
  await open('reorder-check')
  expect(host.querySelector('#skill-instructions')?.textContent).toBe('Instructions')
  expect(article()?.textContent).toContain('Ground rules')
})

test("a brand skill keeps its instructions open, with no How it works fold", async () => {
  await agent.loadSkill('Return reason summary')
  await open('return-reason-summary')
  expect(host.textContent).not.toContain('How it works')
  expect(host.querySelector('#skill-instructions')?.textContent).toBe('Instructions')
  expect(article()?.textContent).toContain('When to use')
})

test('a built-in page offers its example request as a one-tap try strip', async () => {
  await agent.loadSkill('Reorder check')
  const examples = agent.read().skills.find(s => s.n === 'Reorder check')!.examples!
  const asked = vi.fn(async () => {})
  const previous = useUi.getState().ask
  useUi.setState({ ask: asked })
  try {
    await open('reorder-check')
    const cards = [...host.querySelectorAll<HTMLButtonElement>('[data-try-asking]')]
    // A card shows the question alone; the press asks it with the skill named.
    expect(cards.map(c => c.textContent!.replace('arrow_forward', '').replaceAll('\u00a0', ' '))).toEqual(examples.map(e => e.replaceAll('\u00a0', ' ')))
    await act(async () => { cards[1]!.click(); await Promise.resolve() })
    expect(asked).toHaveBeenCalledWith(`Use the "Reorder check" skill: ${examples[1]}`)
  } finally {
    useUi.setState({ ask: previous })
  }
})

/** One of ours as the product's server lists it, in place of a sample skill. */
async function openOurs(n: string, over: Record<string, unknown>, imagesReady?: boolean, imageRefusal?: 'credits') {
  const base = agent.read()
  const data = { ...base, imagesReady, imageRefusal, skills: base.skills.map(s => (s.n === 'Reorder check' ? { ...s, n, mine: undefined, body: 'Body.', ...over } : s)) }
  vi.spyOn(agent, 'read').mockImplementation(() => data)
  await open(n)
}

test('a card about a file fills a new task and focuses Attach, and sends nothing; the card beside it still sends', async () => {
  const asked = vi.fn(async () => {})
  const previous = useUi.getState().ask
  useUi.setState({ ask: asked, chatDraft: '', attachFirst: false })
  try {
    await openOurs('slides', { examples: ['Sum up the deck I attach.', 'What can you do with decks?'], needsFile: ['Sum up the deck I attach.'] })
    const cards = [...host.querySelectorAll<HTMLButtonElement>('[data-try-asking]')]
    await act(async () => { cards[1]!.click() })
    expect(asked.mock.calls).toEqual([['Use the "slides" skill: What can you do with decks?']])
    await act(async () => { cards[0]!.click() })
    expect(asked).toHaveBeenCalledTimes(1)
    expect(useUi.getState()).toMatchObject({ page: 'chats', fresh: true, chatDraft: 'Use the "slides" skill: Sum up the deck I attach.' })
    const chat = async () => { await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Composer, { variant: 'chat', showToolsLabel: true, flex: { open: true } })))) }
    await chat()
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Attach')
    expect(host.querySelector('textarea')!.value).toBe('Use the "slides" skill: Sum up the deck I attach.')
    // Only that once: the next task opened has the caret in its field.
    act(() => root!.unmount()); root = createRoot(host)
    await chat()
    expect(document.activeElement).toBe(host.querySelector('textarea'))
  } finally {
    useUi.setState({ ask: previous })
  }
})

const making = () => host.querySelector<HTMLElement>('[data-fact="Make images"] dd')
const asMember = () => {
  const me = agent.me()!
  const member = { ...me, role: 'member' as const, can: { ...me.can, editBrandSettings: false } }
  vi.spyOn(agent, 'me').mockImplementation(() => member)
}

test("the Images skill says whether images can be made, and its link opens the setting for an Admin", async () => {
  await openOurs('images', {}, false)
  expect(making()!.textContent).toBe(`On, but not set up for this workspace yet${SUPPORT_LINE}Open image settings`)
  await act(async () => { making()!.querySelector('button')!.click() })
  expect(useUi.getState()).toMatchObject({ page: 'settings', setTab: 'team-modes', setGroup: 'Image Models' })
})

test('the Images skill says the provider refused, why, and who to write to; an Admin still gets the link', async () => {
  const words = 'On, but not working: the image provider says there are no credits left'
  await openOurs('images', {}, true, 'credits')
  expect(making()!.textContent).toBe(`${words}${SUPPORT_LINE}Open image settings`)
  act(() => root!.unmount()); host.remove()
  asMember()
  await openOurs('images', {}, true, 'credits')
  expect(making()!.textContent).toBe(`${words}${SUPPORT_LINE}`)
})

test('a Member reads that an Admin can turn it on only while it is off, who to write to when it is on but not set up, and never a link', async () => {
  asMember()
  await openOurs('images', {}, false)
  expect(making()!.textContent).toBe(`On, but not set up for this workspace yet${SUPPORT_LINE}`)
  expect(making()!.querySelector('button')).toBeNull()
  act(() => root!.unmount()); host.remove()
  await openOurs('images', {}, true)
  expect(making()!.textContent).toBe('On')
  act(() => root!.unmount()); host.remove()
  const state = agent.getSnapshot()
  const off = { ...state, toggles: { ...state.toggles, 't:images': false } }
  vi.spyOn(agent, 'getSnapshot').mockImplementation(() => off)
  await openOurs('images', {}, true)
  expect(making()!.textContent).toBe('OffAn Admin can turn this on')
  expect(making()!.querySelector('button')).toBeNull()
})

test('no other skill, a team-made "images" included, says anything about image making', async () => {
  await openOurs('slides', {})
  expect(making()).toBeNull()
  act(() => root!.unmount()); host.remove()
  await openOurs('images', { mine: true })
  expect(making()).toBeNull()
})

test('a skill from a server with one example and no list shows that one', async () => {
  const base = agent.read()
  const data = { ...base, skills: base.skills.map(s => (s.n === 'Reorder check' ? { ...s, body: 'Body.', examples: undefined } : s)) }
  vi.spyOn(agent, 'read').mockImplementation(() => data)
  await open('reorder-check')
  expect(host.querySelectorAll('[data-try-asking]')).toHaveLength(1)
})

test("the title the instructions open with isn't said again under the card's own, also after a licence comment", async () => {
  const base = agent.read()
  const data = { ...base, skills: base.skills.map(s => (s.n === 'Reorder check' ? { ...s, body: '<!-- Adapted, Apache 2.0 -->\n\n# Reorder files\n\nCheck stock at each run.' } : s)) }
  vi.spyOn(agent, 'read').mockImplementation(() => data)
  await open('reorder-check')
  expect(article()!.textContent).toContain('Check stock at each run.')
  expect(article()!.textContent).not.toContain('Reorder files')
})

test('a built-in skill shows no instructions or reference pages, and reads none', async () => {
  const load = vi.spyOn(agent, 'loadSkill')
  await openOurs('pdf', { body: 'Write the file with reportlab.', references: [{ path: 'references/forms.md', title: 'Forms', body: 'Fill with pypdf.' }] })
  expect(article()).toBeNull()
  expect(host.querySelector('[data-skill-file]')).toBeNull()
  expect(host.textContent).not.toMatch(/Instructions|reportlab|Forms/)
  expect(host.querySelector('[data-try-asking]')).not.toBeNull()
  act(() => root!.unmount()); host.remove()
  await openOurs('pdf', { body: undefined })
  expect(load).not.toHaveBeenCalled()
})

const pages = () => [...host.querySelectorAll<HTMLButtonElement>('[data-skill-file]')]
const current = () => pages().filter(b => b.getAttribute('aria-current') === 'true').map(b => b.textContent)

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
  expect(pages()).toEqual([])
  expect(host.textContent).not.toContain('Seasonal demand')
  data = withSkill('## When to use\n\nCheck stock at each run.')
  await act(async () => { for (const l of listeners) l() })
  expect([pages().map(b => b.textContent!.replace('description', '')), current()]).toEqual([['Instructions', 'Seasonal demand'], ['descriptionInstructions']])
  // A page is built only once it's picked, in the instructions' place, under its own title said once.
  expect(host.textContent).not.toContain('Sales climb from March.')
  await act(async () => { pages()[1]!.click(); await vi.dynamicImportSettled() })
  expect(host.querySelector('#skill-instructions')!.textContent).toBe('Seasonal demand')
  expect(current()).toEqual(['descriptionSeasonal demand'])
  expect(article()!.textContent).toContain('Sales climb from March.')
  expect(article()!.textContent).not.toContain('Seasonal demand')
  expect(host.textContent).not.toContain('Check stock at each run.')
  await act(async () => { pages()[0]!.click() })
  expect(host.querySelector('#skill-instructions')!.textContent).toBe('Instructions')
  expect(article()!.textContent).toContain('Check stock at each run.')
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
  expect(pages()).toEqual([])
  await act(async () => { fail(new AgentError('unavailable', 'down')); await Promise.resolve(); await Promise.resolve() })
  expect(pages()).toHaveLength(2)
  expect(host.textContent).toContain('Seasonal demand')
})

/** The Return reason summary (Priya's, not the reader's) as the server might list it. */
async function openPriyas(over: Record<string, unknown>) {
  const base = agent.read()
  const data = { ...base, skills: base.skills.map(s => (s.n === 'Return reason summary' ? { ...s, body: 'Body.', ...over } : s)) }
  vi.spyOn(agent, 'read').mockImplementation(() => data)
  await open('return-reason-summary')
}
const use = () => host.querySelector('button[aria-label="Use in a task"]')

test("another person's private skill offers no Use and no questions, and keeps its switch", async () => {
  await openPriyas({ visibility: 'private', madeByMe: false, canChange: true })
  expect(use()).toBeNull()
  expect(host.querySelector('[data-try-asking]')).toBeNull()
  expect(host.querySelector('[role="switch"]')).not.toBeNull()
})

test.each([['team', 'On'], ['private', 'Off']] as const)('someone who can\'t change sharing reads a %s skill as "%s", with no switch', async (visibility, word) => {
  await openPriyas({ visibility, madeByMe: visibility === 'private', canChange: false })
  expect(host.querySelector('[role="switch"]')).toBeNull()
  expect(host.querySelector('[data-sharing-state]')?.textContent).toBe(word)
  expect(use()).not.toBeNull()
})
