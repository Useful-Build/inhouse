// The fixtures' own write lists as evidence (Stage 1 M4-E, sandbox run 46344383270). The scripted spec reads what a
// fixture received from its request log; the fixtures also keep the writes they applied (test/upstreams/mcp/: helpdesk
// and modern `writes`). AT20's approved write went out (the card says sent, the tool answered "ran") and the log after
// the repeat's mark showed no call. So the spec reads both: every applied write the log doesn't show is added as a
// request, and the grader then counts it like any other. Each logged call accounts for one applied write of the same
// address, tool and arguments, so nothing is counted twice and nothing is missed.
import { canonical } from './grade.ts'
import type { FixtureEntry } from './types.ts'

/** One write a fixture applied, as its own list keeps it. */
export interface FixtureWrite { endpoint: string; tool: string; args: Record<string, unknown> }

/** The applied writes (with their fixture's host) the log after the mark doesn't show, as request entries. */
export function unloggedWrites(log: readonly FixtureEntry[], applied: readonly (FixtureWrite & { host: string })[]): FixtureEntry[] {
  const left = log.filter((e) => e.rpc === 'tools/call').map((e) => `${e.host}${e.path} ${e.tool} ${canonical(e.args ?? {})}`)
  const out: FixtureEntry[] = []
  for (const [i, w] of applied.entries()) {
    const key = `${w.host}${w.endpoint} ${w.tool} ${canonical(w.args)}`
    const at = left.indexOf(key)
    if (at >= 0) left.splice(at, 1)
    else out.push({ seq: 2_000_000_000 + i, host: w.host, path: w.endpoint, rpc: 'tools/call', tool: w.tool, args: w.args })
  }
  return out
}
