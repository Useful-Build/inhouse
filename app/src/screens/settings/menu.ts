// The Settings menu: its sections and pages. Its own file so the app shell and the command palette take the list without
// pulling in every page's content (content.ts loads with the Settings screen). The menu, its search, the command palette
// and the routes all read this one list.

export interface SettingsPage {
  /** The page's stable id: its route (`#/settings/<id>`) and the key its content is found by. */
  id: string
  icon: string
  label: string
  /** The menu leaves a small gap above it: a new group of pages within the section. */
  gap?: true
}

export interface SettingsSection {
  /** `you`: a person's own. `workspace`: the brand's, for Admins. `about`: what a Member reads of it. */
  id: 'you' | 'workspace' | 'about'
  /** The line under the section's name. */
  label: string
  pages: SettingsPage[]
}

const YOU: SettingsSection = { id: 'you', label: 'Personal', pages: [
  { id: 'you-general', icon: 'person', label: 'Account' },
  { id: 'you-permissions', icon: 'task_alt', label: 'Auto-approvals' },
] }
const WORKSPACE: SettingsSection = { id: 'workspace', label: 'Workspace, admins only', pages: [
  { id: 'team-general', icon: 'storefront', label: 'General' },
  { id: 'team-members', icon: 'group', label: 'Members' },
  { id: 'team-modes', icon: 'auto_awesome', label: 'Models', gap: true },
  { id: 'team-web', icon: 'web_asset', label: 'Web access' },
  { id: 'team-slack', icon: 'notifications', label: 'Notifications' },
  { id: 'team-spend', icon: 'payments', label: 'Spending', gap: true },
  { id: 'team-data', icon: 'shield_lock', label: 'Data and privacy' },
  { id: 'team-audit', icon: 'history', label: 'Change history' },
] }
const ABOUT: SettingsSection = { id: 'about', label: 'Workspace', pages: [
  { id: 'team-about', icon: 'info', label: 'About this workspace' },
] }

/** Every settings page, in menu order. */
export const SETTINGS_PAGES: SettingsPage[] = [YOU, WORKSPACE, ABOUT].flatMap(s => s.pages)

/** The first workspace page: where an Admin lands from a Member's About this workspace. */
export const TEAM_SETTINGS_TAB = 'team-general'
/** The ids a `#/settings/<id>` link may name. Settings stored for pages that are gone (`a:<n>`, `l:*`, `stage`) stay, unread by any page. */
export const settingsTabs: string[] = SETTINGS_PAGES.map(p => p.id)

/** The menu as this person sees it (`role` is unknown while signing in): an Admin changes the workspace, a Member reads about it. */
export const menuFor = (role?: string | null): SettingsSection[] => [YOU, role === 'member' ? ABOUT : WORKSPACE]

/** The page this person gets for a page's id: a Member following a link to a workspace page reads about the workspace instead. */
export function tabFor(tab: string, role?: string | null): string {
  if (role === 'member' && WORKSPACE.pages.some(p => p.id === tab)) return 'team-about'
  return role !== 'member' && tab === 'team-about' ? TEAM_SETTINGS_TAB : tab
}

/** The image section's title on Models: a link to it names it (`setGroup`). */
export const IMAGE_MODELS_TITLE = 'Image Models'

/** Whether Slack is part of this brand's Inhouse: a connected tool, or a channel where people can ask it. */
export const hasSlack = (tools: { connected: readonly string[]; channels: readonly { key: string }[] }): boolean =>
  tools.connected.includes('slack') || tools.channels.some(c => c.key === 'slack')
