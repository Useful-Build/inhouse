// What the ⌘K palette lists for each tab and search. Ways it could break:
//  - All shows the settings pages or every task before the person types (the list gets long and Recent tasks isn't last);
//  - Recent tasks follows the sidebar's pinned-first order instead of the newest three;
//  - a tab shows other kinds, or Tab doesn't wrap from Actions back to All;
//  - the empty state doesn't name the tab it's on.
import { describe, expect, test } from 'vitest'
import { emptyText, FILTERS, newestFirst, paletteGroups, RECENT_TASKS, stepFilter, type PaletteFilter } from './palette-view'

const HOUR = 3_600_000
const task = (id: string, hoursAgo: number, pinned = false) => ({ id, at: 1_800_000_000_000 - hoursAgo * HOUR, pinned })
// The sidebar's order: pinned first, so the pinned old one leads.
const tasks = [task('old-pinned', 90, true), task('b', 5), task('a', 2), task('c', 26), task('d', 50)]
const shape = (filter: PaletteFilter, search: string) =>
  paletteGroups(filter, search, tasks).map(g => (g.kind === 'tasks' ? `${g.heading ?? '-'}:${g.tasks.map(t => t.id).join(',')}` : `${g.heading ?? '-'}`))

describe('All', () => {
  test('before a search: Actions, Pages, then the three newest tasks last, with no settings', () => {
    expect(shape('all', '')).toEqual(['Actions', 'Pages', 'Recent tasks:a,b,c'])
    expect(RECENT_TASKS).toBe(3)
  })
  test('a blank search is no search', () => {
    expect(shape('all', '   ')).toEqual(shape('all', ''))
  })
  test('once the person types, every task (newest first) and the settings pages join in', () => {
    expect(shape('all', 'ref')).toEqual(['Actions', 'Pages', 'Tasks:a,b,c,d,old-pinned', 'Settings'])
  })
  test('fewer tasks than three: the ones there are; none: an empty task group', () => {
    expect(paletteGroups('all', '', [task('x', 1)]).at(-1)).toMatchObject({ kind: 'tasks', tasks: [{ id: 'x' }] })
    expect(paletteGroups('all', '', []).at(-1)).toMatchObject({ kind: 'tasks', tasks: [] })
  })
})

describe('the other tabs: one group of their kind, unheaded, searched or not', () => {
  for (const search of ['', 'x']) {
    test(`search "${search}"`, () => {
      expect(shape('pages', search)).toEqual(['-'])
      expect(paletteGroups('pages', search, tasks)[0].kind).toBe('pages')
      expect(paletteGroups('settings', search, tasks)[0].kind).toBe('settings')
      expect(paletteGroups('actions', search, tasks)[0].kind).toBe('actions')
      expect(shape('tasks', search)).toEqual(['-:a,b,c,d,old-pinned'])
    })
  }
})

test('newestFirst orders by time and leaves its input alone', () => {
  const input = [task('x', 3), task('y', 1), task('z', 2)]
  expect(newestFirst(input).map(t => t.id)).toEqual(['y', 'z', 'x'])
  expect(input.map(t => t.id)).toEqual(['x', 'y', 'z'])
})

test('Tab walks All, Pages, Tasks, Settings, Actions and wraps; Shift+Tab walks back', () => {
  expect(FILTERS).toEqual(['all', 'pages', 'tasks', 'settings', 'actions'])
  let f: PaletteFilter = 'all'
  const seen: PaletteFilter[] = []
  for (let i = 0; i < 5; i++) { f = stepFilter(f, 1); seen.push(f) }
  expect(seen).toEqual(['pages', 'tasks', 'settings', 'actions', 'all'])
  expect(stepFilter('all', -1)).toBe('actions')
  for (const g of FILTERS) expect(stepFilter(stepFilter(g, 1), -1)).toBe(g)
})

test('the empty state names the tab', () => {
  expect(emptyText('tasks', 'zzz')).toBe('No tasks match.')
  expect(emptyText('tasks', '')).toBe('No tasks yet.')
  expect(emptyText('settings', 'zzz')).toBe('No settings match.')
  expect(emptyText('all', 'zzz')).toBe('No pages, tasks, settings or actions match.')
})
