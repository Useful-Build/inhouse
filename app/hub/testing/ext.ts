// The hub test-fakes seam for ops a later package owns (Stage 1 M5-F). A package that needs a hub-side control adds one
// op file under hub/testing/ and one line to HUB_EXT_OPS below; it edits no switch. The hook reaches them through the
// one hub op `{ op: 'ext', name, args }` (fakes.ts): `args` is validated here against the op's own schema before it
// runs (an empty `args` is a read of the op's state, if it keeps any), and `reset` runs inside the hook's `reset`. The
// hook's own `state` answer is unchanged: an op reports its own state in what `run` answers.
// Rules: as ./fakes.ts (test build only; the deployable hub never carries this folder). Names are unique and never one of
// the hub's own ops.
import type { z } from 'zod'
import type { HubResult } from '../index/contract'
import { proactiveOp } from './proactive'

export interface HubExtOp {
  readonly name: string
  readonly schema: z.ZodType
  run(args: unknown): HubResult<unknown>
  /** Puts the op's fakes back as a fresh hub has them. */
  reset?(): void
}

/** One line a package. */
export const HUB_EXT_OPS: readonly HubExtOp[] = [
  proactiveOp,
]
