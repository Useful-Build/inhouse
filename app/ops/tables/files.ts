// P3's files registry entries (W3, p3-w3.md): `chat_files` (0120) and the `sessions/` and `files/` R2 prefixes.
import type { TableEntry } from './types.ts'

export const filesTables: readonly TableEntry[] = [
  // The session store (p3-design 8.5). Keys name a chat and a session, never a member; the transcripts are the
  // engine's state behind a chat (its messages are in D1), so they go with the chat's retention and aren't exported.
  // Its parts and the chunks copied from them (egress/store.ts, under each key's `c/`) share the prefix, so the chat
  // cascade deletes both.
  { kind: 'r2', name: 'sessions/', retention: 'retention_period', personKeys: [], export: false },
  // Chat files (0120) and their bytes. An attachment names who uploaded it; outputs are the team's (BD11) and
  // follow their chat's retention. Bytes are keyed by chat and file id.
  { kind: 'd1', name: 'chat_files', retention: 'retention_period', personKeys: ['created_by'], export: true },
  { kind: 'r2', name: 'files/', retention: 'retention_period', personKeys: [], export: true },
]
