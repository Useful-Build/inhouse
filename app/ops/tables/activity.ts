// The activity log's and the bell's registry entries. Rows hold ids and fields, never names, so a person deletion needs
// nothing in `activity_lines` (names render as "A former member"), and removes the `notices` rows whose
// `audience_member_id` is the person and their `notice_reads`.
import type { TableEntry } from './types.ts'

export const activityTables: readonly TableEntry[] = [
  { kind: 'd1', name: 'activity_lines', retention: 'retention_period', personKeys: ['actor_id', 'subject_id'], export: true },
]
