// Stage 1 M4-R2's stores (N35, N49; migration 0800). `tool_connections` and `tool_connection_tools`: the product's copy
// of the brand's tools connected by address and their tool names and hashes, `account` like `connector_accounts` (the
// brand owns a connection; a removed one keeps its tombstone so its slug is never taken again). Who prepared, changed or
// removed one is in the audit log only. The one member id is `owner` (migration 0907): a personal connection's owner as the
// hub names it, kept so the prompt needs no hub call, with `owner_known` saying the sync wrote it. It is the hub's own id
// copied: a person key, left out of route 95's projection and kept through a person's deletion like any reference to a
// member id (pseudonymous once their row is). Exported (route 95), without internal request ids and the owner.
// No address, setting, key or secret is in either table (the hub holds those, and its SignIn objects aren't backed up).
// `connection_tokens`: keyed digests of the tokens a connection returned itself (the leak rule's own-token record),
// no member id, kept 7 days (as egress_taint) and never exported.
// `chat_tool_links` (migration 0917): keyed digests of the links a connection's tools returned in one chat (what the
// answer check may keep as a clickable link), by chat and connection only: no address, no member id, kept 7 days from
// the last sighting, at most 500 a chat, deleted with the connection, never exported.
import type { TableEntry } from './types.ts'

export const toolConnectionTables: readonly TableEntry[] = [
  { kind: 'd1', name: 'tool_connections', retention: 'account', personKeys: ['owner'], export: true },
  { kind: 'd1', name: 'tool_connection_tools', retention: 'account', personKeys: [], export: true },
  { kind: 'd1', name: 'connection_tokens', retention: 'retention_period', personKeys: [], export: false },
  { kind: 'd1', name: 'chat_tool_links', retention: 'retention_period', personKeys: [], export: false },
]
