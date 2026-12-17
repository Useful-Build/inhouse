// Higgsfield's hosted MCP server (pictures and videos made from a brief), connected by its address: it has no catalog
// card yet, so this is the one manifest that isn't a catalog entry's. Its help page
// (https://higgsfield-enterprise-help.higgsfield.app/docs/mcp-cli-integrations, read 2026-12-17) names this endpoint and
// no tool list, so no tool is classed and each tool's own `readOnlyHint` holds (connections/defaults.ts), as for Linear.
//
// What the review adds is where its files are. A generation is a write that answers with run ids; the pictures come on
// the reads that poll a run, one object per picture with three addresses: a thumbnail (`url`), a preview
// (`preview_url`) and the full file (`full_url`). Each is a presigned address on the storage host below that stops
// working two hours on and needs no sign-in. Read from a real run on 2026-12-17: `ads_studio_run_progress` carried
// them; `ads_studio_get_run` had no picture that time and is named for the same key, as it answers for the same run.
// Only the full file is saved. A tool or a host not named here saves nothing.
import type { McpManifest } from './types'

export const HIGGSFIELD_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.higgsfield.ai/mcp',
  settings: {},
  // Link hosts (https://higgsfield.ai/creator-hub/help-center/getting-started/official-higgsfield-platforms and
  // https://higgsfield.ai/enterprise-help-center/platform/integrations, read 2026-12-17): the web app, "the only place to
  // sign in, generate", where a connected agent's media shows in Assets; `open.higgsfield.ai` (API keys),
  // `docs.higgsfield.ai` and the endpoint's host are not the app, so not listed.
  linkHosts: ['higgsfield.ai'],
  tools: {},
  mediaHosts: ['prod-ai-cmo.s3.amazonaws.com'],
  mediaFields: {
    ads_studio_run_progress: ['full_url'],
    ads_studio_get_run: ['full_url'],
  },
}
