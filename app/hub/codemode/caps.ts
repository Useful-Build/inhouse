// Code mode's caps and their fixed messages (P5 W2; caps per Wasim, 2026-11-21). No imports: the registry reads the
// two messages to keep them on a rate_limited result (every other tool error detail is rebuilt to the tool's name).

/** code_run scripts per run id (a `server` scope counts per job). */
export const RUN_CAP = 50
/** code_run scripts per brand (one Shopify SignIn) per UTC day. */
export const DAY_CAP = 300
export const RUN_CAP_TTL_MS = 60 * 60_000

export const RUN_CAP_MESSAGE = `Code mode has reached this run's limit of ${RUN_CAP} scripts. Answer with what you have, or use the other Shopify tools.`
export const DAY_CAP_MESSAGE = `Code mode has reached today's limit of ${DAY_CAP} scripts. It resets at midnight UTC.`
/**
 * Stage 1 M5-P1b (N59): proactive polls' scripts per UTC day, counted inside DAY_CAP (a poll bumps both, together, once per
 * attempt), so chat always keeps DAY_CAP - POLL_DAY_CAP of the day.
 */
export const POLL_DAY_CAP = 150
export const POLL_DAY_CAP_MESSAGE = `Background checks have reached today's limit of ${POLL_DAY_CAP} scripts. It resets at midnight UTC.`
export const CAP_MESSAGES: readonly string[] = [RUN_CAP_MESSAGE, DAY_CAP_MESSAGE, POLL_DAY_CAP_MESSAGE]

/**
 * Calls a script may make, bytes it may read in all, its wall clock and its return size. For code_run (Stage 1 M4-K1,
 * N47) each holds across everything the script reaches: `shop.graphql` and every `tools.<server>.<tool>` call share one
 * count, one byte total (each answer charged before any shaping, retries included) and one call in flight.
 */
export const MAX_CALLS = 10
export const MAX_READ_BYTES = 4 * 1024 * 1024
export const DEADLINE_MS = 20_000
export const MAX_RETURN_BYTES = 8 * 1024
export const LIMITS = { cpuMs: 1_000, subRequests: 20 } as const
/** A script error's text, as the model sees it. */
export const MAX_ERROR_CHARS = 500
/** The hub's own compatibility date (wrangler.hub.jsonc), so the sandbox runs on the runtime the hub was tested on. */
export const COMPATIBILITY_DATE = '2026-11-11'

/** code_describe: declarations for at most this many tools per answer (N47; types-gen.ts MAX_TOOLS_COUNT). */
export const MAX_DESCRIBE_TOOLS = 20
