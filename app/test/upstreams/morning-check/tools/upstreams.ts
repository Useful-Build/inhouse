// The multi-tool set's fake tools for the hub's test build (hub/testing/index.ts registers them by host): one fake per
// tool, at its reviewed endpoint's host, answering every case of evals/morning-check/expected.ts TOOL_META by the case's
// API key. Each case's datasets are named and checked here, at load, so a slip fails the build's tests, not a paid run.
// Imports no npm package (bundled into the hub).
import { TOOL_META } from '../../../../evals/morning-check/expected'
import { BUILDERS } from './datasets'
import { toolUpstreams } from './servers'
import type { Upstream } from './servers'

for (const c of TOOL_META) {
  for (const s of c.tools) {
    if (!Object.hasOwn(BUILDERS, s.builder) || BUILDERS[s.builder]!.tool !== s.tool) throw new Error(`morning-check tools: ${c.id} names ${s.builder}, not a ${s.tool} dataset`)
  }
}

/** Every tool's fake by host; each case's dataset is built at its first request. */
export const morningCheckToolUpstreams = (clock: () => number = Date.now): Record<string, Upstream> =>
  Object.fromEntries(Object.values(toolUpstreams(TOOL_META, clock)).map(u => [u.host, u.fetch]))

export const MORNING_CHECK_TOOL_UPSTREAMS: Record<string, Upstream> = morningCheckToolUpstreams()
