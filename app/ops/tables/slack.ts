// Inhouse in Slack (0923): its settings and channels are the brand's; a link is its person's. The inbox holds a message's words
// only until it's dealt with, and names no member. A thread and its posts are its task's (0924).
import type { TableEntry } from './types.ts'

export const slackTables: readonly TableEntry[] = [
  { kind: 'd1', name: 'slack_settings', retention: 'config', personKeys: ['updated_by'], export: false },
  { kind: 'd1', name: 'slack_channels', retention: 'config', personKeys: ['added_by'], export: true },
  { kind: 'd1', name: 'slack_links', retention: 'person', personKeys: ['member_id'], export: false },
  { kind: 'd1', name: 'slack_link_starts', retention: 'person', personKeys: ['member_id'], export: false },
  { kind: 'd1', name: 'slack_threads', retention: 'retention_period', personKeys: [], export: false },
  { kind: 'd1', name: 'slack_posts', retention: 'retention_period', personKeys: [], export: false },
  { kind: 'd1', name: 'slack_inbox', retention: 'retention_period', personKeys: [], export: false },
]
