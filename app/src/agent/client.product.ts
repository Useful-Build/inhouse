// The product client entry: the HTTP stub (src/agent/http/), no demo controls, the real clock. `vite build --mode product`
// picks this one, so the mock, the sample data and the demo clock never reach the bundle.
// First: it must run before the HTTP client builds a schema (see shared/contract/jitless.ts).
import '../../shared/contract/jitless'
import { DEFAULT_TIME_ZONE } from '../../shared/contract/settings-table'
import type { ClientEntry } from './client-entry'
import { HttpAgent } from './http'
import { forgetChatSnapshot } from '../state/chat-snapshot'

const agent = new HttpAgent({ onSignedOut: () => forgetChatSnapshot() })

export default {
  agent,
  demo: null,
  now: () => Date.now(),
  timeZone: () => agent.getSnapshot().settings['g:tz'] ?? DEFAULT_TIME_ZONE,
  connectionIconSrc: (id, hash) => `/api/tools/connections/${encodeURIComponent(id)}/icon/${hash}`,
} satisfies ClientEntry
