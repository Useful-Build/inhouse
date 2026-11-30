// Stage 1 M5-R's stores (N54 to N71; migration 0840). Every table Proactive mode adds, registered once:
// - `proactive_gate` (config): the brand's one switch, budget and quiet hours; who last set the budget and who last
//   changed it. Not exported: route 180 shows the settings, and the audit log holds every change.
// - `watch_checks` (config): the watchlist. Who suggested and who accepted each check. Exported to an Admin only, the
//   scripts as text (route 183 shows them to Admins). A removed check goes 30 days after its removal (retention).
// - `findings` (retention_period, steps group): one row per check and entity, the rule's and watched fields only (never
//   a tool's raw result or model text). A resolved finding goes a period after its last change; an open one never.
// - `proactive_briefs` (retention_period, steps): the morning brief's counts and accepted check names, per local date.
// - `proactive_slack_channels` (config): the public channels background work may read; who added each.
// - `proactive_runs` (retention_period, steps): a background run's pinned target; goes a period after it ended.
// - `usage_calls` (retention_period, steps): the triage calls' journal; goes a period after it settled or was released.
// - `usage_pool_days` (account): the pool's pace per local day, kept as `usage_months` is.
// The new columns on `permission_grants`, `outbox_actions`, `usage_turns` and `chats` hold no member id, so their tables'
// entries don't change.
import type { TableEntry } from './types.ts'

export const proactiveTables: readonly TableEntry[] = [
  { kind: 'd1', name: 'proactive_gate', retention: 'config', personKeys: ['budget_set_by', 'updated_by'], export: false },
  { kind: 'd1', name: 'watch_checks', retention: 'config', personKeys: ['suggested_by', 'accepted_by'], export: true },
  { kind: 'd1', name: 'findings', retention: 'retention_period', personKeys: [], export: true },
  { kind: 'd1', name: 'proactive_briefs', retention: 'retention_period', personKeys: [], export: true },
  { kind: 'd1', name: 'proactive_slack_channels', retention: 'config', personKeys: ['added_by'], export: false },
  { kind: 'd1', name: 'proactive_runs', retention: 'retention_period', personKeys: [], export: false },
  { kind: 'd1', name: 'usage_calls', retention: 'retention_period', personKeys: [], export: false },
  { kind: 'd1', name: 'usage_pool_days', retention: 'account', personKeys: [], export: false },
]
