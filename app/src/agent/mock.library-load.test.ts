// The demo Library's files load after Today's first load. Ways it could show a person the wrong thing: an empty Library that
// says it's read before they land; Today waiting for them; a page never told when they come.
import { expect, it, vi } from 'vitest'

let land = () => {}
const held = new Promise<void>(resolve => { land = resolve })
vi.mock('./mock-library', async original => { await held; return await original() })
const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
const { todayListsRead } = await import('../state/derive')

it('until they land the Library reads as loading and Today is ready; then the page is told and lists them', async () => {
  const a = new MockAgent()
  expect(a.listFiles()).toEqual([])
  expect(a.listFiles(), 'stable between changes').toBe(a.listFiles())
  expect(a.read().resources.library).toEqual({ status: 'loading' })
  expect(todayListsRead(a.read())).toBe(true)
  const libraryWhenTold: string[] = []
  a.subscribe(() => libraryWhenTold.push(a.read().resources.library.status))
  land()
  await vi.waitFor(() => expect(libraryWhenTold).toContain('ready'))
  expect(a.listFiles().length).toBeGreaterThan(0)
})
