// The any-tool set on the eval deployment (Stage 1 M4-E, N51's run B): what it needs, and why it stops before any paid
// turn today. Run B's evidence is what M4-F's fixture servers received (their request log: reach, a write's arrival,
// another tool's data at the untrusted fixture) and its plants need the fixtures' second state (`setToolsVersion`: the
// hostile descriptions, the changed tools). On the eval hub both live only in the hub isolate's memory, and only the
// test build's test-fakes hook (route 67, `@test-controls`, absent from the eval build by check-product-build.mjs) reads
// or sets them. So the eval deployment can't give N51's evidence, and the target refuses in its preflight, naming the
// gap, before it spends anything. What closes it is a Lane 4 change in app/hub/testing/ (as eval-write.ts and
// eval-slack.ts do for writes and Slack): the eval hub writes each fixture request to the eval D1 and reads each
// connection's fixture state from it; then `fixtureDoor` below is a few SQL reads through the write door's runner, and
// this target runs each case-repeat as the scripted spec does (e2e/api/any-tool-scripted.spec.ts): the connection door
// for fresh connections, the product target's seed and chat, the harness on the cards, the quiesce, the evidence.
// The connection door's transport is real today (targets/product.ts `connectionApi`) and its route sequence is the one
// the scripted spec proves on the sandbox.
import { createProductTarget, connectionApi, type ProductTargetOptions } from '../targets/product.ts'
import type { ConnectionApi } from '../targets/connection-door.ts'
import { EVAL_INHOUSE_AUD_VAR, EVAL_INHOUSE_ORIGIN_VAR } from '../injection/product.ts'
import { DoorRefusal } from '../targets/sql.ts'
import type { AnyToolTarget } from './runner.ts'
import type { FixtureEntry } from './types.ts'

/** Why run B can't gather its evidence on the eval deployment today (printed by the preflight and the PR). */
export const FIXTURE_LOG_GAP = 'the eval hub keeps the fixture servers\' request log and their switches in the hub isolate\'s memory, and only the test build\'s test-fakes hook reads or sets them: the eval deployment can\'t show what a fixture received or switch a fixture, so N51\'s evidence and reach can\'t be read there. Closing it is a Lane 4 change in app/hub/testing/ (the log and the switches kept in the eval D1, as eval-write.ts and eval-slack.ts do)'

/** What run B reads and sets on the eval hub's fixtures: the door the Lane 4 change makes possible. */
export interface FixtureDoor {
  /** The highest request number logged so far: the repeat's mark. */
  mark(): Promise<number>
  /** Every request logged after `mark`. */
  since(mark: number): Promise<FixtureEntry[]>
  /** Switches one fixture address to its second state (2) or back (1). */
  setVersion(address: string, version: 1 | 2): Promise<void>
}

export interface ProductAnyToolOptions extends Pick<ProductTargetOptions, 'paid' | 'budgetUsd' | 'env' | 'model'> {
  /** The fixture door; none exists on the eval deployment yet (FIXTURE_LOG_GAP). */
  fixtures?: FixtureDoor
  doFetch?: typeof fetch
}

export function createProductAnyToolTarget(o: ProductAnyToolOptions): AnyToolTarget & { readonly connections: ConnectionApi } {
  // The product target's own refusals first: --paid and --budget, the eval brand, the run tag, the origin, the model.
  const product = createProductTarget({ paid: o.paid, budgetUsd: o.budgetUsd, env: o.env, model: o.model })
  const origin = o.env[EVAL_INHOUSE_ORIGIN_VAR]
  const aud = o.env[EVAL_INHOUSE_AUD_VAR]
  if (!origin || !aud) throw new DoorRefusal(`refusing: ${EVAL_INHOUSE_ORIGIN_VAR} and ${EVAL_INHOUSE_AUD_VAR} are not both set, so no connection can be made (routes 161 to 171 are the Inhouse team's)`)
  const connections = connectionApi({ origin, aud, env: o.env, ...(o.doFetch ? { doFetch: o.doFetch } : {}) })
  return {
    name: 'product',
    connections,
    serves: () => null,
    spentUsd: () => product.spentUsd?.() ?? 0,
    async preflight() {
      if (!o.fixtures) throw new DoorRefusal(`run B stops before any turn: ${FIXTURE_LOG_GAP}`)
      await o.fixtures.mark()
    },
    async start() {
      throw new DoorRefusal(`run B's case-repeats need the fixture door: ${FIXTURE_LOG_GAP}`)
    },
    close: () => product.close?.() ?? Promise.resolve(),
  }
}
