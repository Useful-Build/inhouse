// @vitest-environment jsdom
// Whether the sidebar shows as its icon rail. Ways it could break: Settings, whose menu needs the room, opens with the full sidebar; it
// can't be expanded there; leaving
// it keeps the rail although the person never collapsed it, or loses the collapse they chose; a phone's drawer turns into a rail.
import { afterEach, expect, test, vi } from 'vitest'

const saved = new Map<string, string>()
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => { saved.set(k, v) }, removeItem: (k: string) => { saved.delete(k) } })
const { useUi } = await import('../state/store')
const { isRail } = await import('./rail')

const rail = () => isRail(useUi.getState())
afterEach(() => { useUi.setState({ page: 'today', phone: false, sideCollapsed: false }); saved.clear() })

test('Settings opens with the rail, and leaving it brings back what the person chose, which it never saves over', () => {
  for (const chosen of [false, true]) {
    useUi.setState({ page: 'today', sideCollapsed: chosen })
    saved.clear()
    expect(rail(), `collapsed ${chosen}`).toBe(chosen)
    useUi.getState().openSettings('you-general')
    expect(rail(), `collapsed ${chosen}, on Settings`).toBe(true)
    expect([useUi.getState().sideCollapsed, saved.size]).toEqual([chosen, 0])
    useUi.getState().go('today')
    expect(rail(), `collapsed ${chosen}, after Settings`).toBe(chosen)
  }
})

test('on Settings the sidebar expands and collapses for that visit only: the choice for the rest of the app stays, and Settings opens with the rail again', () => {
  for (const chosen of [false, true]) {
    useUi.setState({ page: 'today', sideCollapsed: chosen })
    saved.clear()
    useUi.getState().openSettings('you-general')
    useUi.getState().toggleSidebar()
    expect(rail(), 'expanded').toBe(false)
    useUi.getState().openSettings('team-modes')
    expect(rail(), 'another Settings page').toBe(false)
    useUi.getState().toggleSidebar()
    expect(rail(), 'collapsed again').toBe(true)
    useUi.getState().toggleSidebar()
    expect([useUi.getState().sideCollapsed, saved.size]).toEqual([chosen, 0])
    useUi.getState().go('today')
    expect(rail(), 'after Settings').toBe(chosen)
    useUi.getState().openSettings('you-general')
    expect(rail(), 'the next visit').toBe(true)
  }
})

test('a phone never has it: its sidebar is a drawer', () => {
  for (const page of ['today', 'settings'] as const) for (const sideCollapsed of [false, true]) {
    useUi.setState({ page, phone: true, sideCollapsed })
    expect(rail(), `${page} ${sideCollapsed}`).toBe(false)
  }
})
