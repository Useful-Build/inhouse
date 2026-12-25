// The product Worker's optional secrets. Optional, so not in wrangler's `secrets.required` (a brand without Langfuse must
// still deploy), and `wrangler types` writes only the required ones; so they are declared here, on both views of the
// env (tsconfig.server and tsconfig.server-test load this file). `string | undefined` rather than an optional key, so
// a mapped type over the env (routes.ts `StorageBinding`) reads it as one more string binding.
interface Env {
  /** Langfuse's `base64(public:secret)` for this brand's project. Unset: no trace export and no trace deletion. */
  TRACE_EXPORT_KEY: string | undefined
  /** The brand's Slack app's signing secret, which proves a request is Slack's. Unset: Inhouse isn't set up in Slack. */
  SLACK_SIGNING_SECRET: string | undefined
}
declare namespace Cloudflare {
  interface Env {
    TRACE_EXPORT_KEY: string | undefined
    SLACK_SIGNING_SECRET: string | undefined
  }
}
