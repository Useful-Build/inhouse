// What a call to Slack that didn't work means for what was being done.
import type { HubErrorCode, HubResult } from '../../hub/index/contract.ts'

/** Slack gave no clear answer: what was being done is taken up again. */
export class TryAgain extends Error {
  readonly code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}
/** Slack said no, and would again: it's over. */
export class Refused extends Error {
  readonly code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}

export const PASSING: ReadonlySet<HubErrorCode> = new Set(['upstream_unavailable', 'rate_limited', 'upstream_malformed', 'key_unavailable', 'internal'])
export function must<T>(r: HubResult<T>): T {
  if (r.ok) return r.value
  throw PASSING.has(r.error.code) ? new TryAgain(r.error.code) : new Refused(r.error.code)
}
