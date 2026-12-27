// Code mode's caps and their fixed messages (per script: 200 calls, 32 MiB, 120 s, a 24 KB answer, one call in flight; the run and day caps are separate).
// No imports: the registry reads the two messages to keep them on a rate_limited result (every other tool error detail is rebuilt to the tool's name).

/** code_run scripts per run id (a `server` scope counts per job). */
export const RUN_CAP = 50
/** code_run scripts per brand (one Shopify SignIn) per UTC day. */
export const DAY_CAP = 300
export const RUN_CAP_TTL_MS = 60 * 60_000

export const RUN_CAP_MESSAGE = `Code mode has reached this run's limit of ${RUN_CAP} scripts. Answer with what you have, or use the other Shopify tools.`
export const DAY_CAP_MESSAGE = `Code mode has reached today's limit of ${DAY_CAP} scripts. It resets at midnight UTC.`
export const CAP_MESSAGES: readonly string[] = [RUN_CAP_MESSAGE, DAY_CAP_MESSAGE]

/**
 * Calls a script may make, bytes it may read in all, its wall clock and its return size. For code_run each holds across everything the script reaches: `shop.graphql` and every `tools.<server>.<tool>` call share one
 * count, one byte total (each answer charged before any shaping, retries included) and one call in flight.
 */
export const MAX_CALLS = 200
/**
 * Memory: a script that holds all MAX_READ_BYTES (32 MiB) as parsed strings or objects can exceed a Dynamic Worker's
 * memory. The runtime fails the script closed (no answer); the hub itself never holds that much for a script.
 */
export const MAX_READ_BYTES = 32 * 1024 * 1024
export const DEADLINE_MS = 120_000
export const MAX_RETURN_BYTES = 24 * 1024
/**
 * The sandbox's own limits. CPU: the script parses every answer it reads (up to MAX_READ_BYTES of JSON) and builds its
 * result; 5 s holds that with room. Subrequests: every call the script can make (MAX_CALLS reads, the proposals, two
 * spare: api.ts MAX_PROPOSING_DISPATCHES is 252) with margin, should the runtime count each RPC call as one.
 */
export const LIMITS = { cpuMs: 5_000, subRequests: 300 } as const
/** A script error's text, as the model sees it. */
export const MAX_ERROR_CHARS = 500
/** The hub's own compatibility date (wrangler.hub.jsonc), so the sandbox runs on the runtime the hub was tested on. */
export const COMPATIBILITY_DATE = '2026-11-11'

/** code_describe: declarations for at most this many tools per answer (types-gen.ts MAX_TOOLS_COUNT). */
export const MAX_DESCRIBE_TOOLS = 20
