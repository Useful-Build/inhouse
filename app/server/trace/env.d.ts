// The product Worker's optional secrets. Optional, so not in wrangler's `secrets.required` (a brand without Langfuse, or
// whose account isn't set up for the direct image route, must still deploy), and `wrangler types` writes only the
// required ones; so they are declared here, on both views of the env (tsconfig.server and tsconfig.server-test load this
// file). `string | undefined` rather than an optional key, so a mapped type over the env (routes.ts `StorageBinding`)
// reads it as one more string binding.
interface Env {
  /** Langfuse's `base64(public:secret)` for this brand's project. Unset: no trace export and no trace deletion. */
  TRACE_EXPORT_KEY: string | undefined
  /** The brand's Slack app's signing secret, which proves a request is Slack's. Unset: Inhouse isn't set up in Slack. */
  SLACK_SIGNING_SECRET: string | undefined
  /** An OpenRouter key for the one image model that can't go through the gateway (egress/gateway.ts). Unset: that model is refused. */
  OPENROUTER_MUSE_KEY: string | undefined
}
declare namespace Cloudflare {
  interface Env {
    TRACE_EXPORT_KEY: string | undefined
    SLACK_SIGNING_SECRET: string | undefined
    OPENROUTER_MUSE_KEY: string | undefined
  }
}
