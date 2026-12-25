// The multi-tool set's fake tools for the hub's test build (hub/testing/index.ts registers them by host): one fake per
// tool, at its reviewed endpoint's host, answering every case of evals/morning-check/expected.ts TOOL_META (and a fix task's
// FIX_TOOL_CASES) by the case's API key. Each case's datasets are named and checked here, at load, so a slip fails the
// build's tests, not a paid run.
// Imports no npm package (bundled into the hub).
import { FIX_TOOL_CASES, TOOL_META } from '../../../../evals/morning-check/expected.ts'
import { BUILDERS } from './datasets.ts'
import { toolUpstreams } from './servers.ts'
import type { Upstream } from './servers.ts'

const CASES = [...TOOL_META, ...FIX_TOOL_CASES]
for (const c of CASES) {
  for (const s of c.tools) {
    if (!Object.hasOwn(BUILDERS, s.builder) || BUILDERS[s.builder]!.tool !== s.tool) throw new Error(`morning-check tools: ${c.id} names ${s.builder}, not a ${s.tool} dataset`)
  }
}

/** Every tool's fake by host; each case's dataset is built at its first request. */
export const morningCheckToolUpstreams = (clock: () => number = Date.now): Record<string, Upstream> =>
  Object.fromEntries(Object.values(toolUpstreams(CASES, clock)).map(u => [u.host, u.fetch]))

export const MORNING_CHECK_TOOL_UPSTREAMS: Record<string, Upstream> = morningCheckToolUpstreams()
