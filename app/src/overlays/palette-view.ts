// What the command palette lists for a filter tab and a search: which groups, in which order, and which tasks. Pure, so
// the order and the filter rules are tested without a browser (palette-view.test.ts); CommandPalette.tsx draws it.
import { msOf, type At } from '../lib/format'

export const FILTERS = ['all', 'pages', 'tasks', 'settings', 'actions'] as const
export type PaletteFilter = (typeof FILTERS)[number]
export const FILTER_LABEL: Record<PaletteFilter, string> = { all: 'All', pages: 'Pages', tasks: 'Tasks', settings: 'Settings', actions: 'Actions' }

/** How many of the newest tasks All shows before the person types. */
export const RECENT_TASKS = 3

export type PaletteGroup<T> =
  | { kind: 'actions' | 'pages' | 'settings'; heading?: string }
  | { kind: 'tasks'; heading?: string; tasks: T[] }

/** Every task, newest first (pinned or not: the palette ranks by time, unlike the sidebar). */
export const newestFirst = <T extends { at: At }>(tasks: readonly T[]): T[] => [...tasks].sort((a, b) => msOf(b.at) - msOf(a.at))

/**
 * The groups to draw, in order. All, before any search: Actions, Pages, then the newest few tasks under "Recent tasks";
 * once the person types, every task and the settings pages join in. Any other tab is that one group, unheaded (the tab
 * names it). A search is matched later, by cmdk; this only decides what is there to match. While the person types, cmdk
 * orders the groups by their best match, so this order holds only for an empty field (that is search, not a bug).
 */
export function paletteGroups<T extends { at: At }>(filter: PaletteFilter, search: string, tasks: readonly T[]): PaletteGroup<T>[] {
  const all = newestFirst(tasks)
  if (filter === 'tasks') return [{ kind: 'tasks', tasks: all }]
  if (filter !== 'all') return [{ kind: filter }]
  if (search.trim() === '') return [{ kind: 'actions', heading: 'Actions' }, { kind: 'pages', heading: 'Pages' }, { kind: 'tasks', heading: 'Recent tasks', tasks: all.slice(0, RECENT_TASKS) }]
  return [{ kind: 'actions', heading: 'Actions' }, { kind: 'pages', heading: 'Pages' }, { kind: 'tasks', heading: 'Tasks', tasks: all }, { kind: 'settings', heading: 'Settings' }]
}

/** The tab Tab (step 1) or Shift+Tab (step -1) moves to, wrapping at either end. */
export const stepFilter = (filter: PaletteFilter, step: 1 | -1): PaletteFilter =>
  FILTERS[(FILTERS.indexOf(filter) + step + FILTERS.length) % FILTERS.length]

const NOUN: Record<PaletteFilter, string> = { all: 'pages, tasks, settings or actions', pages: 'pages', tasks: 'tasks', settings: 'settings', actions: 'actions' }
/** The empty state, naming the tab: "No tasks match." for a search, "No tasks yet." for an empty tab. */
export const emptyText = (filter: PaletteFilter, search: string): string =>
  search.trim() === '' ? `No ${NOUN[filter]} yet.` : `No ${NOUN[filter]} match.`
