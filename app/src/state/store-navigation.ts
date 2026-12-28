// The store's sidebar and navigation actions.
import { rememberTrigger } from '../ui/dialogs'
import { memoryOfTab } from '../shell/memory-route'
import type { SetUi, GetUi, UiState, UiActions } from './store-types'

const SIDEBAR_KEY = 'inhouse.ui.sidebar.v1'
/** The saved sidebar choice: collapsed or not. Blocked storage means expanded. */
const loadSideCollapsed = (): boolean => {
  try { return localStorage.getItem(SIDEBAR_KEY) === 'collapsed' } catch { return false }
}

export function sidebar(set: SetUi, get: GetUi): Pick<UiState & UiActions, 'palette' | 'sideCollapsed' | 'toggleSidebar'> {
  return {
    // Outside initialUi, so Reset demo keeps the sidebar as the person left it.
    palette: false,
    sideCollapsed: loadSideCollapsed(),
    toggleSidebar: () => {
      const sideCollapsed = !get().sideCollapsed
      set({ sideCollapsed })
      try { localStorage.setItem(SIDEBAR_KEY, sideCollapsed ? 'collapsed' : 'expanded') }
      catch (e) { console.warn('Inhouse: could not save the sidebar choice.', e) }
    },
  }
}

export function navigation(set: SetUi): Pick<UiActions, 'go' | 'openTool' | 'openSkill' | 'openSettings' | 'openProblem' | 'stepProblem' | 'closeProblem' | 'openPop' | 'closeOverlays'> {
  return {
    // Memory opens on the team's unless `extra` says whose.
    go: (page, extra) => set({ page, openId: null, pop: null, sideOpen: false, memoryOf: 'team', ...extra }),
    openTool: key => set({ page: 'app', appKey: key, pop: null, openId: null, sideOpen: false }),
    openSkill: key => set({ page: 'skill', skillKey: key, pop: null, openId: null, sideOpen: false }),
    // The page itself, never the phone menu (openSettingsMenu asks for the menu).
    // Memory was two of these pages: their ids (a notice's link, Settings' own row) open its page.
    openSettings: tab => {
      const memoryOf = memoryOfTab(tab)
      set({ ...(memoryOf ? { page: 'memory', memoryOf } : { page: 'settings', setTab: tab, setMenu: false }), pop: null, openId: null, sideOpen: false })
    },
    openProblem: (id, queue) => { rememberTrigger(); set({ openId: id, queue: queue?.includes(id) ? queue : [] }) },
    stepProblem: id => set({ openId: id, editing: null }),
    closeProblem: () => set({ openId: null, queue: [], editing: null }),
    // On a phone the drawer sits above these, so opening one closes the drawer.
    // Only pops that are focus-managed dialogs remember their trigger; the account menu is not one.
    // The account menu opens from the phone drawer, so it leaves the drawer open; every other pop-up closes it.
    openPop: pop => { if (pop === 'help' || pop === 'rules') rememberTrigger(); set(pop === 'me' ? { pop } : { pop, sideOpen: false }) },
    closeOverlays: () => set({ openId: null, pop: null, traceId: null, sideOpen: false, editing: null }),
  }
}
