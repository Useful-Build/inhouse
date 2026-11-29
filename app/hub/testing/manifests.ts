// The fixtures' known-server manifests (Stage 1 M4-D, N39). Test bundle only: connectors/mcp/manifests/index.ts loads this
// behind `__INHOUSE_HUB_TEST__`, so the deployable bundle carries neither the file nor its host. `/codemode/mcp` on the
// modern fixture host (test/upstreams/mcp/modern.ts) lists one `execute` tool, its own code mode, unless it is asked for
// plain tools with `?mode=tools`; `/codemode-other/mcp` on the same origin is the same server with no entry, so a manifest
// matched by origin would show (N39: matched by the exact endpoint).
import type { McpManifest } from '../connectors/mcp/manifests/types'

export const FIXTURE_MANIFESTS: readonly McpManifest[] = [
  { endpoint: 'https://modern.mcp-fixtures.example.com/codemode/mcp', settings: { plain_tools: 'mode=tools' } },
]
