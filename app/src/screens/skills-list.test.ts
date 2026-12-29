// @vitest-environment jsdom
// The Skills list over the app's real store and the demo's real agent. Ways it could break, written first:
//  - a card's menu offers an edit or a delete its page doesn't (a built-in skill, a shared one, another person's), or Use
//    is offered on a skill only its maker may use;
//  - Delete doesn't ask first, or the skill stays; Use or Edit starts a task on another skill;
//  - a skill is in no section or in two, or a built-in one doesn't say it's built in;
//  - a search with no match offers a new skill without the words searched for.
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

const { agent, demo } = await import('../agent')
const { useUi } = await import('../state/store')
const { Skills, skillSections } = await import('./Skills')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot>
let host: HTMLDivElement
const newChat = vi.fn()
const real = useUi.getState().newChat
beforeEach(async () => {
  store.clear(); demo!.reset(); newChat.mockClear()
  useUi.setState({ page: 'skills', phone: false, toasts: [], newChat })
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root.render(createElement(TooltipProvider, null, createElement(Skills))))
})
afterEach(() => { act(() => root.unmount()); host.remove(); useUi.setState({ newChat: real }) })

const labelled = (label: string) => host.querySelector<HTMLElement>(`[aria-label="${label}"]`)
const click = (el: Element) => act(async () => { (el as HTMLElement).click() })
const items = () => [...document.querySelectorAll<HTMLElement>('[role=menuitem]')]
const openMenu = async (name: string) => {
  await act(async () => { labelled(`More for ${name}`)!.focus(); labelled(`More for ${name}`)!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })) })
  return items().map(i => i.querySelector('span')!.nextSibling!.textContent)
}
/** Escape, then the focus it gives back a moment later. */
const closeMenu = async () => {
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })) })
  await vi.waitFor(() => { expect(document.activeElement?.getAttribute('aria-label')).toMatch(/^More for/) })
}

test("a card offers what its page does: Use where it may be used, Edit only on your own private one, Delete on the team's", async () => {
  expect(labelled('More for Morning check')).toBeNull()
  await click(labelled('Use Morning check')!)
  expect(newChat).toHaveBeenLastCalledWith('Use the "Morning check" skill: ')
  // Shared: taken back before it's edited. Priya's own: an Admin may delete it, never use or edit it.
  expect(await openMenu('Stuck order nudge')).toEqual(['Delete skill'])
  await closeMenu()
  expect(labelled('Use Return reason summary')).toBeNull()
  expect(await openMenu('Return reason summary')).toEqual(['Delete skill'])
  await closeMenu()
  expect(await openMenu('Wholesale order summary')).toEqual(['Edit in a task', 'Delete skill'])
  await click(items()[0]!)
  expect(newChat).toHaveBeenLastCalledWith('Change the "Wholesale order summary" skill: ')
})

test('Delete skill asks first; Cancel keeps it, and once confirmed it leaves the list', async () => {
  const name = 'Wholesale order summary'
  const ask = () => document.querySelector('[role=dialog], [role=alertdialog]')
  const answer = (label: string) => click([...ask()!.querySelectorAll('button')].find(b => b.textContent === label)!)
  await openMenu(name); await click(items()[1]!)
  expect(ask()!.textContent).toContain(`Delete "${name}"?`)
  await answer('Cancel')
  expect(ask()).toBeNull()
  await vi.waitFor(() => { expect(document.activeElement).toBe(labelled(`More for ${name}`)) })
  expect(labelled(`Use ${name}`)).not.toBeNull()
  await openMenu(name); await click(items()[1]!); await answer('Delete skill')
  await vi.waitFor(() => { expect(labelled(`Use ${name}`)).toBeNull() })
  expect(useUi.getState().toasts.map(t => t.text)).toEqual([`Deleted "${name}".`])
  expect(agent.read().skills.some(s => s.n === name)).toBe(false)
})

const search = (words: string) => act(async () => {
  const input = host.querySelector<HTMLInputElement>('input')!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, words)
  input.dispatchEvent(new Event('input', { bubbles: true }))
})

test("a skill with a title shows it and its line, is found by either name or the agent's own description, and Use still names its id", async () => {
  const data = agent.read()
  const pdf = { n: 'pdf', d: 'Written for the agent: fills a workbook with the skill_save tool.', title: 'PDF reports', line: 'Makes PDF reports.', icon: 'info', need: 0 as const, by: 'Inhouse', used: '' }
  const read = vi.spyOn(agent, 'read').mockReturnValue({ ...data, skills: [...data.skills, pdf] })
  try {
    await act(async () => root.unmount())
    root = createRoot(host)
    await act(async () => root.render(createElement(TooltipProvider, null, createElement(Skills))))
    for (const words of ['pdf rep', 'PDF', 'workbook']) {
      await search(words)
      expect([...host.querySelectorAll('[data-skill-open]')].map(b => b.textContent), words).toEqual(['PDF reports'])
    }
    expect(host.textContent).toContain('Makes PDF reports.')
    expect(host.textContent).not.toContain('skill_save')
    await click(labelled('Use PDF reports')!)
    expect(newChat).toHaveBeenLastCalledWith('Use the "pdf" skill: ')
  } finally { read.mockRestore() }
})

test('a search with no match offers to make that skill, with the words searched for', async () => {
  const input = host.querySelector<HTMLInputElement>('input')!
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'gift wrap'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(host.textContent).toContain('Nothing matches "gift wrap"')
  await click([...host.querySelectorAll('button')].filter(b => b.textContent?.endsWith('Create in a task')).at(-1)!)
  expect(newChat).toHaveBeenLastCalledWith('Create a skill that gift wrap')
})

const headings = () => [...host.querySelectorAll('section[aria-label] h2')].map(h => h.textContent)

test('skills are grouped by what they are for, the team\'s own first, and only a built-in one says "Built in"', async () => {
  expect(headings()).toEqual(['Made by your team 4', 'Store and data 6', 'Inhouse 2', 'Ideas for Shopify brands 4'])
  const cards = [...host.querySelectorAll('section[aria-label]')].slice(0, 3).map(s => [s.querySelectorAll('[data-skill-open]').length, s.querySelectorAll('[data-built-in]').length])
  expect(cards).toEqual([[4, 0], [6, 6], [2, 2]])
  expect(host.querySelector('[role=radiogroup][aria-label="Show skills"]')).toBeNull()
})

test("a team's skill is always with the team, a built-in one with no category is with Inhouse's own, and an empty section isn't there", () => {
  const skill = (n: string, extra: object) => ({ n, d: '', icon: 'info', need: 0 as const, by: 'Inhouse', used: '', ...extra })
  const sections = skillSections([skill('pdf', { category: 'documents' }), skill('ours', { mine: true }), skill('odd', {}), skill('filed', { mine: true, category: 'writing' })])
  expect(sections.map(g => [g.title, g.skills.map(s => s.n)])).toEqual([['Made by your team', ['ours', 'filed']], ['Documents and files', ['pdf']], ['Inhouse', ['odd']]])
})
