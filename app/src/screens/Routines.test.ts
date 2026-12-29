// @vitest-environment jsdom
// The Routines page's deleted routines, over the app's real store and the demo's real agent. Ways it could fail, written first:
//  - a routine deleted in a task, or whose Undo has gone, is nowhere on the page, so nothing can bring it back;
//  - Restore brings back another one, or leaves it listed as deleted;
//  - someone who may not restore it gets a button the server refuses, and isn't told who can;
//  - the real client's deleted routines, which it keeps apart from the live ones, aren't listed, or one shows twice.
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
const { Routines } = await import('./Routines')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
beforeEach(() => { store.clear(); demo!.reset(); useUi.setState({ page: 'routines', phone: false }) })
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); vi.restoreAllMocks() })
const open = async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Routines))))
}
const deleted = () => [...host.querySelectorAll('[data-deleted-routine]')].map(e => e.getAttribute('data-deleted-routine'))
const listed = () => [...host.querySelectorAll('[data-routine-open]')].map(e => e.getAttribute('data-routine-open'))
const restore = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="Restore ${name}"]`)
const aTeamRoutine = () => agent.read().routines.find(r => !r.builtIn)!

test('a deleted routine is listed under Deleted with no Undo showing, and Restore brings that one back', async () => {
  const r = aTeamRoutine()
  await open()
  expect(host.textContent).not.toContain('Deleted')
  await act(async () => { await agent.deleteRoutine(r.id) })
  expect(listed()).not.toContain(r.id)
  expect(deleted()).toEqual([r.id])
  const back = vi.spyOn(agent, 'restoreRoutine')
  await act(async () => restore(r.name)!.click())
  expect(back).toHaveBeenCalledWith(r.id)
  expect(deleted()).toEqual([])
  expect(listed()).toContain(r.id)
})

test('the deleted routines the real client keeps apart are listed once each, and only who may restore one gets the button', async () => {
  const [a, b] = [{ ...aTeamRoutine(), id: 'rt_a', name: 'Payouts', by: 'Sam Mercer', canManage: false }, { ...aTeamRoutine(), id: 'rt_b', name: 'Returns' }]
  const from = agent.read(), snap = agent.getSnapshot()
  const data = { ...from, routines: [...from.routines, b], deletedRoutines: [a, b] }
  const state = { ...snap, routinesDeleted: { rt_a: true as const, rt_b: true as const } }
  vi.spyOn(agent, 'read').mockReturnValue(data)
  vi.spyOn(agent, 'getSnapshot').mockReturnValue(state)
  await open()
  expect(deleted()).toEqual(['rt_b', 'rt_a'])
  expect(restore('Returns')).not.toBeNull()
  expect(restore('Payouts')).toBeNull()
  expect(host.querySelector('[data-deleted-routine="rt_a"]')!.textContent).toContain('Only Sam or an admin can restore it.')
})

test('the five latest deleted routines show, and the rest come on Show all, focus on the first of them', async () => {
  const gone = Array.from({ length: 8 }, (_, i) => ({ ...aTeamRoutine(), id: `rt_${i}`, name: `Gone ${i}`, canManage: i === 5 ? false : true }))
  const from = agent.read(), snap = agent.getSnapshot()
  const data = { ...from, deletedRoutines: gone }
  const state = { ...snap, routinesDeleted: Object.fromEntries(gone.map(r => [r.id, true as const])) }
  vi.spyOn(agent, 'read').mockReturnValue(data)
  vi.spyOn(agent, 'getSnapshot').mockReturnValue(state)
  await open()
  expect(deleted()).toEqual(['rt_0', 'rt_1', 'rt_2', 'rt_3', 'rt_4'])
  const more = [...host.querySelectorAll<HTMLButtonElement>('[data-show-more]')].find(b => b.textContent === 'Show all 8')!
  await act(async () => more.click())
  expect(deleted()).toHaveLength(8)
  // The sixth is one this person may not restore: its row takes the focus itself.
  expect(document.activeElement).toBe(host.querySelector('[data-deleted-routine="rt_5"]'))
  expect(host.textContent).toContain('Deleted routines can be restored for 30 days.')
})

test('a built-in check says it stays restorable, in the delete confirm and under the list', async () => {
  const r = agent.read().routines.find(x => x.builtIn)!
  await open()
  await act(async () => { await agent.deleteRoutine(r.id) })
  expect(host.textContent).toContain('Built-in checks can be restored at any time.')
  expect(host.textContent).not.toContain('30 days')
})

/** Opens a deleted routine's "···" menu; null when it has none. */
const menuOf = async (name: string) => {
  const b = host.querySelector<HTMLButtonElement>(`button[aria-label="More for ${name}"]`)
  if (!b) return null
  await act(async () => { b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  return document.querySelector<HTMLElement>('[role="menu"]')
}
const press = (box: ParentNode, words: string) => act(async () => { [...box.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(b => b.textContent!.endsWith(words))!.click() })

test('Remove now asks first, and only then takes the deleted routine off the page for good', async () => {
  const r = aTeamRoutine()
  await agent.deleteRoutine(r.id)
  await open()
  // Only a live routine's menu is "Actions for" it.
  expect(host.querySelector(`button[aria-label="Actions for ${r.name}"]`)).toBeNull()
  const purge = vi.spyOn(agent, 'purgeRoutine')
  await press((await menuOf(r.name))!, 'Remove now')
  const question = () => document.querySelector<HTMLElement>('[role="dialog"]')
  expect(question()!.textContent).toContain(`Remove ${r.name} for good?Its past runs stay in Activity.`)
  await press(question()!, 'Cancel')
  expect(purge).not.toHaveBeenCalled()
  expect(deleted()).toEqual([r.id])

  await press((await menuOf(r.name))!, 'Remove now')
  await press(question()!, 'Remove')
  expect(purge).toHaveBeenCalledWith(r.id)
  expect(deleted()).toEqual([])
  expect(listed()).not.toContain(r.id)
  await expect(agent.restoreRoutine(r.id)).rejects.toMatchObject({ code: 'not_found' })
})

test('a deleted built-in check, or one this person may not manage, has no Remove now', async () => {
  const check = agent.read().routines.find(x => x.builtIn)!
  const theirs = { ...aTeamRoutine(), id: 'rt_a', name: 'Payouts', canManage: false }
  const from = agent.read(), snap = agent.getSnapshot()
  const data = { ...from, deletedRoutines: [theirs] }
  const state = { ...snap, routinesDeleted: { [check.id]: true as const, rt_a: true as const } }
  vi.spyOn(agent, 'read').mockReturnValue(data)
  vi.spyOn(agent, 'getSnapshot').mockReturnValue(state)
  await open()
  expect(deleted().sort()).toEqual([check.id, 'rt_a'].sort())
  expect(await menuOf(check.name)).toBeNull()
  expect(await menuOf('Payouts')).toBeNull()
})
