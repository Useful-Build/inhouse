// The sidebar's order (the full sidebar, the rail and the drawer read one list), and the palette's pages.
import { describe, expect, test } from 'vitest'
import { itemOf, SIDEBAR } from './nav'
import { PAGE_SLUG } from './page-slug'
import type { Page } from '../state/store'

describe('nav order', () => {
  test('every page selects a sidebar item, but tasks, Usage and Settings, which open from elsewhere', () => {
    const items = new Set(SIDEBAR.map(n => n.key))
    const without = (Object.keys(PAGE_SLUG) as Page[]).filter(p => !items.has(itemOf(p)))
    expect(without.sort()).toEqual(['activity', 'chats', 'settings', 'usage'])
    expect((['apps', 'app', 'connect', 'skills', 'skill', 'memory'] as const).map(itemOf)).toEqual(Array(6).fill('apps'))
  })
})
