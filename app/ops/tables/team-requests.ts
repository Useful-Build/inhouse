// P6a W3's registry entry: team requests, a feature since removed (0470_team_requests.sql). `requested_by` is a person key; the
// text is deleted with the requester. The store has no age rule and is exported with the brand's data.
import type { TableEntry } from './types.ts'

export const teamRequestTables: readonly TableEntry[] = [
  { kind: 'd1', name: 'team_requests', retention: 'config', personKeys: ['requested_by'], export: true },
]
