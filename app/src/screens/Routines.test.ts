// @vitest-environment jsdom
// The Routines page's deleted routines, over the app's real store and the demo's real agent. Ways it could fail, written first:
//  - a routine deleted in a task, or whose Undo has gone, is nowhere on the page, so nothing can bring it back;
//  - Restore brings back another one, or leaves it listed as deleted;
//  - someone who may not restore it gets a button the server refuses, and isn't told who can;
//  - the real client's deleted routines, which it keeps apart from the live ones, aren't listed, or one shows twice;
//  - Activity's "Open run report" on a deleted routine's run finds nothing, or a link to no run at all opens an empty sheet.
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
const { goRoutine } = await import('./routine-route')
const { TooltipProvider } = await import('@/components/ui/tooltip')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

let root: ReturnType<typeof createRoot> | null = null
let host: HTMLDivElement
beforeEach(() => { store.clear(); history.replaceState(null, '', '#/routines'); demo!.reset(); useUi.setState({ page: 'routines', phone: false }) })
afterEach(() => { act(() => root?.unmount()); root = null; host?.remove(); vi.restoreAllMocks() })
const open = async () => {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => root!.render(createElement(TooltipProvider, null, createElement(Routines))))
}
const deleted = () => [...host.querySelectorAll('[data-deleted-routine]')].map(e => e.getAttribute('data-deleted-routine'))
const listed = () => [...host.querySelectorAll('[data-routine-open]')].map(e => e.getAttribute('data-routine-open'))
const fold = () => [...host.querySelectorAll<HTMLButtonElement>('h2 button')].find(b => b.textContent!.startsWith('Deleted')) ?? null
/** Opens the Deleted section, which is folded on arrival. */
const openDeleted = () => act(async () => fold()!.click())
const restore = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="Restore ${name}"]`)
const aTeamRoutine = () => agent.read().routines.find(r => !r.builtIn)!

test('a deleted routine is listed under Deleted with no Undo showing, and Restore brings that one back', async () => {
  const r = aTeamRoutine()
  await open()
  expect(host.textContent).not.toContain('Deleted')
  await act(async () => { await agent.deleteRoutine(r.id) })
  expect(listed()).not.toContain(r.id)
  await openDeleted()
  expect(deleted()).toEqual([r.id])
  const back = vi.spyOn(agent, 'restoreRoutine')
  await act(async () => restore(r.name)!.click())
  expect(back).toHaveBeenCalledWith(r.id)
  expect(deleted()).toEqual([])
  expect(listed()).toContain(r.id)
})

test('a routine says what it does, and one with no description shows its name and schedule with no empty line', async () => {
  const [said, bare] = [{ ...aTeamRoutine(), id: 'rt_said', name: 'Payouts', what: 'Checks each payout against its orders.' }, { ...aTeamRoutine(), id: 'rt_bare', name: 'Returns', what: '' }]
  const data = { ...agent.read(), routines: [said, bare] }
  vi.spyOn(agent, 'read').mockReturnValue(data)
  await open()
  const row = (id: string) => host.querySelector(`[data-routine-open="${id}"]`)!.closest('li')!
  expect(row('rt_said').querySelector('[data-routine-what]')!.textContent).toBe('Checks each payout against its orders.')
  expect(row('rt_bare').querySelector('[data-routine-what]')).toBeNull()
  expect(row('rt_bare').textContent).toContain('Returns')
  expect(row('rt_bare').querySelector('[data-schedule-chip]')!.textContent).not.toBe('')
})

test('the sheet folds what the agent was told, whole, and offers nothing when the viewer isn\'t sent it', async () => {
  const instruction = '**Read** the payouts.\n\nPost nothing.'
  const [sent, not] = [{ ...aTeamRoutine(), id: 'rt_sent', instruction }, { ...aTeamRoutine(), id: 'rt_not', canManage: false, instruction: undefined }]
  const data = { ...agent.read(), routines: [sent, not] }
  vi.spyOn(agent, 'read').mockReturnValue(data)
  await open()
  const fold = () => document.querySelector<HTMLButtonElement>('[role="dialog"] [data-routine-instruction] button')
  await act(async () => goRoutine('rt_sent'))
  expect(fold()!.getAttribute('aria-expanded')).toBe('false')
  await act(async () => fold()!.click())
  expect(document.querySelector('[role="dialog"] [data-routine-instruction] pre')!.textContent).toBe(instruction)
  await act(async () => goRoutine('rt_not'))
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(fold()).toBeNull()
})

test.each([['a zero-width space', '\u200b', true], ['a direction override', '\u202e', true], ['nothing hidden', ' ', false]])('the sheet flags an instruction with %s before its fold is opened', async (_, c, flagged) => {
  const r = { ...aTeamRoutine(), id: 'rt_sent', instruction: `Read the payouts.${c}Post nothing.` }
  const data = { ...agent.read(), routines: [r] }
  vi.spyOn(agent, 'read').mockReturnValue(data)
  await open()
  await act(async () => goRoutine('rt_sent'))
  expect(document.querySelector('[role="dialog"] [data-routine-instruction] button')!.getAttribute('aria-expanded')).toBe('false')
  expect(document.querySelector('[role="dialog"] [data-hidden-characters]') !== null).toBe(flagged)
})

test('the deleted routines the real client keeps apart are listed once each, and only who may restore one gets the button', async () => {
  const [a, b] = [{ ...aTeamRoutine(), id: 'rt_a', name: 'Payouts', by: 'Sam Mercer', canManage: false }, { ...aTeamRoutine(), id: 'rt_b', name: 'Returns' }]
  const from = agent.read(), snap = agent.getSnapshot()
  const data = { ...from, routines: [...from.routines, b], deletedRoutines: [a, b] }
  const state = { ...snap, routinesDeleted: { rt_a: true as const, rt_b: true as const } }
  vi.spyOn(agent, 'read').mockReturnValue(data)
  vi.spyOn(agent, 'getSnapshot').mockReturnValue(state)
  await open()
  await openDeleted()
  expect(deleted()).toEqual(['rt_b', 'rt_a'])
  expect(restore('Returns')).not.toBeNull()
  expect(restore('Payouts')).toBeNull()
  expect(host.querySelector('[data-deleted-routine="rt_a"]')!.textContent).toContain('Only Sam Mercer or an admin can restore it.')
})

test('Deleted is folded on arrival; opened, the ten latest show, and the rest come on Show all, focus on the first of them', async () => {
  const gone = Array.from({ length: 12 }, (_, i) => ({ ...aTeamRoutine(), id: `rt_${i}`, name: `Gone ${i}`, canManage: i === 10 ? false : true }))
  const from = agent.read(), snap = agent.getSnapshot()
  const data = { ...from, deletedRoutines: gone }
  const state = { ...snap, routinesDeleted: Object.fromEntries(gone.map(r => [r.id, true as const])) }
  vi.spyOn(agent, 'read').mockReturnValue(data)
  vi.spyOn(agent, 'getSnapshot').mockReturnValue(state)
  await open()
  expect(fold()!.getAttribute('aria-expanded')).toBe('false')
  expect(fold()!.textContent).toContain('Deleted 12')
  expect(deleted()).toEqual([])
  // What the section is for is said folded or open.
  expect(host.textContent).toContain("They don't run. Restore one within 30 days.")
  await openDeleted()
  expect(fold()!.getAttribute('aria-expanded')).toBe('true')
  expect(deleted()).toEqual(gone.slice(0, 10).map(r => r.id))
  const more = [...host.querySelectorAll<HTMLButtonElement>('[data-show-more]')].find(b => b.textContent === 'Show all 12')!
  await act(async () => more.click())
  expect(deleted()).toHaveLength(12)
  // The eleventh is one this person may not restore: its row takes the focus itself.
  expect(document.activeElement).toBe(host.querySelector('[data-deleted-routine="rt_10"]'))
  await act(async () => fold()!.click())
  expect(fold()!.getAttribute('aria-expanded')).toBe('false')
  expect(deleted()).toEqual([])
})

test.each([[20, null], [21, 'Show all 21']])('with %i team routines, paused ones counted, 20 show and the button reads %s', async (n, words) => {
  const team = Array.from({ length: n }, (_, i) => ({ ...aTeamRoutine(), id: `rt_${i}`, name: `Team ${i}` }))
  const snap = agent.getSnapshot()
  const data = { ...agent.read(), routines: team }
  const state = { ...snap, routinesExtra: [], toggles: { ...snap.toggles, 'r:rt_0': false } }
  vi.spyOn(agent, 'read').mockReturnValue(data)
  vi.spyOn(agent, 'getSnapshot').mockReturnValue(state)
  await open()
  expect(listed()).toHaveLength(20)
  const more = host.querySelector<HTMLButtonElement>('[data-show-more]')
  expect(more?.textContent ?? null).toBe(words)
  if (!more) return
  await act(async () => more.click())
  expect(listed()).toHaveLength(n)
  expect(document.activeElement).toBe(host.querySelector('[data-routine-open="rt_20"]'))
  expect(host.querySelector('[data-show-more]')).toBeNull()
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
  await openDeleted()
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
  await openDeleted()
  expect(deleted().sort()).toEqual([check.id, 'rt_a'].sort())
  expect(await menuOf(check.name)).toBeNull()
  expect(await menuOf('Payouts')).toBeNull()
})

const sheet = () => document.querySelector<HTMLElement>('[role="dialog"]')
const said = () => useUi.getState().toasts.map(t => t.text)

test("a deleted routine's run opens its report with a line saying so, in Deleted and once removed for good", async () => {
  const r = agent.read().routines.find(x => x.name === 'Amazon payout check')!
  const chatId = (await agent.routineRunHistory(r.id)).runs[0]!.chatId!
  await agent.deleteRoutine(r.id)
  await open()
  for (const purge of [false, true]) {
    if (purge) await act(async () => { await agent.purgeRoutine(r.id) })
    await act(async () => { goRoutine(r.id, chatId) })
    await vi.waitFor(async () => { await act(async () => {}); expect(sheet()?.querySelector('[data-run-report]')).toBeTruthy() })
    expect(sheet()!.querySelector('h2')!.textContent).toBe(r.name)
    expect(sheet()!.textContent).toContain('This routine was deleted. Its past runs are kept.')
    // Nothing here acts on a routine that's gone.
    expect(sheet()!.querySelector(`button[aria-label="More for ${r.name}"]`)).toBeNull()
    expect(said()).not.toContain("That routine isn't here any more.")
    act(() => { history.replaceState(null, '', '#/routines'); window.dispatchEvent(new HashChangeEvent('hashchange')) })
    expect(sheet()).toBeNull()
  }
})

test("a link to a routine or a run that isn't there lands on the list and says so", async () => {
  await open()
  for (const chatId of [null, 'rc_nope']) {
    useUi.setState({ toasts: [] })
    await act(async () => { goRoutine('rt_nope', chatId) })
    await vi.waitFor(async () => { await act(async () => {}); expect(said()).toEqual(["That routine isn't here any more."]) })
    expect(sheet()).toBeNull()
    expect(location.hash).toBe('#/routines')
  }
})
