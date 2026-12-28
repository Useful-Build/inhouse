// The Settings menu: its sections and pages. Its own file so the app shell and the command palette take the list without
// pulling in every page's content (content.ts loads with the Settings screen). The menu, its search, the command palette
// and the routes all read this one list.

export interface SettingsPage {
  /** The page's stable id: its route (`#/settings/<id>`) and the key its content is found by. */
  id: string
  icon: string
  label: string
  /** A row that opens a page outside Settings (Memory, under Plugins), and the other words its search finds it by. */
  leaves?: { words: string }
}

export interface SettingsSection {
  /** Stable, so a section can be found and labelled whatever its heading says. */
  id: 'you' | 'agent' | 'limits' | 'team' | 'workspace'
  label: string
  /** A team section: brand settings only an Admin changes (`editBrandSettings`). Its heading shows a lock for anyone else. */
  team: boolean
  pages: SettingsPage[]
}

export const SECTIONS: SettingsSection[] = [
  { id: 'you', label: 'You', team: false, pages: [
    { id: 'you-general', icon: 'person', label: 'General' },
    { id: 'you-memory', icon: 'person_book', label: 'Memory', leaves: { words: 'team memory rules learn from my tasks remembers forget private' } },
    { id: 'you-permissions', icon: 'task_alt', label: 'Auto-approvals' },
  ] },
  { id: 'agent', label: 'Agent', team: true, pages: [
    { id: 'team-agent', icon: 'badge', label: 'Inhouse agent' },
    { id: 'team-modes', icon: 'auto_awesome', label: 'Models' },
    { id: 'team-ceiling', icon: 'tune', label: 'Actions and limits' },
  ] },
  { id: 'limits', label: 'Spending', team: true, pages: [
    { id: 'team-spend', icon: 'account_balance_wallet', label: 'Spending limits' },
  ] },
  { id: 'team', label: 'Team', team: true, pages: [
    { id: 'team-members', icon: 'group', label: 'Members' },
    { id: 'team-slack', icon: 'notifications', label: 'Slack notifications' },
  ] },
  { id: 'workspace', label: 'Workspace', team: true, pages: [
    { id: 'team-data', icon: 'shield_lock', label: 'Data and privacy' },
    { id: 'team-audit', icon: 'receipt_long', label: 'Audit log' },
  ] },
]

/** Every settings page, in menu order. */
export const SETTINGS_PAGES: SettingsPage[] = SECTIONS.flatMap(s => s.pages).filter(p => !p.leaves)

/** The tools data the menu reads: the tools the agent reads and the channels it talks on. */
type SlackSignals = { connected: readonly string[]; channels: readonly { key: string }[] }

/** Whether the brand has Slack connected (a tool it reads, or its chat channel). Slack notifications shows only then. */
export const hasSlack = (tools: SlackSignals): boolean => tools.connected.includes('slack') || tools.channels.some(c => c.key === 'slack')

/** Where the account menu's Team settings opens: the first team page. */
export const TEAM_SETTINGS_TAB = 'team-agent'
/** The ids a `#/settings/<id>` link may name. Settings stored for pages that are gone (`a:<n>`, `l:*`, `stage`) stay, unread by any page. */
export const settingsTabs: string[] = SETTINGS_PAGES.map(p => p.id)

/**
 * The menu as this brand sees it: Slack notifications only with Slack connected.
 * `role`: the viewer's (unknown while signing in): a member has no Actions and limits (route 150 lets only admins read it).
 */
export const menuFor = (tools: SlackSignals, role?: string | null): SettingsSection[] => {
  const slack = hasSlack(tools)
  return SECTIONS.map(s => {
    const pages = s.pages.filter(p => (slack || p.id !== 'team-slack')
      && !(role === 'member' && p.id === 'team-ceiling'))
    return { ...s, pages }
  })
}
