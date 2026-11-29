// The fixtures' known-server manifests (Stage 1 M4-D, N39). Test bundle only: index.ts loads this behind
// `__INHOUSE_HUB_TEST__`, so the deployable bundle carries neither this file nor the fixture domain. `/codemode/mcp` on the
// modern fixture server (test/upstreams/mcp/modern.ts) lists one `execute` tool, its own code mode, unless it is asked for
// plain tools with `?mode=tools`; `/codemode-other/mcp` on the same origin is the same server with no entry, so a manifest
// matched by origin would show (N39: matched by the exact endpoint).
import { FIXTURE_DOMAIN } from '../../../../test/upstreams/mcp/wire'
import type { McpManifest } from './types'

export const FIXTURE_MANIFESTS: readonly McpManifest[] = [
  { endpoint: `https://modern.${FIXTURE_DOMAIN}/codemode/mcp`, settings: { plain_tools: 'mode=tools' } },
]
