// Higgsfield's hosted MCP server (pictures and videos made from a brief), a catalog entry: its sign-in facts and source
// are its entry in shared/catalog.ts. Its help page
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
//
// Which tools spend (the tool list a real task's agent read on house, 2026-12-21): each one that starts a paid job, rents
// a machine or buys credits. Read from the names and what those calls did, so a doubtful one is listed: the cost of a
// wrong entry is one approval, of a missing one a charge nobody saw. The 3D, marketing and voice tools and
// `meta_ads_write` are from the live list on house, 2026-12-22. Real money, not credits: `meta_ads_write` changes live
// Meta ads, and the billing purchase and the trial's renewal charge the account's card.
// `estimate_image_cost` answers a price and a `quote_ref` that `generate_image` takes in place of the whole request; the video and audio pairs are named the same way.
import type { ToolSpend } from '../../../../shared/spend.ts'
import { money, type McpManifest } from './types'

const other = (...names: string[]): Record<string, ToolSpend> => Object.fromEntries(names.map(n => [n, { makes: 'other' }]))

export const HIGGSFIELD_MANIFEST: McpManifest = {
  endpoint: 'https://mcp.higgsfield.ai/mcp',
  settings: {},
  // Link hosts (https://higgsfield.ai/creator-hub/help-center/getting-started/official-higgsfield-platforms and
  // https://higgsfield.ai/enterprise-help-center/platform/integrations, read 2026-12-17): the web app, "the only place to
  // sign in, generate", where a connected agent's media shows in Assets; `open.higgsfield.ai` (API keys),
  // `docs.higgsfield.ai` and the endpoint's host are not the app, so not listed.
  linkHosts: ['higgsfield.ai'],
  tools: {},
  spends: {
    generate_image: { makes: 'image', quotedBy: 'estimate_image_cost' },
    generate_video: { makes: 'video', quotedBy: 'estimate_video_cost' },
    generate_audio: { makes: 'audio', quotedBy: 'estimate_audio_cost' },
    ...other(
      'generate_image_batch', 'generate_video_batch', 'generate_audio_batch', 'ads_studio_generate', 'ai_influencer_generate',
      'build_ai_influencer', 'motion_control', 'reframe', 'outpaint_image', 'remove_background', 'upscale_image', 'upscale_video',
      'voice_change', 'separate_stems', 'create_voice', 'execute_preset', 'canvas_run', 'virality_predictor', 'video_analysis_create',
      'apps_invoke', 'gpu_generate', 'gpu_job_start', 'gpu_rent', 'gpu_rental_generate', 'gpu_rental_exec',
      'generate_3d', 'scene_builder_3d_generate_angles',
      'scene_builder_3d_generate_video', 'marketing_studio_v2_create', 'create_voice_from_confirmed_audio',
    ),
    ...money('confirm_billing_purchase', 'renew_trial_auto_renewal', 'meta_ads_write'),
  },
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
