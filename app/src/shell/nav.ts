// The app's pages as the sidebar, the top bar and the command palette name them.
import type { Page } from '../state/store'

export type NavDef = { icon: string; label: string; key: Page; need: 0 | 1 | 2; words?: string[] }
/** Another name the palette finds a page by: the sidebar item that holds it. */
const PLUGINS = 'Plugins'
const TODAY: NavDef = { icon: 'wb_twilight', label: 'Today', key: 'today', need: 0 }
const APPROVALS: NavDef = { icon: 'task_alt', label: 'Approvals', key: 'approvals', need: 1 }
const LIBRARY: NavDef = { icon: 'folder_open', label: 'Library', key: 'library', need: 0 }
const ROUTINES: NavDef = { icon: 'event_repeat', label: 'Routines', key: 'routines', need: 1 }
/** The sidebar, in order. Plugins holds three pages behind a switch (screens/view-header.tsx); a click opens the first. */
export const SIDEBAR: NavDef[] = [TODAY, APPROVALS, LIBRARY, ROUTINES, { icon: 'widgets', label: PLUGINS, key: 'apps', need: 0 }]
/** The sidebar item a page sits under, for a page that isn't an item itself. */
const UNDER: Partial<Record<Page, Page>> = { results: 'today', app: 'apps', connect: 'apps', skills: 'apps', skill: 'apps', memory: 'apps' }
/** The sidebar item to select on `page`. */
export const itemOf = (page: Page): Page => UNDER[page] ?? page
/** A page behind Plugins: its own header starts at the top, under the floating bar. */
export const isPluginsPage = (page: Page): boolean => itemOf(page) === 'apps'
/** Every page by its own name, for the command palette: the ones behind a switch, Results, which Today and
 * Activity open, and Activity and Usage, which the account menu opens. */
export const PAGES: NavDef[] = [
  TODAY, APPROVALS, LIBRARY, ROUTINES,
  { icon: 'widgets', label: 'Connectors', key: 'apps', need: 0, words: ['Tools', PLUGINS] },
  { icon: 'menu_book', label: 'Skills', key: 'skills', need: 0, words: [PLUGINS] },
  { icon: 'bookmarks', label: 'Memory', key: 'memory', need: 0, words: ['Team memory', PLUGINS] },
  { icon: 'history', label: 'Activity', key: 'activity', need: 0 },
  { icon: 'summarize', label: 'Results', key: 'results', need: 0 },
  { icon: 'monitoring', label: 'Usage', key: 'usage', need: 0 },
]

// ---------- keyboard shortcuts ----------
export const mac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
/** A shortcut as this device writes it: ⌘⇧O on a Mac, Ctrl+Shift+O elsewhere. */
const show = (shift: boolean, key: string) => (mac ? `⌘${shift ? '⇧' : ''}${key}` : `Ctrl+${shift ? 'Shift+' : ''}${key}`)
/** The same keys one by one, for key chips: ⇧ ⌘ O on a Mac (the order Mac menus write them), Ctrl Shift O elsewhere. */
const keysOf = (shift: boolean, key: string): readonly string[] => (mac ? [...(shift ? ['⇧'] : []), '⌘', key] : ['Ctrl', ...(shift ? ['Shift'] : []), key])
/** Each shortcut's label (tooltips), its keys (the palette's chips) and its `aria-keyshortcuts` value. */
export const SHORTCUTS = {
  palette: { label: show(false, 'K'), keys: keysOf(false, 'K'), aria: mac ? 'Meta+K' : 'Control+K' },
  newChat: { label: show(true, 'O'), keys: keysOf(true, 'O'), aria: mac ? 'Meta+Shift+O' : 'Control+Shift+O' },
  sidebar: { label: show(false, '\\'), keys: keysOf(false, '\\'), aria: mac ? 'Meta+\\' : 'Control+\\' },
} as const
