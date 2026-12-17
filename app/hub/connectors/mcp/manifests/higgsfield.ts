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
// Only the full file is saved.
//
// Plain Generate Image and Generate Video (writes that start a job, whose answer the waiting turn reads) answer on
// reads, seen in a real image and video run on house on 2026-12-17. Two answer for the job ids the agent names:
// `job_status` (`structuredContent.generation`, its file at `results.rawUrl`) and `jobs_wait` (`jobs[]`, each with its
// file at `result_url`). An address counts only on that path and only when the item holding the path (the generation,
// the job) has its own `status` of `completed`: a queued, running or failed job, or a `rawUrl` outside `results` (an
// input echoed back), saves nothing and is never fetched. These files are on a CDN host, one address per generation
// with no query and no expiry, so there's no thumbnail to skip. `show_generations` names the same files but lists the
// account's latest generations, a teammate's too on a connection the brand shares, so it saves nothing: a person's
// private chat keeps only the jobs it asked about.
// A tool or a host not named here saves nothing.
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
  mediaHosts: ['prod-ai-cmo.s3.amazonaws.com', 'd8j0ntlcm91z4.cloudfront.net'],
  mediaFields: {
    ads_studio_run_progress: ['full_url'],
    ads_studio_get_run: ['full_url'],
    job_status: ['results.rawUrl'],
    jobs_wait: ['result_url'],
  },
  mediaDone: {
    job_status: 'completed',
    jobs_wait: 'completed',
  },
}
