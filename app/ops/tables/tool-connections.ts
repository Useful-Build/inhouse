// Stage 1 M4-R2's stores (N35, N49; migration 0800). `tool_connections` and `tool_connection_tools`: the product's copy
// of the brand's tools connected by address and their tool names and hashes, `account` like `connector_accounts` (the
// brand owns a connection; a removed one keeps its tombstone so its slug is never taken again). No member id: who
// prepared, changed or removed one is in the audit log only. Exported (route 95), without internal request ids. No
// address, setting, key or secret is in either table (the hub holds those, and its SignIn objects aren't backed up).
// `connection_tokens`: keyed digests of the tokens a connection returned itself (the leak rule's own-token record),
// no member id, kept 7 days (as egress_taint) and never exported.
import type { TableEntry } from './types.ts'

export const toolConnectionTables: readonly TableEntry[] = [
  { kind: 'd1', name: 'tool_connections', retention: 'account', personKeys: [], export: true },
  { kind: 'd1', name: 'tool_connection_tools', retention: 'account', personKeys: [], export: true },
  { kind: 'd1', name: 'connection_tokens', retention: 'retention_period', personKeys: [], export: false },
]
