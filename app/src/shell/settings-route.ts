// Where a Settings page's id opens. Some pages moved, and their old addresses keep working: the agent's older answers, saved
// tasks, notices already in the bell and bookmarks all name them.
import type { MemoryOf } from '../state/store-types'

/** Whose memory an old Settings page's id showed, or null for any other id. */
const memoryOfTab = (tab: string): MemoryOf | null => (tab === 'team-memory' || tab === 'memory' ? 'team' : tab === 'you-memory' ? 'you' : null)

/** Pages renamed within Settings, by their old id. */
const RENAMED: Readonly<Record<string, string>> = { 'team-agent': 'team-general' }

type SettingsRoute =
  | { page: 'memory'; memoryOf: MemoryOf }
  | { page: 'app'; appKey: string; toolTab: 'permissions' }
  | { page: 'settings'; setTab: string; setMenu: false }

/** Memory is under Plugins now, and Actions and limits is each tool's own Permissions. */
export function settingsRoute(tab: string): SettingsRoute {
  const memoryOf = memoryOfTab(tab)
  if (memoryOf) return { page: 'memory', memoryOf }
  if (tab === 'team-ceiling') return { page: 'app', appKey: 'shopify', toolTab: 'permissions' }
  return { page: 'settings', setTab: Object.hasOwn(RENAMED, tab) ? RENAMED[tab]! : tab, setMenu: false }
}
