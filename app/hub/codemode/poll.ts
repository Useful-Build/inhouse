// A proactive poll as code mode sees it (Stage 1 M5-P1b, N59, N60, N64). A poll is code_run called by product server code
// (`server/proactive/poll.ts`) with a server scope whose job names the check, `proactive:poll:<check id>`, its requestId
// naming the attempt (the check and its due time, so a retry of one attempt sends the same one), and an `unattended`
// context carrying the check's `tools_json` allowlist. Plain logic, no Workers import, so the Node project tests it.
//
// What makes it a poll, and nothing else does:
// - Under an unattended gate, code_run runs only as a poll: a server scope with the poll job, and a gate with an
//   allowlist. A run's scope (a background run, a chat's dry run) or a gate with no allowlist is refused
//   `unattended_refused`, and so is the poll job without a gate (a poll is never a chat's call).
// - Inside the script, every `tools` call goes through the gate (P1a's `restrictedDeps`), so only the allowlist's tools
//   in the unattended set run, and `shop.graphql` is refused: it isn't a tool the hub lists, so `tools_json` can't name it.
// - The day's counts: every attempt bumps POLL_DAY_CAP's counter and DAY_CAP's together, once (route.ts, through the
//   SignIn's `bumpCounters`): a retry or replay of an attempt the day already counted isn't counted again.
// - Warm state: the loader id carries the check (script.ts `codeScriptId`), so a poll never shares an isolate with a
//   chat's script or another check's poll.
import type { CallerScope } from '../index/contract'
import { err } from '../index/errors'
import type { ScriptClient } from './api'

export const POLL_JOB_PREFIX = 'proactive:poll:'
/** A check's id (shared/contract/watchlist.ts `WatchCheckIdSchema`): `wc_` and 22 base64url characters. */
const CHECK_ID = /^wc_[A-Za-z0-9_-]{22}$/

/** The poll job for a check (what server/proactive/poll.ts sends). */
export const pollJob = (checkId: string): string => `${POLL_JOB_PREFIX}${checkId}`

/** A poll's check and attempt. */
export type Poll = { check: string; attempt: string }

/**
 * The poll a scope names, or null when it names none. A job that starts with the poll prefix but doesn't name a check is
 * `'malformed'`: refused, never run as an ordinary script.
 */
export function pollOf(scope: CallerScope): Poll | null | 'malformed' {
  if (scope.kind !== 'server' || !scope.job.startsWith(POLL_JOB_PREFIX)) return null
  const check = scope.job.slice(POLL_JOB_PREFIX.length)
  return CHECK_ID.test(check) ? { check, attempt: scope.requestId } : 'malformed'
}

/** `shop.graphql` inside a poll: refused before anything is asked (a poll may call only its allowlist's tools). */
export const pollShop: ScriptClient = { graphql: async () => err('unattended_refused', 'shop.graphql') }

/** The brand's day counter (DAY_CAP) for a UTC day: every script's, a poll's included. */
export const dayKey = (day: string): string => `day:${day}`

/** The counter keys of a poll's attempt on a UTC day (the SignIn prefixes each with `cm:`). */
export const pollKeys = (day: string, poll: Poll): { once: string; pollDay: string; day: string } => ({
  once: `pa:${day}:${poll.check}:${poll.attempt}`,
  pollDay: `pday:${day}`,
  day: dayKey(day),
})
