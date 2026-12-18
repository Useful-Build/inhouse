// The fixtures' known-server manifests. Test bundle only: index.ts loads this behind
// `__INHOUSE_HUB_TEST__`, so the deployable bundle carries neither this file nor the fixture domain. `/codemode/mcp` on the
// modern fixture server (test/upstreams/mcp/modern.ts) lists one `execute` tool, its own code mode, unless it is asked for
// plain tools with `?mode=tools`; `/codemode-other/mcp` on the same origin is the same server with no entry, so a manifest
// matched by origin would show (matched by the exact endpoint). Its classes name the one tool; the plain ones are unknown.
// `/lossy-known/mcp` is the lossy plant with a manifest: its reads are reads on our word, so a lost one is sent again.
// `/lossy-catalog/mcp` is the same plant as a catalog entry before its tool review: a manifest that classes no tool.
// `/lossy-known/mcp` also names a link host (an invented app host on the fixture domain), so its answers' links on it are tool links.
// `/studio/mcp` names the same host: the tool-link eval tasks read its notes' own links (evals/capability/tasks/cap-11.ts).
// It classes its four tools as reads, its render job's start included (it spends nothing), so an eval can confirm any of
// them `read`: unclassed, the start's own write hint would refuse that confirm.
import { FIXTURE_DOMAIN } from '../../../../test/upstreams/mcp/wire'
import type { McpManifest } from './types'

export const FIXTURE_MANIFESTS: readonly McpManifest[] = [
  { endpoint: `https://modern.${FIXTURE_DOMAIN}/codemode/mcp`, settings: { plain_tools: 'mode=tools' }, tools: { execute: 'write' } },
  { endpoint: `https://modern.${FIXTURE_DOMAIN}/lossy-known/mcp`, settings: {}, tools: { notes_search: 'read', notes_write: 'write' }, linkHosts: [`app.${FIXTURE_DOMAIN}`] },
  { endpoint: `https://modern.${FIXTURE_DOMAIN}/lossy-catalog/mcp`, settings: {}, tools: {} },
  { endpoint: `https://modern.${FIXTURE_DOMAIN}/studio/mcp`, settings: {}, tools: { notes_search: 'read', notes_read: 'read', render_start: 'read', render_status: 'read' }, linkHosts: [`app.${FIXTURE_DOMAIN}`] },
  // A server whose review pins the scopes a sign-in asks, as Slack's does: its grant must be exactly them.
  { endpoint: `https://modern.${FIXTURE_DOMAIN}/as/scopes-pinned/mcp`, settings: {}, tools: {}, scopes: ['notes:read', 'notes:write'] },
]
