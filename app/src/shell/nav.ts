// The app's pages as the sidebar, the top bar and the command palette name them.
import type { Page } from '../state/store'

export type NavDef = { icon: string; label: string; key: Page; need: 0 | 1 | 2 }
/** The sidebar's first group, no label: Today, Approvals and the files. */
export const DAILY: NavDef[] = [
  { icon: 'wb_twilight', label: 'Today', key: 'today', need: 0 },
  { icon: 'task_alt', label: 'Approvals', key: 'approvals', need: 1 },
  { icon: 'folder_open', label: 'Library', key: 'library', need: 0 },
]
/** The sidebar's second group, "Inhouse agent": what the agent runs on, then its record (Activity). */
export const AGENT: NavDef[] = [
  { icon: 'event_repeat', label: 'Routines', key: 'routines', need: 1 },
  { icon: 'widgets', label: 'Tools', key: 'apps', need: 0 },
  { icon: 'menu_book', label: 'Skills', key: 'skills', need: 0 },
  { icon: 'history', label: 'Activity', key: 'activity', need: 0 },
]
/** Usage lives in the account menu, not the sidebar. */
export const USAGE: NavDef = { icon: 'monitoring', label: 'Usage', key: 'usage', need: 0 }
/** Results opens from Today and Activity, not the sidebar. */
export const RESULTS: NavDef = { icon: 'summarize', label: 'Results', key: 'results', need: 0 }
/** Every page, for the command palette. */
export const PAGES: NavDef[] = [...DAILY, ...AGENT, RESULTS, USAGE]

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
