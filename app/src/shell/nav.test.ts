// The sidebar's order (the full sidebar, the rail and the drawer read one list), and the palette's pages.
import { describe, expect, test } from 'vitest'
import { itemOf, PAGES, SIDEBAR } from './nav'
import { PAGE_SLUG } from './page-slug'
import type { Page } from '../state/store'

describe('nav order', () => {
  test('one list: the day, the files, then what the agent runs on', () => {
    expect(SIDEBAR.map(n => n.label)).toEqual(['Today', 'Approvals', 'Library', 'Routines', 'Plugins'])
  })
  test('the palette still lists every page once', () => {
    expect(PAGES.map(n => n.label).sort()).toEqual(['Activity', 'Approvals', 'Library', 'Results', 'Routines', 'Skills', 'Today', 'Tools', 'Usage'])
  })
  test('every page selects a sidebar item, but tasks, Usage and Settings, which open from elsewhere', () => {
    const items = new Set(SIDEBAR.map(n => n.key))
    const without = (Object.keys(PAGE_SLUG) as Page[]).filter(p => !items.has(itemOf(p)))
    expect(without.sort()).toEqual(['chats', 'settings', 'usage'])
    expect((['apps', 'app', 'connect', 'skills', 'skill'] as const).map(itemOf)).toEqual(Array(5).fill('apps'))
    expect(itemOf('activity')).toBe('approvals')
  })
})
